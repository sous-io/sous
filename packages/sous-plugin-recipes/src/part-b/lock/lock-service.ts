/**
 * The lockfile: `.sous/sous.lock.json` records the exact version and content
 * hash of everything a project uses, so a fresh clone restores to the same bytes with no prompts.
 * What only override files subscribe to is pinned in the override lockfile instead
 * (`override-lock.ts`); this service reads the two as one and splits each write between them.
 * Parsing never works out a repository identity; this service
 * fills in a missing one after parsing.
 *
 * A lockfile in a newer format version than this Sous reads stops every read, and so every write,
 * with `NeedsNewerSousError`; the file is never changed. A rewrite keeps what this Sous left out
 * when it read the file.
 */

import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { ConfigError, NotFoundError, type ProjectInfo, type ServiceContext } from "@sous-io/sous-plugin-api";
import type { FormatParser, LockedRecipe, Lockfile } from "@sous-io/sous-plugin-formats/types";
import type { LockDiff, LockWriteOptions, RecipesLock, RepoEntry, ResolvedRecipe, RestoreReport, RetiredRecipe, RetiredReplacement, SubscriptionEntry } from "../../types.js";
import { LOCKFILE_NAME } from "../constants.js";
import { ensureInStore } from "../fetch/restore.js";
import type { PartBRuntime } from "../runtime.js";
import { messageOf, sortKeys, subscribableRef, trustedWhileBuilding } from "../support.js";
import { mergeLockfiles, overrideLockfilePath, setOnlyByOverrides, splitLockfile, type LockSides, type SplitLockfile } from "./override-lock.js";
import { applyResolution, diffLockfiles, emptyLockfile, heldVersions, lockedClosure, lockedVersions, keysHeldBySubscription, removeHolder, restoredLabel, sortRecipes, type LockRepoInput } from "./lockfile-ops.js";
import { plainSubscriptionKey, reachability } from "./reachable.js";
import { projectRecipeKeys } from "../project/project-recipes.js";
import { notInForceAfterMove, trustedWithMoved } from "../moved/moved.js";

/** The repositories the project trusts now: `recipes.trust` when it exists, else the config. */
export function trustedRepos(ctx: Pick<ServiceContext, "services" | "config">): Record<string, RepoEntry> {
    if (ctx.services.has("recipes.trust")) {
        return ctx.services.get("recipes.trust").trusted();
    }

    return trustedWhileBuilding(ctx.config.get<Record<string, RepoEntry>>("repos"));
}

/** One lockfile file as it was read. */
export interface LockfileRead {
    /** The lockfile; an empty one when there is no file. */
    readonly lockfile: Lockfile;
    /** The file's text, which a rewrite hands back so what this Sous left out survives; absent when there is no file. */
    readonly text?: string;
}

/**
 * Reads one lockfile file (the project's, or an override lockfile) with no repository identity
 * filled in. A missing file is an empty lockfile. A file in a newer lockfile format version throws
 * `NeedsNewerSousError` naming the file, so no command goes on with pins it cannot read; a file
 * that cannot be read, is not JSON, or does not check throws a `ConfigError` naming it.
 *
 * ```ts
 * readLockfileFile("/work/.sous/sous.lock.json", ctx.services.get("formats.lockfile"), "Restore it from version control.");
 * // { lockfile: { formatVersion: 1, repos: { ... }, recipes: { ... } }, text: "{\n  \"formatVersion\": 1, ..." }
 * ```
 *
 * @param fix - What to do when the file is not JSON.
 */
export function readLockfileFile(file: string, format: Pick<FormatParser<Lockfile>, "parse">, fix: string): LockfileRead {
    let text: string;

    try {
        text = fs.readFileSync(file, "utf8");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return { lockfile: emptyLockfile() };
        }

        throw new ConfigError(`Sous could not read the lockfile at ${file}.`, { details: [messageOf(error)] });
    }

    let parsed: unknown;

    try {
        parsed = JSON.parse(text);
    } catch (error) {
        throw new ConfigError(`Sous could not read the lockfile at ${file} as JSON.`, {
            details: [messageOf(error), fix],
        });
    }

    return { lockfile: format.parse(parsed, file), text };
}

/** `recipes.lock`. */
export class LockService implements RecipesLock {
    constructor(
        private readonly ctx: ServiceContext,
        private readonly runtime: PartBRuntime,
    ) {}

