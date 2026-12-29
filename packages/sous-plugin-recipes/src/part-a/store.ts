/**
 * The machine-wide recipe store: one immutable directory per recipe version, verified
 * against its content hash.
 *
 * ```text
 * <root>/<repository identity>/<namespace>/<name>/<version>/
 *     .sous.entry.json     the marker describing this entry
 *     ...                  the recipe's files, exactly as fetched
 * <root>/<repository identity>/<namespace>/<name>/<version>+copies/
 *     .sous.entry.json     an ordinary marker, its version `<version>+copies`
 *     ...                  the files the version copies from its repository, at their repository paths
 * ```
 *
 * The store is keyed by a repository's canonical identity, never a project's short name, since
 * every project on the machine shares it. Everything in it can be fetched again from a lockfile's
 * pins, which is what lets `gc` evict entries without asking. Writes are atomic: `put` assembles an
 * entry in a sibling temporary directory and renames it into place.
 *
 * Every machine's Sous versions share the store, so an entry may carry a marker in a newer format
 * version than this Sous reads. Such an entry is never rewritten, removed or collected: `get`
 * hands its files out read-only (`StoreHit.newerMarker`), and `put` refuses to replace it. A marker that
 * is only damaged is treated as absent, and the entry is fetched again.
 */

import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { ConfigError, NeedsNewerSousError } from "@sous-io/sous-plugin-api";
import type { ContentHash, StoreEntry } from "@sous-io/sous-plugin-formats/types";
import type { RecipesStore, StoreGcOptions, StoreGcReport, StoreHit, StoreKey } from "../types.js";

/** The marker file of an entry. */
export const STORE_ENTRY_FILENAME = ".sous.entry.json";

/** The index cache's directory, a sibling of the entries inside the store root. */
export const INDEX_CACHE_DIRNAME = "_indexes";

/** The tag cache's directory (`from-tags.ts`), another sibling of the entries; never walked as entries. */
export const TAG_CACHE_DIRNAME = "_tags";

/** How old a last-access stamp must be before a read refreshes it. */
const ACCESS_GRANULARITY_MS = 24 * 60 * 60 * 1000;

const TEMP_PREFIX = ".sous-tmp-";
const GIT_DIR_NAME = ".git";

/** The prefixes of the work directories a download makes in the store root (`restore.ts`, `fetchRecipeTree`). */
const DOWNLOAD_WORK_PREFIXES = [".sous-restore-", ".sous-fetch-"] as const;

/**
 * How long a download's work directory must have gone unchanged before it counts as abandoned. A
 * build interrupted with Ctrl-C leaves its work directory behind; one younger than this may belong
 * to a build running now, so it stays.
 */
export const ABANDONED_WORK_AGE_MS = 60 * 60 * 1000;

/** How deep a listing walk looks for markers; a guard against link loops. */
const MAX_STORE_DEPTH = 12;

/** What the store needs from other plugins, so a test can hand in plain functions. */
export interface StoreDependencies {
    /** The store root. */
    readonly root: string;
    /** The content hash of a directory (`formats.recipe-hash`). */
    hashDirectory(directory: string): Promise<ContentHash>;
    /** Whether two hashes are equal, ignoring case. */
    hashesEqual(left: string, right: string): boolean;
    /**
     * Checks a parsed marker (`formats.store-entry`); throws when it is not one, and
     * `NeedsNewerSousError` when it is in a newer format version.
     */
    parseEntry(value: unknown, source: string): StoreEntry;
    /** Writes a marker in its stable form, putting back what reading `previous` (its old text) left out. */
    stringifyEntry(entry: StoreEntry, previous?: string, source?: string): string;
    /** Creates the store root with its README the first time anything is written (`host.directories`). */
    ensureRoot?(root: string): Promise<unknown>;
    /** The default size cap (`store.maxBytes`). */
    maxBytes?(): number;
    /** The keys `gc` keeps by default: every recipe this project pins. */
    pinned?(): StoreKey[];
    /** Where self-repair notices go (a corrupted entry removed). */
    warn?(message: string): void;
    /**
     * Whether a read may write: refresh an entry's marker, or remove a damaged entry. A dry run says
     * no, so it leaves the store exactly as it was. Default: yes.
     */
    writable?(): boolean;
}

