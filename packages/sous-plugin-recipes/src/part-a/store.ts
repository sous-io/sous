/**
 * The machine-wide recipe store: one immutable directory per recipe version, verified
 * against its content hash.
 *
 * ```text
 * <root>/<repository identity>/<namespace>/<name>/<version>/
 *     .sous.entry.json     the marker describing this entry
 *     ...                  the recipe's files, exactly as fetched
 * ```
 *
 * The store is keyed by a repository's canonical identity, never a project's short name, since
 * every project on the machine shares it. Everything in it can be fetched again from a lockfile's
 * pins, which is what lets `gc` evict entries without asking. Writes are atomic: `put` assembles an
 * entry in a sibling temporary directory and renames it into place.
 */

import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { ConfigError } from "@sous-io/sous-plugin-api";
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
    /** Checks a parsed marker (`formats.store-entry`); throws when it is not one. */
    parseEntry(value: unknown, source: string): StoreEntry;
    /** Writes a marker in its stable form. */
    stringifyEntry(entry: StoreEntry): string;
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

/** `<identity>:namespace/name@version`, as messages name an entry. */
export function formatStoreKey(key: StoreKey): string {
    return `${key.identity}:${key.namespace}/${key.name}@${key.version}`;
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

            const existing = await this.readMarker(key);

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

            await fs.writeFile(path.join(staging, STORE_ENTRY_FILENAME), this.deps.stringifyEntry(entry), "utf8");
            await this.swapIntoPlace(staging, target);

            return entry;
        } finally {
            await removeTree(staging);
        }
    }

    async get(key: StoreKey): Promise<StoreHit | undefined> {
        const entry = await this.readMarker(key);

        if (entry === undefined) {
            return undefined;
        }

        const dir = this.entryDir(key);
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

        await fs.writeFile(path.join(dir, STORE_ENTRY_FILENAME), this.deps.stringifyEntry(touched), "utf8");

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

    async has(key: StoreKey): Promise<boolean> {
        return (await this.readMarker(key)) !== undefined;
    }

    async remove(key: StoreKey): Promise<void> {
        const target = this.entryDir(key);

        await removeTree(target);
        await this.pruneEmptyParents(path.dirname(target));
    }

    async list(): Promise<StoreEntry[]> {
        const entries: StoreEntry[] = [];

        await this.collect(this.root, 0, entries);

        return entries;
    }

    async gc(options: StoreGcOptions = {}): Promise<StoreGcReport> {
        const maxBytes = options.maxBytes ?? this.deps.maxBytes?.() ?? Number.POSITIVE_INFINITY;
        const keep = options.keep ?? this.deps.pinned?.() ?? [];
        const dryRun = options.dryRun === true;
        const entries = await this.list();
        const bytesBefore = entries.reduce((total, entry) => total + entry.sizeBytes, 0);
        const protectedKeys = new Set(keep.map(formatStoreKey));

        // Least recently used first; ties break on the key, so a pass is deterministic.
        const candidates = [...entries].sort((a, b) => {
            if (a.lastAccessAt !== b.lastAccessAt) {
                return a.lastAccessAt < b.lastAccessAt ? -1 : 1;
            }

            return formatStoreKey(storeKeyOf(a)) < formatStoreKey(storeKeyOf(b)) ? -1 : 1;
        });

        const evicted: StoreEntry[] = [];
        const kept: StoreEntry[] = [];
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

    /** The marker of an entry; an unreadable one is reported and treated as absent, so the store heals. */
    private async readMarker(key: StoreKey): Promise<StoreEntry | undefined> {
        const file = path.join(this.entryDir(key), STORE_ENTRY_FILENAME);
        const marker = await this.readMarkerFile(file);

        if (marker === "unreadable") {
            this.deps.warn?.(`The store entry marker at ${file} could not be read, so the cached copy of ${formatStoreKey(key)} was ignored. It will be fetched again.`);

            return undefined;
        }

        return marker;
    }

    private async readMarkerFile(file: string): Promise<StoreEntry | "unreadable" | undefined> {
        let raw: string;

        try {
            raw = await fs.readFile(file, "utf8");
        } catch {
            return undefined;
        }

        try {
            return this.deps.parseEntry(JSON.parse(raw), file);
        } catch {
            return "unreadable";
        }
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

    /** Walks the store; any directory holding a readable marker is an entry, and nothing below it is walked. */
    private async collect(dir: string, depth: number, into: StoreEntry[]): Promise<void> {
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

            if (marker === "unreadable") {
                this.deps.warn?.(`The store entry marker at ${markerFile} could not be read, so that cached copy was left out of the listing.`);
            } else if (marker !== undefined) {
                into.push(marker);
            } else {
                await this.collect(childDir, depth + 1, into);
            }
        }
    }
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