    path(): string {
        return path.join(this.project().sousDir, LOCKFILE_NAME);
    }

    overridePath(): string {
        return overrideLockfilePath(this.runtime.homePaths().root, this.project().root);
    }

    /** The project, or an error saying there is none. */
    private project(): ProjectInfo {
        const project = this.ctx.project;

        if (project === undefined) {
            throw new ConfigError("There is no sous project here, so there is no lockfile.", {
                details: ["Run 'sous init' to set one up, or run sous from inside a project."],
            });
        }

        return project;
    }

    read(): Lockfile {
        const { project, override } = this.readParts();

        return mergeLockfiles(project, override);
    }

    /** The project lockfile and the override lockfile, each as written. */
    private readParts(): SplitLockfile {
        const { project, override } = this.readFiles();

        return { project: project.lockfile, override: override.lockfile };
    }

    /** The project lockfile and the override lockfile, each as written, with the text each was read from. */
    private readFiles(): { project: LockfileRead; override: LockfileRead } {
        const read = (file: string, fix: string): LockfileRead => {
            const found = readLockfileFile(file, this.ctx.services.get("formats.lockfile"), fix);

            return { ...found, lockfile: this.withIdentities(found.lockfile) };
        };

        return {
            project: read(this.path(), "The lockfile is written by sous and committed with the project; restoring it from version control is usually the quickest fix."),
            override: read(this.overridePath(), "The override lockfile is written by sous and kept outside the project; deleting it and running 'sous build' writes it again."),
        };
    }

    async write(lockfile: Lockfile, options: LockWriteOptions = {}): Promise<LockDiff> {
        const files = this.readFiles();
        const previous: SplitLockfile = { project: files.project.lockfile, override: files.override.lockfile };
        const before = mergeLockfiles(previous.project, previous.override);
        // A lockfile made from resolved recipes says nothing about migrations, so the version the
        // project last migrated to is carried over from the file.
        const migratedVersion = lockfile.migratedVersion ?? before.migratedVersion;
        const after = this.withIdentities({ ...lockfile, recipes: sortRecipes(lockfile.recipes), ...(migratedVersion === undefined ? {} : { migratedVersion }) });
        const diff = this.diff(before, after);

        if (options.dryRun) {
            return diff;
        }

        const file = this.path();
        const created = !fs.existsSync(file);
        const split = splitLockfile(after, this.sides(after, options.heldByOverrides), previous);
        const overrideFile = this.overridePath();

        this.writeFile(file, split.project, files.project.text);

        if (Object.keys(split.override.recipes).length > 0) {
            this.writeFile(overrideFile, { ...split.override, project: this.project().root }, files.override.text);
        } else {
            this.removeFile(overrideFile);
        }

        await this.runtime.emit("recipes.locked", { path: file, diff, ...(created ? { created: true } : {}) });

        return diff;
    }