/**
 * Whether a hit is on an entry whose marker is in a newer format version (`StoreHit.newerMarker`).
 *
 * ```ts
 * const hit = await store.get(key);
 * if (isNewerStoreHit(hit) && hit.entry.hash !== pinned) report(hit.dir, hit.newerMarker);
 * ```
 */
export function isNewerStoreHit(hit: StoreHit | undefined): hit is StoreHit & { readonly newerMarker: NeedsNewerSousError } {
    return hit?.newerMarker instanceof NeedsNewerSousError;
}

/** What reading one marker file found. */
type MarkerRead =
    | { readonly kind: "missing" }
    | { readonly kind: "entry"; readonly entry: StoreEntry; readonly text: string }
    | { readonly kind: "newer"; readonly error: NeedsNewerSousError }
    | { readonly kind: "damaged" };

/** `<identity>:namespace/name@version`, as messages name an entry. */
export function formatStoreKey(key: StoreKey): string {
    return `${key.identity}:${key.namespace}/${key.name}@${key.version}`;
}

/** What a copies entry's version adds to the recipe version's: semver build metadata, which every marker reader accepts. */
const COPIES_VERSION_SUFFIX = "copies";

/**
 * The key of the entry holding the files a recipe version copies from its repository: the
 * version's own key, its version followed by `+copies` (`.copies` when the version already has
 * build metadata, so it stays one semantic version). It is a second, ordinary entry, so nothing is
 * added inside the recipe's own entry.
 *
 * ```ts
 * copiesStoreKey({ identity: "github.com/acme/recipes", namespace: "widget", name: "api", version: "1.2.0" });
 * // -> { identity: "github.com/acme/recipes", namespace: "widget", name: "api", version: "1.2.0+copies" }
 * ```
 */
export function copiesStoreKey(key: StoreKey): StoreKey {
    return { ...key, version: `${key.version}${key.version.includes("+") ? "." : "+"}${COPIES_VERSION_SUFFIX}` };
}

/** The key an entry is filed under, read back from its own marker. */
export function storeKeyOf(entry: StoreEntry): StoreKey {
    return { identity: entry.repo, namespace: entry.namespace, name: entry.name, version: entry.version };
}

/** The directory segments of an identity: `github.com/sous-io/x` → `["github.com", "sous-io", "x"]`. */
export function identitySegments(identity: string): string[] {
    return identity
        .split("/")
        .map((segment) => segment.trim().toLowerCase())
        .filter((segment) => segment.length > 0);
}

function assertSafeSegment(value: string, label: string): void {
    if (value.length === 0 || value === "." || value === ".." || /[/\\\0]/.test(value)) {
        throw new ConfigError(`Invalid store key: the ${label} '${value}' is not a usable directory name.`, {
            details: ["Every part of a store key (the identity's segments, the namespace, the recipe name and the version) must be one usable path segment."],
        });
    }
}

async function removeTree(target: string): Promise<void> {
    await fs.rm(target, { recursive: true, force: true });
}

/**
 * Removes the download work directories (`.sous-restore-*`, `.sous-fetch-*`) directly inside the
 * store root that neither they nor anything directly inside them changed in the last
 * `ABANDONED_WORK_AGE_MS`. A download removes its own when it finishes; these are what an
 * interrupted one (Ctrl-C) left behind. Returns the directories removed, or that a dry run would
 * remove. A directory that cannot be read or removed is skipped.
 *
 * ```ts
 * await sweepAbandonedWork("/home/me/.sous/cache");
 * // -> ["/home/me/.sous/cache/.sous-restore-Ab12Cd"]
 * ```
 */
export async function sweepAbandonedWork(root: string, options: { dryRun?: boolean; now?: number } = {}): Promise<string[]> {
    const cutoff = (options.now ?? Date.now()) - ABANDONED_WORK_AGE_MS;
    const removed: string[] = [];
    let children;

    try {
        children = await fs.readdir(root, { withFileTypes: true });
    } catch {
        return removed;
    }

    for (const child of children) {
        if (!child.isDirectory() || !DOWNLOAD_WORK_PREFIXES.some((prefix) => child.name.startsWith(prefix))) {
            continue;
        }

        const dir = path.join(root, child.name);

        try {
            if ((await newestChange(dir)) > cutoff) {
                continue;
            }

            if (!options.dryRun) {
                await removeTree(dir);
            }

            removed.push(dir);
        } catch {
            // Gone already (another build swept it), or not removable: leave it.
        }
    }

    return removed;
}

/** The latest modification time of a directory and of everything directly inside it. */
async function newestChange(dir: string): Promise<number> {
    let newest = (await fs.stat(dir)).mtimeMs;

    for (const name of await fs.readdir(dir)) {
        try {
            newest = Math.max(newest, (await fs.lstat(path.join(dir, name))).mtimeMs);
        } catch {
            // Removed while being read.
        }
    }

    return newest;
}

/**
 * Copies a tree, skipping `.git`, any stale marker and every symbolic link (the content hash skips
 * links too), and returns the bytes copied.
 */
async function copyTree(source: string, destination: string): Promise<number> {
    await fs.mkdir(destination, { recursive: true });

    let bytes = 0;

    for (const entry of await fs.readdir(source, { withFileTypes: true })) {
        if (entry.name === GIT_DIR_NAME || entry.name === STORE_ENTRY_FILENAME || entry.isSymbolicLink()) {
            continue;
        }

        const from = path.join(source, entry.name);
        const to = path.join(destination, entry.name);

        if (entry.isDirectory()) {
            bytes += await copyTree(from, to);
        } else if (entry.isFile()) {
            const stats = await fs.stat(from);

            await fs.copyFile(from, to);
            await fs.chmod(to, stats.mode & 0o777);
            bytes += stats.size;
        }
    }

    return bytes;
}

/** The recipe store. */
export class RecipeStore implements RecipesStore {
    readonly root: string;

    constructor(private readonly deps: StoreDependencies) {
        this.root = path.normalize(path.resolve(deps.root));
    }

    entryDir(key: StoreKey): string {
        const identity = identitySegments(key.identity);

        if (identity.length < 2) {
            throw new ConfigError(`Invalid store key: '${key.identity}' is not a repository identity.`, {
                details: ["An identity is the repository's host followed by its path, as in 'github.com/sous-io/the-pantry'."],
            });
        }

        for (const segment of identity) {
            assertSafeSegment(segment, "repository identity");
        }

        assertSafeSegment(key.namespace, "namespace");
        assertSafeSegment(key.name, "recipe name");
        assertSafeSegment(key.version, "version");

        return path.join(this.root, ...identity, key.namespace, key.name, key.version);
    }