    /**
     * Writes one lockfile file in its stable form, through a temporary file. What reading
     * `previous` (the file's text as it was read) left out is written back.
     */
    private writeFile(file: string, lockfile: Lockfile, previous: string | undefined): void {
        const temporary = path.join(path.dirname(file), `.${path.basename(file)}.tmp-${process.pid}`);

        try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(temporary, this.ctx.services.get("formats.lockfile").stringify(lockfile, previous, file), "utf8");
            fs.renameSync(temporary, file);
        } catch (error) {
            fs.rmSync(temporary, { force: true });
            throw new ConfigError(`Sous could not write the lockfile at ${file}.`, { details: [messageOf(error)] });
        }
    }

    /** Removes the override lockfile once it pins nothing. */
    private removeFile(file: string): void {
        try {
            fs.rmSync(file, { force: true });
        } catch (error) {
            throw new ConfigError(`Sous could not remove the override lockfile at ${file}.`, { details: [messageOf(error)] });
        }
    }

    /** Which subscriptions and repositories project files set, and which only override files set. */
    private sides(lockfile: Lockfile, written: LockWriteOptions["heldByOverrides"] = {}): LockSides {
        const config = this.ctx.config;
        const configured = Object.keys(config.get<Record<string, SubscriptionEntry>>("subscriptions") ?? {});
        const subscriptions = [...new Set([...configured, ...(written.subscriptions ?? [])])];
        const overrideOnly = subscriptions.filter((key) => written.subscriptions?.includes(key) === true || setOnlyByOverrides(config, "subscriptions", key));

        return {
            projectSubscriptions: subscriptions.filter((key) => !overrideOnly.includes(key)).map((key) => this.keyOf(key)),
            overrideSubscriptions: overrideOnly.map((key) => this.keyOf(key)),
            overrideRepos: Object.keys(lockfile.repos).filter((name) => written.repos?.includes(name) === true || setOnlyByOverrides(config, "repos", name)),
            projectRecipes: projectRecipeKeys(this.ctx.entities),
        };
    }

    inPlace(): boolean {
        const previous = this.readParts();
        const merged = mergeLockfiles(previous.project, previous.override);
        const split = splitLockfile(merged, this.sides(merged), previous);
        const same = (one: Lockfile, other: Lockfile): boolean => isDeepStrictEqual(placement(one), placement(other));

        return same(split.project, previous.project) && same(split.override, previous.override);
    }

    exists(): boolean {
        try {
            return fs.existsSync(this.path());
        } catch {
            return false;
        }
    }

    migratedVersion(): string | undefined {
        return this.read().migratedVersion;
    }

    async setMigratedVersion(version: string, options: { dryRun?: boolean } = {}): Promise<void> {
        await this.write({ ...this.read(), migratedVersion: version }, options);
    }

    diff(before: Lockfile, after: Lockfile): LockDiff {
        return diffLockfiles(before, after);
    }

    /**
     * The lockfile resolved recipes make. Entries reached from a switched-off subscription, or from
     * a repository switched off here, keep their pins, so one developer switching a recipe
     * off never removes it for the others.
     */
    fromResolved(resolved: readonly ResolvedRecipe[], previous: Lockfile = this.read()): Lockfile {
        const trusted = trustedRepos(this.ctx);
        const repos: Record<string, LockRepoInput> = {};

        for (const recipe of resolved) {
            const url = trusted[recipe.repo]?.url ?? previous.repos[recipe.repo]?.url;

            if (url !== undefined && repos[recipe.repo] === undefined) {
                const indexHash = this.indexHash(recipe.repo) ?? previous.repos[recipe.repo]?.indexHash;

                repos[recipe.repo] = { url, identity: recipe.identity, ...(indexHash === undefined ? {} : { indexHash }) };
            }
        }

        const fresh = applyResolution(emptyLockfile(), resolved, repos, (url) => this.runtime.tryIdentity(url));
        const kept = this.keptPins(previous, fresh);

        if (kept.length === 0) {
            return fresh;
        }

        const recipes: Record<string, LockedRecipe> = { ...fresh.recipes };
        const lockedRepos = { ...fresh.repos };

        for (const key of kept) {
            const entry = previous.recipes[key];

            recipes[key] = entry;
            lockedRepos[entry.repo] ??= previous.repos[entry.repo];
        }

        // A kept recipe keeps its holds too: a recipe it shares with an active one still lists it
        // in `requestedBy`, with the version pinned for it alone when it had one, so the lockfile
        // matches what a machine with the subscription switched on writes.
        for (const [key, entry] of Object.entries(fresh.recipes)) {
            const before = previous.recipes[key];
            const holds = kept.filter((holder) => before?.requestedBy.includes(holder) === true && !entry.requestedBy.includes(holder));

            if (before === undefined || holds.length === 0) {
                continue;
            }

            const pins = { ...entry.pins };

            for (const holder of holds) {
                const pin = before.pins?.[holder];

                if (pin !== undefined) {
                    pins[holder] = pin;
                }
            }

            recipes[key] = {
                ...entry,
                requestedBy: sortKeys([...entry.requestedBy, ...holds]),
                ...(Object.keys(pins).length === 0 ? {} : { pins: sortObject(pins) }),
            };
        }

        return { formatVersion: 1, repos: sortObject(lockedRepos), recipes: sortRecipes(recipes) };
    }

    /**
     * Fills in a repository's missing `indexHash` from the cached index, so a lockfile written while
     * the cache had no hash regains it without waiting for a pin to change. A hash already recorded
     * is left alone: it names the index the pins were resolved against.
     */
    withIndexHashes(lockfile: Lockfile): Lockfile {
        let changed = false;
        const repos: Lockfile["repos"] = {};

        for (const [name, entry] of Object.entries(lockfile.repos)) {
            const indexHash = entry.indexHash === undefined ? this.indexHash(name) : undefined;

            repos[name] = indexHash === undefined ? entry : { ...entry, indexHash };
            changed ||= indexHash !== undefined;
        }

        return changed ? { ...lockfile, repos } : lockfile;
    }

    /** Drops one holder, refcounted (used by unsubscribing and removing a repository). */
    removeHolder(lockfile: Lockfile, holder: string): Lockfile {
        return removeHolder(lockfile, holder, this.safePath());
    }

    async restore(options: { keys?: readonly string[]; signal?: AbortSignal } = {}): Promise<RestoreReport> {
        const lockfile = this.read();
        // By default only the pins in force here: a switched-off subscription keeps its pin
        // for the others, and this machine downloads nothing for it.
        const wanted =
            options.keys === undefined
                ? reachability({
                      lockfile,
                      subscriptions: this.ctx.config.get("subscriptions"),
                      repos: trustedWithMoved(this.ctx.config.get<Record<string, RepoEntry>>("repos") ?? {}, lockfile),
                      keyOf: (key) => this.keyOf(key),
                      projectRecipes: projectRecipeKeys(this.ctx.entities),
                  }).reached.filter((key) => !notInForceAfterMove(lockfile).has(key))
                : options.keys.filter((key) => Object.hasOwn(lockfile.recipes, key));
        // A lockfile the move off a retired repository has not rewritten yet still restores (`moved.ts`).
        const trusted = trustedWithMoved(trustedRepos(this.ctx), lockfile);
        const restored: string[] = [];
        const alreadyPresent: string[] = [];
        const failed: Array<{ key: string; reason: string }> = [];
        const deps = {
            store: this.ctx.services.get("recipes.store"),
            cache: this.runtime.indexCore(),
            hosts: this.ctx.entities.list("repository-host"),
            context: this.runtime.hostContext(undefined, options.signal),
            freshnessSeconds: this.ctx.config.get<{ freshnessSeconds?: number }>("store")?.freshnessSeconds,
        };

        for (const key of sortKeys(wanted)) {
            const entry = lockfile.recipes[key];
            const repo = lockfile.repos[entry.repo];
            const identity = repo?.identity;

            if (repo === undefined || identity === undefined) {
                failed.push({ key, reason: `The lockfile does not say where the repository '${entry.repo}' lives.` });
                continue;
            }

            if (trusted[entry.repo] === undefined) {
                failed.push({ key, reason: `The repository '${entry.repo}' is not trusted in this project, so nothing is downloaded from it.` });
                continue;
            }

            // The shared version, then each version pinned for one holder alone: each is fetched and verified.
            for (const locked of lockedVersions(entry)) {
                const label = restoredLabel(key, locked);

                try {
                    const provider = trusted[entry.repo].provider;
                    const outcome = await ensureInStore(
                        { key, entry: { ...entry, version: locked.version, hash: locked.hash }, repo: entry.repo, url: repo.url, identity, ...(provider === undefined ? {} : { provider }) },
                        deps,
                    );

                    (outcome.downloaded ? restored : alreadyPresent).push(label);
                } catch (error) {
                    failed.push({ key: label, reason: messageOf(error) });
                }
            }
        }

        // What the config build, or a resolve reading manifests, downloaded a moment ago was
        // restored too, just earlier.
        const fetched = this.runtime.takeFetched(alreadyPresent);
        const earlier = alreadyPresent.filter((key) => fetched.includes(key));

        return { restored: sortKeys([...restored, ...earlier]), alreadyPresent: alreadyPresent.filter((key) => !fetched.includes(key)), failed };
    }

    retired(lockfile: Lockfile = this.read(), keys?: readonly string[]): RetiredRecipe[] {
        const trusted = trustedRepos(this.ctx);
        const cache = this.ctx.services.get("recipes.index-cache");
        const subscriptions = this.ctx.config.get<Record<string, SubscriptionEntry>>("subscriptions") ?? {};
        const direct = new Map<string, string>();
        const found: RetiredRecipe[] = [];

        for (const [subscription, entry] of Object.entries(subscriptions)) {
            if (entry?.enabled !== false && subscription.includes("/")) {
                direct.set(this.keyOf(subscription), subscription);
            }
        }

        // The short name this project gives each repository it added, by identity.
        const byIdentity = new Map<string, string>();

        for (const [name, entry] of Object.entries(trusted)) {
            const identity = this.runtime.tryIdentity(entry.url);

            if (identity !== undefined && !byIdentity.has(identity)) {
                byIdentity.set(identity, name);
            }
        }

        for (const key of sortKeys(keys ?? Object.keys(lockfile.recipes))) {
            const entry = lockfile.recipes[key];
            let index;

            try {
                index = entry === undefined ? undefined : cache.cached(entry.repo)?.index;
            } catch {
                index = undefined;
            }

            if (entry === undefined || index === undefined || Object.hasOwn(index.recipes, key) || index.retired?.[key] === undefined) {
                continue;
            }

            const home = { name: entry.repo, identity: lockfile.repos[entry.repo]?.identity ?? entry.repo };
            const replacements = (index.retired[key].replacements ?? []).map((replacement): RetiredReplacement => ({
                key: replacement.key,
                ...subscribableRef(replacement, home, byIdentity),
            }));
            const subscription = direct.get(key);

            found.push({
                key,
                repo: entry.repo,
                version: entry.version,
                requestedBy: [...entry.requestedBy],
                ...(subscription === undefined ? {} : { subscription }),
                replacements,
            });
        }

        return found;
    }

    held(lockfile: Lockfile, except: Iterable<string> = []): { keep: Record<string, string>; keepPins: Record<string, Record<string, string>> } {
        return heldVersions(lockfile, except);
    }

    get(key: string): LockedRecipe | undefined {
        return this.read().recipes[key];
    }

    /** The same as {@link get}, throwing when the key is not pinned. */
    require(key: string): LockedRecipe {
        const entry = this.get(key);

        if (entry === undefined) {
            throw new NotFoundError("pinned recipe", key, `The lockfile does not pin '${key}'.`);
        }

        return entry;
    }

    /** Pins the new lockfile lacks that the previous one keeps for switched-off subscriptions and repositories. */
    private keptPins(previous: Lockfile, fresh: Lockfile): string[] {
        const subscriptions = this.ctx.config.get<Record<string, SubscriptionEntry>>("subscriptions") ?? {};
        const repos = this.ctx.config.get<Record<string, RepoEntry>>("repos") ?? {};
        const roots: string[] = [];

        for (const [key, entry] of Object.entries(subscriptions)) {
            if (entry?.enabled === false) {
                roots.push(...keysHeldBySubscription(previous, this.keyOf(key)));
            }
        }

        for (const [key, entry] of Object.entries(previous.recipes)) {
            if (repos[entry.repo]?.enabled === false && entry.requestedBy.length > 0) {
                roots.push(key);
            }
        }

        return lockedClosure(previous, roots).filter((key) => !Object.hasOwn(fresh.recipes, key));
    }

    /** The stored key a subscription key names. */
    private keyOf(subscription: string): string {
        try {
            const format = this.ctx.services.get("refs.format");

            return format.key(format.parseNamedRef(subscription, "config"));
        } catch {
            return plainSubscriptionKey(subscription);
        }
    }

    /** The hash of the cached index a resolution in this repository used. */
    private indexHash(repo: string): Lockfile["repos"][string]["indexHash"] {
        const entry = trustedRepos(this.ctx)[repo];
        const identity = entry === undefined ? undefined : this.runtime.tryIdentity(entry.url);

        return identity === undefined ? undefined : this.runtime.indexCore().readMeta(identity)?.hash;
    }

    /** Fills in a missing identity from the URL. */
    private withIdentities(lockfile: Lockfile): Lockfile {
        let changed = false;
        const repos: Lockfile["repos"] = {};

        for (const [name, entry] of Object.entries(lockfile.repos)) {
            if (entry.identity === undefined) {
                const identity = this.runtime.tryIdentity(entry.url);

                if (identity !== undefined) {
                    repos[name] = { ...entry, identity };
                    changed = true;
                    continue;
                }
            }

            repos[name] = entry;
        }

        return changed ? { ...lockfile, repos } : lockfile;
    }

    private safePath(): string {
        try {
            return this.path();
        } catch {
            return "the lockfile";
        }
    }
}

/** A copy of an object with its keys sorted. */
function sortObject<T>(value: Record<string, T>): Record<string, T> {
    const sorted: Record<string, T> = {};

    for (const key of sortKeys(Object.keys(value))) {
        sorted[key] = value[key];
    }

    return sorted;
}

/** What decides where a lockfile's entries go: its recipes and repositories, without `project` or `migratedVersion`. */
function placement(lockfile: Lockfile): Pick<Lockfile, "recipes" | "repos"> {
    return { recipes: lockfile.recipes, repos: lockfile.repos };
}