    async put(key: StoreKey, sourceDir: string, expectedHash?: ContentHash): Promise<StoreEntry> {
        const target = this.entryDir(key);
        const parent = path.dirname(target);

        await this.deps.ensureRoot?.(this.root);
        await fs.mkdir(parent, { recursive: true });

        const staging = path.join(parent, `${TEMP_PREFIX}${key.version}-${randomBytes(6).toString("hex")}`);

        try {
            const sizeBytes = await copyTree(sourceDir, staging);
            const hash = await this.deps.hashDirectory(staging);

            if (expectedHash !== undefined && !this.deps.hashesEqual(hash, expectedHash)) {
                throw new ConfigError(`The content of ${formatStoreKey(key)} does not match the hash it is pinned to.`, {
                    details: [
                        `Expected: ${expectedHash}`,
                        `Actual:   ${hash}`,
                        "Nothing was written to the store. Either the upstream files changed under a published version, or the download was damaged.",
                    ],
                });
            }

            const marker = await this.readMarker(key);

            if (marker.kind === "newer") {
                return await this.keepNewer(key, hash, marker.error);
            }

            const existing = marker.kind === "entry" ? marker.entry : undefined;

            if (existing !== undefined && !this.deps.hashesEqual(existing.hash, hash)) {
                throw new ConfigError(`The store already holds ${formatStoreKey(key)} with different content.`, {
                    details: [
                        `Stored:   ${existing.hash}`,
                        `Incoming: ${hash}`,
                        "A published version never changes, so sous will not overwrite it. Remove the entry on purpose if the version was really published again.",
                    ],
                });
            }

            const now = new Date().toISOString();
            const entry: StoreEntry = {
                formatVersion: 1,
                repo: key.identity,
                namespace: key.namespace,
                name: key.name,
                version: key.version,
                hash,
                fetchedAt: existing?.fetchedAt ?? now,
                lastAccessAt: now,
                sizeBytes,
            };

            const markerFile = path.join(target, STORE_ENTRY_FILENAME);

            await fs.writeFile(path.join(staging, STORE_ENTRY_FILENAME), this.deps.stringifyEntry(entry, marker.kind === "entry" ? marker.text : undefined, markerFile), "utf8");
            await this.swapIntoPlace(staging, target);

            return entry;
        } finally {
            await removeTree(staging);
        }
    }

    /**
     * The entry when it is here and its files match its marker's hash, refreshing the marker's
     * last access. An entry whose files changed is removed and `undefined` returned. An entry whose
     * marker is in a newer format version carries `newerMarker`, and nothing in it is written.
     */
    async get(key: StoreKey): Promise<StoreHit | undefined> {
        const marker = await this.readMarker(key);
        const dir = this.entryDir(key);

        if (marker.kind === "newer") {
            const hit: StoreHit = { dir, entry: await this.describeNewer(key, dir, marker.error), newerMarker: marker.error };

            return hit;
        }

        if (marker.kind !== "entry") {
            return undefined;
        }

        const entry = marker.entry;
        const fingerprint = await this.statFingerprint(dir);

        // The files are read and hashed only when their names, sizes or modification times differ
        // from the last verified read; an edit inside the store still changes at least one of them.
        if (entry.statFingerprint === undefined || entry.statFingerprint !== fingerprint) {
            const actual = await this.deps.hashDirectory(dir);

            if (!this.deps.hashesEqual(actual, entry.hash)) {
                if (this.deps.writable?.() === false) {
                    return undefined;
                }

                await this.remove(key);
                this.deps.warn?.(`The cached copy of ${formatStoreKey(key)} did not match its recorded content hash, so it was removed and will be fetched again.`);

                return undefined;
            }
        }

        // The marker is rewritten only to record a new fingerprint, or when the last access is a
        // day old (`gc` orders by day, so a finer stamp would only cost a write on every run).
        const now = new Date();
        const stale = now.getTime() - Date.parse(entry.lastAccessAt) >= ACCESS_GRANULARITY_MS || Number.isNaN(Date.parse(entry.lastAccessAt));

        if (!stale && entry.statFingerprint === fingerprint) {
            return { dir, entry };
        }

        const touched: StoreEntry = { ...entry, statFingerprint: fingerprint, lastAccessAt: stale ? now.toISOString() : entry.lastAccessAt };

        if (this.deps.writable?.() === false) {
            return { dir, entry: touched };
        }

        const markerFile = path.join(dir, STORE_ENTRY_FILENAME);

        await fs.writeFile(markerFile, this.deps.stringifyEntry(touched, marker.text, markerFile), "utf8");

        return { dir, entry: touched };
    }

    /** A digest of the relative path, size and modification time of every file under an entry, the marker excluded. */
    private async statFingerprint(dir: string): Promise<string> {
        const lines: string[] = [];
        const walk = async (current: string, prefix: string): Promise<void> => {
            const children = await fs.readdir(current, { withFileTypes: true });

            await Promise.all(
                children.map(async (child) => {
                    const relative = prefix === "" ? child.name : `${prefix}/${child.name}`;

                    if (child.isDirectory()) {
                        lines.push(`d ${relative}`);
                        await walk(path.join(current, child.name), relative);
                    } else if (!(prefix === "" && child.name === STORE_ENTRY_FILENAME)) {
                        const stats = await fs.lstat(path.join(current, child.name));

                        lines.push(`f ${relative} ${stats.size} ${stats.mtimeMs}`);
                    }
                }),
            );
        };

        await walk(dir, "");

        return createHash("sha1").update(lines.sort().join("\n")).digest("hex");
    }

    /** Whether the entry is here: its marker is readable, or in a newer format version. */
    async has(key: StoreKey): Promise<boolean> {
        const marker = await this.readMarker(key);

        return marker.kind === "entry" || marker.kind === "newer";
    }

    /** Removes an entry; throws `NeedsNewerSousError` for one whose marker is in a newer format version. */
    async remove(key: StoreKey): Promise<void> {
        const target = this.entryDir(key);
        const marker = await this.readMarkerFile(path.join(target, STORE_ENTRY_FILENAME));

        if (marker.kind === "newer") {
            throw marker.error;
        }

        await removeTree(target);
        await this.pruneEmptyParents(path.dirname(target));
    }

    /** Every entry whose marker this Sous reads. */
    async list(): Promise<StoreEntry[]> {
        return (await this.walk()).entries;
    }

    /**
     * Evicts the least recently used entries until the store fits `maxBytes`, never one in `keep`
     * (nor the copies entry of one, `copiesStoreKey`, which a build of it needs as much) and never
     * one whose marker is in a newer format version: such an entry is listed as kept.
     */
    async gc(options: StoreGcOptions = {}): Promise<StoreGcReport> {
        const maxBytes = options.maxBytes ?? this.deps.maxBytes?.() ?? Number.POSITIVE_INFINITY;
        const keep = options.keep ?? this.deps.pinned?.() ?? [];
        const dryRun = options.dryRun === true;
        const found = await this.walk();
        const newer = await Promise.all(found.newer.map((item) => this.describeNewer(item.key, item.dir, item.error)));
        const entries = found.entries;
        const bytesBefore = [...entries, ...newer].reduce((total, entry) => total + entry.sizeBytes, 0);
        const protectedKeys = new Set(keep.flatMap((key) => [formatStoreKey(key), formatStoreKey(copiesStoreKey(key))]));

        // Least recently used first; ties break on the key, so a pass is deterministic.
        const candidates = [...entries].sort((a, b) => {
            if (a.lastAccessAt !== b.lastAccessAt) {
                return a.lastAccessAt < b.lastAccessAt ? -1 : 1;
            }

            return formatStoreKey(storeKeyOf(a)) < formatStoreKey(storeKeyOf(b)) ? -1 : 1;
        });

        const evicted: StoreEntry[] = [];
        const kept: StoreEntry[] = [...newer];
        let bytesAfter = bytesBefore;

        for (const entry of candidates) {
            if (bytesAfter <= maxBytes || protectedKeys.has(formatStoreKey(storeKeyOf(entry)))) {
                kept.push(entry);
                continue;
            }

            if (!dryRun) {
                await this.remove(storeKeyOf(entry));
            }

            evicted.push(entry);
            bytesAfter -= entry.sizeBytes;
        }

        const abandoned = await sweepAbandonedWork(this.root, { dryRun });

        return { evicted, kept, bytesBefore, bytesAfter, dryRun, abandoned };
    }

    /** Renames a staged entry over its home, moving any old one aside first. */
    private async swapIntoPlace(staging: string, target: string): Promise<void> {
        const displaced = path.join(path.dirname(target), `${TEMP_PREFIX}old-${randomBytes(6).toString("hex")}`);
        let moved = false;

        try {
            await fs.rename(target, displaced);
            moved = true;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
                throw error;
            }
        }

        try {
            await fs.rename(staging, target);
        } catch (error) {
            if (moved) {
                await fs.rename(displaced, target);
            }

            throw error;
        }

        if (moved) {
            await removeTree(displaced);
        }
    }

    /** The marker of an entry; a damaged one is reported and treated as missing, so the store heals. */
    private async readMarker(key: StoreKey): Promise<MarkerRead> {
        const file = path.join(this.entryDir(key), STORE_ENTRY_FILENAME);
        const marker = await this.readMarkerFile(file);

        if (marker.kind === "damaged") {
            this.deps.warn?.(`The store entry marker at ${file} could not be read, so the cached copy of ${formatStoreKey(key)} was ignored. It will be fetched again.`);

            return { kind: "missing" };
        }

        return marker;
    }

    private async readMarkerFile(file: string): Promise<MarkerRead> {
        let raw: string;

        try {
            raw = await fs.readFile(file, "utf8");
        } catch {
            return { kind: "missing" };
        }

        try {
            return { kind: "entry", entry: this.deps.parseEntry(JSON.parse(raw), file), text: raw };
        } catch (error) {
            return error instanceof NeedsNewerSousError ? { kind: "newer", error } : { kind: "damaged" };
        }
    }

    /**
     * What `put` gives for an entry whose marker is in a newer format version: the entry, unchanged,
     * when its files have the hash being put; otherwise `NeedsNewerSousError`, since this Sous may
     * not replace it.
     */
    private async keepNewer(key: StoreKey, hash: ContentHash, error: NeedsNewerSousError): Promise<StoreEntry> {
        const dir = this.entryDir(key);
        const entry = await this.describeNewer(key, dir, error);

        if (this.deps.hashesEqual(entry.hash, hash)) {
            return entry;
        }

        throw new NeedsNewerSousError(
            { file: error.file, format: error.format, found: error.found, newest: error.newest, running: error.running },
            { details: [`The store holds ${formatStoreKey(key)} in ${dir} with other content than this Sous needs, and this Sous cannot replace it.`] },
        );
    }

    /**
     * An entry whose marker is in a newer format version, as this Sous sees it: the key, the hash
     * and size of its files now, and the folder's modification time for both timestamps.
     */
    private async describeNewer(key: StoreKey, dir: string, error: NeedsNewerSousError): Promise<StoreEntry> {
        const [hash, sizeBytes, stats] = await Promise.all([this.deps.hashDirectory(dir), sizeOf(dir), fs.stat(dir)]);
        const stamp = stats.mtime.toISOString();

        return { formatVersion: error.found, repo: key.identity, namespace: key.namespace, name: key.name, version: key.version, hash, fetchedAt: stamp, lastAccessAt: stamp, sizeBytes };
    }

    private async pruneEmptyParents(dir: string): Promise<void> {
        let current = dir;

        while (current.startsWith(this.root + path.sep)) {
            try {
                if ((await fs.readdir(current)).length > 0) {
                    return;
                }

                await fs.rmdir(current);
            } catch {
                return;
            }

            current = path.dirname(current);
        }
    }

    /** Every entry in the store: those whose marker this Sous reads, and those in a newer format version. */
    private async walk(): Promise<StoreWalk> {
        const found: StoreWalk = { entries: [], newer: [] };

        await this.collect(this.root, 0, found);

        return found;
    }

    /** Walks the store; any directory holding a marker is an entry, and nothing below it is walked. */
    private async collect(dir: string, depth: number, into: StoreWalk): Promise<void> {
        if (depth > MAX_STORE_DEPTH) {
            return;
        }

        let children;

        try {
            children = await fs.readdir(dir, { withFileTypes: true });
        } catch {
            return;
        }

        for (const child of children) {
            if (!child.isDirectory() || child.name.startsWith(TEMP_PREFIX) || (depth === 0 && (child.name === INDEX_CACHE_DIRNAME || child.name === TAG_CACHE_DIRNAME))) {
                continue;
            }

            const childDir = path.join(dir, child.name);
            const markerFile = path.join(childDir, STORE_ENTRY_FILENAME);
            const marker = await this.readMarkerFile(markerFile);

            if (marker.kind === "damaged") {
                this.deps.warn?.(`The store entry marker at ${markerFile} could not be read, so that cached copy was left out of the listing.`);
            } else if (marker.kind === "entry") {
                into.entries.push(marker.entry);
            } else if (marker.kind === "newer") {
                const key = this.keyAt(childDir);

                if (key !== undefined) {
                    into.newer.push({ key, dir: childDir, error: marker.error });
                }
            } else {
                await this.collect(childDir, depth + 1, into);
            }
        }
    }

    /** The key an entry directory is filed under, from its path: the identity's segments, then namespace, name and version. */
    private keyAt(dir: string): StoreKey | undefined {
        const segments = path.relative(this.root, dir).split(path.sep);

        if (segments.length < 5) {
            return undefined;
        }

        const [namespace, name, version] = segments.slice(-3) as [string, string, string];

        return { identity: segments.slice(0, -3).join("/"), namespace, name, version };
    }
}

/** What a walk of the store found. */
interface StoreWalk {
    readonly entries: StoreEntry[];
    /** The entries whose marker is in a newer format version, with the key their path files them under. */
    readonly newer: Array<{ readonly key: StoreKey; readonly dir: string; readonly error: NeedsNewerSousError }>;
}

/** The bytes of every file under a directory, links and `.git` skipped as `copyTree` skips them, the marker included. */
async function sizeOf(dir: string): Promise<number> {
    let bytes = 0;

    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        if (entry.name === GIT_DIR_NAME || entry.isSymbolicLink()) {
            continue;
        }

        const full = path.join(dir, entry.name);

        bytes += entry.isDirectory() ? await sizeOf(full) : entry.isFile() ? (await fs.stat(full)).size : 0;
    }

    return bytes;
}

/**
 * The store as every caller sees it: the machine-wide store, except while a dry run is under way
 * (`dryRunRoot` names a directory). Then a recipe is read from a temporary store in that directory
 * first and the machine-wide one second, and everything written goes to the temporary one, so a
 * dry run downloads what it needs and leaves the machine-wide store as it was.
 */
export class DryRunAwareStore implements RecipesStore {
    private temporary: { root: string; store: RecipesStore } | undefined;

    /**
     * @param real - The machine-wide store.
     * @param dryRunRoot - The temporary directory of the dry run under way, or `undefined` outside one.
     * @param storeAt - A store rooted at a directory.
     */
    constructor(
        private readonly real: RecipesStore,
        private readonly dryRunRoot: () => string | undefined,
        private readonly storeAt: (root: string) => RecipesStore,
    ) {}

    get root(): string {
        return this.overlay()?.root ?? this.real.root;
    }

    entryDir(key: StoreKey): string {
        const overlay = this.overlay();

        if (overlay !== undefined) {
            const dir = overlay.entryDir(key);

            if (existsSync(path.join(dir, STORE_ENTRY_FILENAME))) {
                return dir;
            }
        }

        return this.real.entryDir(key);
    }

    put(key: StoreKey, sourceDir: string, expectedHash?: ContentHash): Promise<StoreEntry> {
        return (this.overlay() ?? this.real).put(key, sourceDir, expectedHash);
    }

    async get(key: StoreKey): Promise<StoreHit | undefined> {
        const overlay = this.overlay();

        return (overlay === undefined ? undefined : await overlay.get(key)) ?? (await this.real.get(key));
    }

    async has(key: StoreKey): Promise<boolean> {
        const overlay = this.overlay();

        return (overlay !== undefined && (await overlay.has(key))) || (await this.real.has(key));
    }

    remove(key: StoreKey): Promise<void> {
        return (this.overlay() ?? this.real).remove(key);
    }

    list(): Promise<StoreEntry[]> {
        return this.real.list();
    }

    gc(options?: StoreGcOptions): Promise<StoreGcReport> {
        return this.real.gc(options);
    }

    /** The temporary store of the dry run under way. */
    private overlay(): RecipesStore | undefined {
        const root = this.dryRunRoot();

        if (root === undefined) {
            this.temporary = undefined;

            return undefined;
        }

        if (this.temporary?.root !== root) {
            this.temporary = { root, store: this.storeAt(root) };
        }

        return this.temporary.store;
    }
}
