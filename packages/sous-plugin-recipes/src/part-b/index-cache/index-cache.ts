/**
 * The index cache: one copy of each repository's index under
 * `$SOUS_HOME/cache/_indexes/<identity>.json`, beside a sidecar recording when it was fetched and
 * checked. The index is read where the repository's `sous.repo.yaml` says it is (`published-read.ts`):
 * embedded in the manifest, in an index file, or built from the repository's tags (`from-tags.ts`). A failed upstream check never breaks a build: when a cached copy exists it
 * is used, marked `stale`.
 *
 * An overlay folds facts sous knows (the core recipe it ships) into every copy it hands out, never
 * into the file on disk, so the cached copy stays an honest record of what the repository served.
 *
 * {@link IndexCacheCore} is keyed by identity and needs no config, so the `recipes.fetch`
 * contributor uses it while the config is built; {@link IndexCacheService} is the contract, keyed
 * by the project's short names.
 *
 * During a dry run ({@link DryRuns}) the cache reads upstream exactly as it otherwise would, keeps
 * what it read in memory instead of on disk, and every later read in the same run sees it.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ConfigError, NotFoundError } from "@sous-io/sous-plugin-api";
import type { ContentHash, FormatsRepoLocation, IndexFile, WritableFormatParser } from "@sous-io/sous-plugin-formats/types";
import type {
    CachedIndex,
    EnsureInStoreOptions,
    EnsureInStoreTarget,
    EnsuredRecipe,
    GetIndexOptions,
    IndexMeta,
    IndexReadFailure,
    IndexUpstreamTarget,
    RecipesIndexCache,
    RepoEntry,
    RepositoryHostContext,
    RepositoryHostEntity,
    RepositoryToken,
} from "../../types.js";
import type { CanonicalRepository } from "@sous-io/sous-plugin-refs/types";
import { ensureInStore } from "../fetch/restore.js";
import { DEFAULT_FRESHNESS_SECONDS } from "../constants.js";
import { hostFor, identitySegments, messageOf } from "../support.js";
import type { DryRuns } from "./dry-run.js";
import { shouldCheckUpstream } from "./freshness.js";
import type { TagsIndexBuilder } from "./from-tags.js";
import { fromIndexFile, followManifest, missingIndexFile, readPublishedData, type PublishedRead, type PublishedReadFormats, type RepoFileReader } from "./published-read.js";
import { DEFAULT_STRATEGY_MEMORY_SECONDS, findToken, IndexReadError, readThroughChain, stillFirst, StrategyMemoryFile } from "./read-chain.js";

/** The index file of a repository released before its manifest said where its index is. */
export const INDEX_FILE_NAME = "sous.index.json";

/** What `IndexMeta.readFrom` says of an index built from a repository's tags. */
export const READ_FROM_TAGS = "tags";

/** The suffix of the sidecar beside each cached index. */
export const INDEX_SIDECAR_SUFFIX = ".meta.json";

/** A fact folded into every copy of an index the cache hands out. Must be pure. */
export type IndexOverlay = (identity: string, index: IndexFile) => IndexFile;

/** One repository, as the cache needs it. */
export interface IndexTarget {
    /** The project's short name. */
    readonly name: string;
    readonly url: string;
    readonly identity: string;
    /** The `repository-host` entity id, when the entry names one. */
    readonly provider?: string;
}

/** What the core is built from. */
export interface IndexCacheCoreOptions {
    /** The directory cached indexes live in (`host.sous-home` `indexCache`). */
    readonly directory: string;
    /** `read-strategies.json`. */
    readonly strategiesFile: string;
    readonly parser: WritableFormatParser<IndexFile>;
    /** The manifest formats a repository's `sous.repo.yaml` is read with. */
    readonly formats: Omit<PublishedReadFormats, "indexFile" | "repoLocation"> & { readonly repoLocation: PublishedReadFormats["repoLocation"] & Pick<FormatsRepoLocation, "find"> };
    /** Builds the index of a repository that publishes through its tags alone; without it, such a repository cannot be read. */
    readonly tags?: TagsIndexBuilder;
    /** The `repository-host` entities, read on every fetch. */
    readonly hosts: () => readonly RepositoryHostEntity[];
    /** What a host's methods get. */
    readonly hostContext: () => RepositoryHostContext;
    /** The running sous version, recorded as the generator of an index sous makes up itself. */
    readonly generator?: () => string;
    /** How long a remembered read strategy or clone URL stays first (`store.strategyMemorySeconds`). Default seven days. */
    readonly strategyMemorySeconds?: () => number;
    readonly now?: () => Date;
    /** The dry runs of this process: while one is under way, nothing is written to disk. */
    readonly dryRuns?: DryRuns;
}

/** An index read, its sidecar, and whether it came from upstream. */
export type CacheLookup = CachedIndex & {
    /** Why upstream could not be read, when the copy is stale. */
    readonly problem?: string;
    readonly failure?: IndexReadFailure;
};

/** How the core is asked for an index. */
export interface CoreGetOptions extends GetIndexOptions {
    /** How long a check stays good. Default 300 seconds. */
    freshnessSeconds?: number;
    /** The hosts to read through, while the config is built and the engine's entities are not settled. */
    hosts?: readonly RepositoryHostEntity[];
}

/**
 * How long a failed upstream check stands for this process: within it, later reads of the same
 * repository answer from the cached copy without trying upstream again. It is kept in memory
 * only, so the next command checks upstream again.
 */
export const FAILED_CHECK_RETRY_MS = 60_000;

/** What reading upstream gave: an index, or word that the cached copy's file has not changed. */
type Upstream =
    | {
          readonly index: IndexFile;
          /** What the cache stores and hashes (`PublishedRead`'s `text`). */
          readonly text: string;
          readonly etag?: string;
          readonly strategy: string;
          readonly readFrom: string;
          /** Built from tags without the versions' dependencies: handed out, never cached. */
          readonly partial?: true;
      }
    | { readonly notModified: true; readonly etag?: string; readonly strategy: string; readonly readFrom: string };

/** The identity-keyed index cache. */
export class IndexCacheCore {
    private overlay: IndexOverlay | undefined;
    private readonly memory: StrategyMemoryFile;
    private readonly now: () => Date;
    /** Upstream checks that failed in this process, by identity. */
    private readonly failedChecks = new Map<string, { at: number; error: unknown }>();
    /** Repositories whose stale fallback has been reported in this process. */
    private readonly staleNoticed = new Set<string>();
    /** Upstream reads under way, by identity and whether they are `latest` reads. */
    private readonly inFlight = new Map<string, Promise<CacheLookup>>();
    /** Refused tokens already warned about in this process. */
    private readonly warnedTokens = new Set<string>();
    /** The token each repository's index was read with in this process, and the values its host refused. */
    private readonly readTokens = new Map<string, { token?: RepositoryToken; refused: readonly string[] }>();
    /** The token each repository's downloads use in this process, looked up once. */
    private readonly downloadTokens = new Map<string, Promise<RepositoryToken | undefined>>();
    /** The repositories whose index is being built from tags, so settling never waits on itself. */
    private readonly buildingFromTags = new Set<string>();

    constructor(private readonly options: IndexCacheCoreOptions) {
        this.memory = new StrategyMemoryFile(options.strategiesFile, () => options.dryRuns?.current() === undefined);
        this.now = options.now ?? (() => new Date());
    }

    /** The directory cached indexes live in. */
    get directory(): string {
        return this.options.directory;
    }

    /** How long a remembered read strategy or clone URL stays first, in seconds. */
    memorySeconds(): number {
        try {
            return this.options.strategyMemorySeconds?.() ?? DEFAULT_STRATEGY_MEMORY_SECONDS;
        } catch {
            return DEFAULT_STRATEGY_MEMORY_SECONDS;
        }
    }

    /** The clone URL a repository's downloads try first, while it is remembered. */
    downloadFirst(identity: string): string | undefined {
        const download = this.memory.read()[identity]?.download;

        return download !== undefined && stillFirst(download.since, this.now(), this.memorySeconds()) ? download.url : undefined;
    }

    /**
     * Records how a download went: the clone URL that worked (kept first from when it first became
     * first), or, with `undefined`, that none did.
     */
    noteDownload(identity: string, url: string | undefined, triedFirst: string | undefined): void {
        if (url === undefined) {
            this.memory.rememberDownload(identity, undefined);

            return;
        }

        const previous = this.memory.read()[identity]?.download;
        const timestamp = this.now().toISOString();
        const since = previous !== undefined && previous.url === url && triedFirst === url ? previous.since : timestamp;

        this.memory.rememberDownload(identity, { url, lastSuccess: timestamp, since });
    }

    /**
     * The token a repository's recipe downloads hand to git: the one its index was read with in
     * this process, else the first a token source finds that the host has not refused.
     */
    downloadToken(identity: string, host: RepositoryHostEntity, repository: CanonicalRepository, ctx: RepositoryHostContext): Promise<RepositoryToken | undefined> {
        let pending = this.downloadTokens.get(identity);

        if (pending === undefined) {
            const read = this.readTokens.get(identity);

            pending = read?.token !== undefined ? Promise.resolve(read.token) : findToken({ host, repository }, ctx, read?.refused ?? []).catch(() => undefined);
            this.downloadTokens.set(identity, pending);
        }

        return pending;
    }

    /** Whether a dry run is under way in this process. */
    inDryRun(): boolean {
        return this.options.dryRuns?.current() !== undefined;
    }

    /** The temporary directory the dry run under way downloads recipes to, made on first use; `undefined` outside a dry run. */
    dryRunDirectory(): string | undefined {
        return this.options.dryRuns?.current()?.downloads();
    }

    /** Installs an overlay only when none is installed yet. */
    setOverlayIfNone(overlay: IndexOverlay): void {
        this.overlay ??= overlay;
    }

    /** Installs the overlay folded into every index handed out from now on. */
    setOverlay(overlay: IndexOverlay | undefined): void {
        this.overlay = overlay;
    }

    /** Where a repository's cached index is written: `_indexes/github.com/sous-io/the-pantry.json`. */
    indexPath(identity: string): string {
        return this.fileFor(identity, ".json");
    }

    /** Where its sidecar is written. */
    sidecarPath(identity: string): string {
        return this.fileFor(identity, INDEX_SIDECAR_SUFFIX);
    }

    /** What sous remembers about a cached index, or `undefined`; a damaged sidecar costs only a refetch. */
    readMeta(identity: string): IndexMeta | undefined {
        const dryRun = this.options.dryRuns?.current();

        if (dryRun?.forgotten.has(identity) === true) {
            return undefined;
        }

        const held = dryRun?.metas.get(identity);

        if (held !== undefined) {
            return held;
        }

        try {
            const raw = JSON.parse(fs.readFileSync(this.sidecarPath(identity), "utf8")) as IndexMeta;

            return typeof raw?.fetchedAt === "string" ? raw : undefined;
        } catch {
            return undefined;
        }
    }

    /** Writes a sidecar; during a dry run, keeps it in memory instead. */
    writeMeta(identity: string, meta: IndexMeta): void {
        const dryRun = this.options.dryRuns?.current();

        if (dryRun !== undefined) {
            dryRun.metas.set(identity, meta);
            dryRun.forgotten.delete(identity);

            return;
        }

        const file = this.sidecarPath(identity);

        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `${JSON.stringify(sorted(meta), null, 4)}\n`, "utf8");
    }

    /** The cached index, overlaid, or `undefined` when none is cached or it no longer parses. */
    readCached(identity: string): IndexFile | undefined {
        const raw = this.readRaw(identity);

        return raw === undefined ? undefined : this.applyOverlay(identity, raw);
    }

    /**
     * The cached index as written, with no overlay. It is parsed from the text the repository served,
     * labelled with the cache file's path, so what the index format leaves out (a version this Sous
     * cannot read) is recorded again in every process that reads it (`formats.ignored`).
     */
    readRaw(identity: string): IndexFile | undefined {
        const dryRun = this.options.dryRuns?.current();

        if (dryRun?.forgotten.has(identity) === true) {
            return undefined;
        }

        const held = dryRun?.indexes.get(identity);

        if (held !== undefined) {
            return held;
        }

        const file = this.indexPath(identity);
        const text = this.readText(identity);

        if (text === undefined) {
            return undefined;
        }

        try {
            return this.options.parser.parse(JSON.parse(text), file);
        } catch {
            return undefined;
        }
    }

    /** The cached index file's text, or `undefined` when none is cached. */
    private readText(identity: string): string | undefined {
        try {
            return fs.readFileSync(this.indexPath(identity), "utf8");
        } catch {
            return undefined;
        }
    }

    /**
     * Writes an index as a repository served it: `text` exactly (`PublishedRead`'s `text`), so the
     * cached copy keeps what this Sous does not read, and its hash is the hash of what was served.
     * During a dry run, keeps the parsed `index` in memory instead. Returns the hash of `text`.
     */
    writeIndex(identity: string, index: IndexFile, text: string): ContentHash {
        const dryRun = this.options.dryRuns?.current();

        if (dryRun !== undefined) {
            dryRun.indexes.set(identity, index);
            dryRun.forgotten.delete(identity);

            return hashText(text);
        }

        const file = this.indexPath(identity);

        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text, "utf8");

        return hashText(text);
    }

    /** Checks a parsed index, naming where it came from in any error. */
    parse(value: unknown, label: string): IndexFile {
        return this.options.parser.parse(value, label);
    }

    /** Whether the cached copy was checked within the window. */
    isFresh(identity: string, freshnessSeconds = DEFAULT_FRESHNESS_SECONDS): boolean {
        const meta = this.readMeta(identity);

        return meta !== undefined && !shouldCheckUpstream({ lastCheckedAt: meta.lastCheckedAt ?? meta.fetchedAt, freshnessSeconds, now: this.now() });
    }

    /**
     * A repository's index: the cached copy while fresh, otherwise a read upstream. When the read
     * fails and a copy is cached, the copy is returned as `stale`; when none is, the failure is thrown.
     */
    async get(target: IndexTarget, options: CoreGetOptions = {}): Promise<CacheLookup> {
        const meta = this.readMeta(target.identity);
        const cached = this.readCached(target.identity);

        if (options.offline) {
            if (cached === undefined) {
                throw new ConfigError(`The index of '${target.name}' has never been fetched on this machine, so it cannot be read without going upstream.`, {
                    details: [`Run the command without --installed, or run 'sous repo list --latest' once with a network.`],
                });
            }

            return { repo: target.name, index: cached, source: "cache", ...(meta ? { meta } : {}) };
        }

        if (!options.latest && cached !== undefined && this.isFresh(target.identity, options.freshnessSeconds)) {
            return { repo: target.name, index: cached, source: "cache", ...(meta ? { meta } : {}) };
        }

        const failed = this.failedChecks.get(target.identity);

        if (failed !== undefined && this.now().getTime() - failed.at < FAILED_CHECK_RETRY_MS) {
            return this.staleOrThrow(target, cached, meta, failed.error);
        }

        // Overlapping reads of one repository (every recipe of a build downloading at once) share
        // one upstream read, and so one set of token lookups and one failure. A dry run never shares
        // one with a real run, since only the real one writes what it read.
        const key = `${target.identity}\u0000${options.latest === true ? "latest" : ""}\u0000${this.inDryRun() ? "dry" : ""}`;
        let pending = this.inFlight.get(key);

        if (pending === undefined) {
            pending = this.checkUpstream(target, cached, meta, options).finally(() => this.inFlight.delete(key));
            this.inFlight.set(key, pending);
        }

        const lookup = await pending;

        return lookup.repo === target.name ? lookup : { ...lookup, repo: target.name };
    }

    /** Reads upstream, falling back to the cached copy as `stale` when the read fails. */
    private async checkUpstream(target: IndexTarget, cached: IndexFile | undefined, meta: IndexMeta | undefined, options: CoreGetOptions): Promise<CacheLookup> {
        try {
            const lookup = await this.refresh(target, options.signal, cached === undefined ? undefined : meta, options.hosts, options.latest === true);

            this.failedChecks.delete(target.identity);

            return lookup;
        } catch (error) {
            // A failed check is not a check: `lastCheckedAt` stays as it was, so the next command
            // looks upstream again. Only this process skips upstream for a while.
            this.failedChecks.set(target.identity, { at: this.now().getTime(), error });

            return this.staleOrThrow(target, cached, meta, error);
        }
    }

    /**
     * Whether a stale fallback for this repository still has to be reported in this process: `true`
     * the first time it is asked, `false` after, so each repository is reported once per command.
     */
    firstStaleNotice(identity: string): boolean {
        if (this.staleNoticed.has(identity)) {
            return false;
        }

        this.staleNoticed.add(identity);

        return true;
    }

    /** The cached copy as `stale`, with why upstream failed; the failure itself when nothing is cached. */
    private staleOrThrow(target: IndexTarget, cached: IndexFile | undefined, meta: IndexMeta | undefined, error: unknown): CacheLookup {
        if (cached === undefined) {
            throw error;
        }

        return {
            repo: target.name,
            index: cached,
            source: "stale",
            ...(meta ? { meta } : {}),
            problem: messageOf(error),
            ...(error instanceof IndexReadError ? { failure: error.failure } : {}),
        };
    }

    /**
     * Reads a repository's index upstream, writing nothing, as a current read: a server's cached copy
     * answers only when nothing else can. Throws when it cannot.
     */
    async fetchUpstream(target: IndexTarget, signal?: AbortSignal): Promise<IndexFile> {
        const outcome = await this.readUpstream(target, signal, undefined, undefined, true);

        if ("notModified" in outcome) {
            throw new ConfigError(`'${target.name}' answered "not modified" to a request that sent no cached copy.`);
        }

        return this.applyOverlay(target.identity, outcome.index);
    }

    /**
     * The index a working copy of a repository on this machine holds, read as a client reads the
     * repository: its `sous.repo.yaml` first, and then what it says. `undefined` when it holds none it
     * can read, or publishes through its tags (read upstream like any other repository then).
     */
    readCheckout(directory: string): IndexFile | undefined {
        const formats = { ...this.options.formats, indexFile: this.options.parser };
        const options = { label: directory, fallbackName: path.basename(directory), now: this.now, ...(this.options.generator === undefined ? {} : { generator: this.options.generator() }) };
        const text = (relative: string) => fs.readFileSync(path.join(directory, ...relative.split("/")), "utf8");

        try {
            const location = this.options.formats.repoLocation.find(directory);

            if (location === undefined) {
                return asIndex(fromIndexFile({ found: true, text: text(INDEX_FILE_NAME) }, INDEX_FILE_NAME, formats, options));
            }

            const manifestPath = path.relative(directory, location.path).split(path.sep).join("/");
            const said = followManifest(manifestPath, text(manifestPath), formats, options);

            if (said.kind === "index") {
                return said.index;
            }

            if (said.kind === "file") {
                return asIndex(fs.existsSync(path.join(directory, ...said.path.split("/"))) ? fromIndexFile({ found: true, text: text(said.path) }, said.path, formats, options) : missingIndexFile(said, options));
            }
        } catch {
            // A checkout it cannot read is read upstream instead.
        }

        return undefined;
    }

    /** Forgets a repository's cached index and sidecar; during a dry run, only for the rest of the run. */
    forget(identity: string): void {
        const dryRun = this.options.dryRuns?.current();

        if (dryRun !== undefined) {
            dryRun.indexes.delete(identity);
            dryRun.metas.delete(identity);
            dryRun.forgotten.add(identity);

            return;
        }

        fs.rmSync(this.indexPath(identity), { force: true });
        fs.rmSync(this.sidecarPath(identity), { force: true });
    }

    /** Reads upstream and writes the result; an index built incompletely from tags is handed out, never written. */
    private async refresh(target: IndexTarget, signal: AbortSignal | undefined, cachedMeta: IndexMeta | undefined, hosts: readonly RepositoryHostEntity[] | undefined, current = false): Promise<CacheLookup> {
        const outcome = await this.readUpstream(target, signal, cachedMeta, hosts, current);
        const timestamp = this.now().toISOString();
        const previous = this.readMeta(target.identity);

        if ("notModified" in outcome) {
            const index = this.readCached(target.identity) as IndexFile;
            const meta: IndexMeta = {
                fetchedAt: previous?.fetchedAt ?? timestamp,
                hash: previous?.hash ?? hashText(this.readText(target.identity) ?? this.options.parser.stringify(index)),
                url: target.url,
                identity: target.identity,
                lastCheckedAt: timestamp,
                strategy: outcome.strategy,
                readFrom: outcome.readFrom,
                ...(outcome.etag ?? previous?.etag ? { etag: outcome.etag ?? previous?.etag } : {}),
            };

            this.writeMeta(target.identity, meta);

            return { repo: target.name, index, source: "cache", meta };
        }

        if (outcome.partial === true) {
            return { repo: target.name, index: this.applyOverlay(target.identity, outcome.index), source: "network" };
        }

        const hash = this.writeIndex(target.identity, outcome.index, outcome.text);
        const meta: IndexMeta = {
            url: target.url,
            identity: target.identity,
            fetchedAt: timestamp,
            lastCheckedAt: timestamp,
            hash,
            strategy: outcome.strategy,
            readFrom: outcome.readFrom,
            ...(outcome.etag === undefined ? {} : { etag: outcome.etag }),
        };

        this.writeMeta(target.identity, meta);

        return { repo: target.name, index: this.applyOverlay(target.identity, outcome.index), source: "network", meta };
    }

    /**
     * Reads what the repository publishes, through the host's strategies: its `sous.repo.yaml`
     * first, and then what it says (`readPublishedData`). A strategy that reached the repository
     * and found a file missing reads the rest of its files; one that read a file reads the rest too.
     */
    private async readUpstream(target: IndexTarget, signal: AbortSignal | undefined, cachedMeta: IndexMeta | undefined, hosts: readonly RepositoryHostEntity[] | undefined, current = false): Promise<Upstream> {
        const host = hostFor(hosts ?? this.options.hosts(), target.url, target.provider);

        if (host === undefined) {
            throw new ConfigError(`No repository host reads '${target.url}', so the index of '${target.name}' cannot be fetched.`, {
                details: ["A host plugin (GitHub, GitLab, local) adds a 'repository-host' entity for the URLs it reads."],
            });
        }

        const base = this.options.hostContext();
        const context = signal === undefined ? base : { ...base, signal };
        const repository = host.canonicalize(target.url);
        let strategy = "";
        let only: string | undefined;
        const read: RepoFileReader = async (file, etag) => {
            try {
                const outcome = await readThroughChain(
                    {
                        identity: target.identity,
                        label: target.name,
                        repository,
                        host,
                        path: file,
                        ...(etag === undefined ? {} : { etag }),
                        ...(current ? { current: true } : {}),
                        ...(only === undefined ? {} : { only }),
                    },
                    this.memory,
                    context,
                    { now: this.now, memorySeconds: this.memorySeconds(), warned: this.warnedTokens },
                );

                this.readTokens.set(target.identity, { ...(outcome.token === undefined ? {} : { token: outcome.token }), refused: outcome.refusedTokens ?? [] });
                strategy = outcome.strategy;
                only = outcome.strategy;

                return "notModified" in outcome
                    ? { found: true, notModified: true, ...(outcome.etag === undefined ? {} : { etag: outcome.etag }) }
                    : { found: true, text: outcome.text, ...(outcome.etag === undefined ? {} : { etag: outcome.etag }) };
            } catch (error) {
                if (error instanceof IndexReadError && error.missing) {
                    only ??= error.missingIn[0];

                    return { found: false };
                }

                throw error;
            }
        };
        // A copy cached before sidecars said where it came from was read from the root index.
        const cachedFrom = cachedMeta === undefined ? undefined : (cachedMeta.readFrom ?? INDEX_FILE_NAME);
        const published = await readPublishedData(read, { ...this.options.formats, indexFile: this.options.parser }, {
            label: target.url,
            fallbackName: repository.name,
            etagOf: (file) => (cachedFrom === file ? cachedMeta?.etag : undefined),
            ...(this.options.generator === undefined ? {} : { generator: this.options.generator() }),
            now: this.now,
        });

        if (published.kind === "not-modified") {
            return { notModified: true, strategy, readFrom: published.readFrom, ...(published.etag === undefined ? {} : { etag: published.etag }) };
        }

        if (published.kind === "index") {
            return { index: published.index, text: published.text, strategy, readFrom: published.readFrom, ...(published.etag === undefined ? {} : { etag: published.etag }) };
        }

        const built = await this.buildFromTags(target, host, repository, context, hosts);

        return { index: built.index, text: built.text, strategy, readFrom: READ_FROM_TAGS, ...(built.complete ? {} : { partial: true }) };
    }

    /** Builds a repository's index from its tags, settling dependencies through this cache. */
    private async buildFromTags(
        target: IndexTarget,
        host: RepositoryHostEntity,
        repository: CanonicalRepository,
        context: RepositoryHostContext,
        hosts: readonly RepositoryHostEntity[] | undefined,
    ): Promise<{ index: IndexFile; text: string; complete: boolean }> {
        if (this.options.tags === undefined) {
            throw new ConfigError(`'${target.name}' publishes through its tags alone, and this command cannot read tags.`);
        }

        const first = this.downloadFirst(target.identity);
        const token = await this.downloadToken(target.identity, host, repository, context);

        this.buildingFromTags.add(target.identity);

        try {
            const built = await this.options.tags.build({
                identity: target.identity,
                fallbackName: repository.name,
                host,
                repository,
                context,
                ...(token === undefined ? {} : { token }),
                ...(first === undefined ? {} : { first }),
                readIndex: async (location) => {
                    if (this.buildingFromTags.has(location.identity)) {
                        throw new ConfigError(`settling it would read ${location.identity}, whose index is being built from its tags right now.`);
                    }

                    const lookup = await this.get({ name: location.identity, url: location.url, identity: location.identity, provider: location.provider }, { ...(hosts === undefined ? {} : { hosts }) });

                    return lookup.index;
                },
            });

            this.noteDownload(target.identity, built.url, first);

            return built;
        } finally {
            this.buildingFromTags.delete(target.identity);
        }
    }

    /** Folds the overlay in; an overlay that throws is ignored. */
    private applyOverlay(identity: string, index: IndexFile): IndexFile {
        if (this.overlay === undefined) {
            return index;
        }

        try {
            return this.overlay(identity, index);
        } catch {
            return index;
        }
    }

    private fileFor(identity: string, suffix: string): string {
        const segments = identitySegments(identity);
        const last = segments.pop() ?? "repository";

        return path.join(this.options.directory, ...segments, `${last}${suffix}`);
    }
}

/** The index a read gave, or `undefined` for any other answer. */
function asIndex(read: PublishedRead): IndexFile | undefined {
    return read.kind === "index" ? read.index : undefined;
}

/** The hash of a text, in the content-hash form. */
export function hashText(text: string): ContentHash {
    return `sha256-${createHash("sha256").update(text).digest("hex")}`;
}

/** What the service reads on every call: the config it was made for, which may be a "what if" config. */
export interface IndexCacheServiceSource {
    /** The trusted, enabled repositories by short name. */
    trusted(): Record<string, RepoEntry>;
    /** A repository's identity from its URL. */
    identity(url: string): string;
    /** `store.freshnessSeconds`. */
    freshnessSeconds(): number;
    /** The checkout a repository is linked to, if any. */
    linkedPath?(repo: string): string | undefined;
}

/** `recipes.index-cache`: the cache keyed by the project's short names. */
export class IndexCacheService implements RecipesIndexCache {
    constructor(
        readonly core: IndexCacheCore,
        private readonly source: IndexCacheServiceSource,
    ) {}

    async get(repo: string, options: GetIndexOptions = {}): Promise<CacheLookup> {
        const linked = this.fromLink(repo);

        if (linked !== undefined) {
            return linked;
        }

        return this.core.get(this.target(repo), { ...options, freshnessSeconds: this.source.freshnessSeconds() });
    }

    fetchUpstream(target: IndexUpstreamTarget, options: { signal?: AbortSignal } = {}): Promise<IndexFile> {
        return this.core.fetchUpstream(target, options.signal);
    }

    inDryRun(): boolean {
        return this.core.inDryRun();
    }

    dryRunDirectory(): string | undefined {
        return this.core.dryRunDirectory();
    }

    ensureInStore(target: EnsureInStoreTarget, options: EnsureInStoreOptions): Promise<EnsuredRecipe> {
        return ensureInStore(target, {
            store: options.store,
            cache: this.core,
            hosts: options.hosts,
            context: options.context,
            ...(options.freshnessSeconds === undefined ? {} : { freshnessSeconds: options.freshnessSeconds }),
        });
    }

    async getAll(options: GetIndexOptions = {}): Promise<{ indexes: CachedIndex[]; failed: IndexReadFailure[] }> {
        const indexes: CachedIndex[] = [];
        const failed: IndexReadFailure[] = [];

        for (const name of Object.keys(this.source.trusted()).sort()) {
            try {
                indexes.push(await this.get(name, options));
            } catch (error) {
                failed.push(error instanceof IndexReadError ? { ...error.failure, repo: name } : { repo: name, attempts: [{ strategy: "read", reason: messageOf(error) }], fixes: [] });
            }
        }

        return { indexes, failed };
    }

    cached(repo: string): CachedIndex | undefined {
        const linked = this.fromLink(repo);

        if (linked !== undefined) {
            return linked;
        }

        const target = this.target(repo);
        const index = this.core.readCached(target.identity);
        const meta = this.core.readMeta(target.identity);

        return index === undefined ? undefined : { repo, index, source: "cache", ...(meta ? { meta } : {}) };
    }

    isFresh(repo: string): boolean {
        return this.core.isFresh(this.target(repo).identity, this.source.freshnessSeconds());
    }

    meta(repo: string): IndexMeta | undefined {
        return this.core.readMeta(this.target(repo).identity);
    }

    firstStaleNotice(repo: string): boolean {
        return this.core.firstStaleNotice(this.target(repo).identity);
    }

    async forget(repo: string): Promise<void> {
        const entry = this.source.trusted()[repo];

        if (entry !== undefined) {
            this.core.forget(this.source.identity(entry.url));
        }
    }

    /** The index a linked checkout holds, when it holds one. */
    private fromLink(repo: string): CacheLookup | undefined {
        const checkout = this.source.linkedPath?.(repo);

        if (checkout === undefined) {
            return undefined;
        }

        const index = this.core.readCheckout(checkout);

        return index === undefined ? undefined : { repo, index, source: "link" };
    }

    private target(repo: string): IndexTarget {
        const entry = this.source.trusted()[repo];

        if (entry === undefined) {
            throw new NotFoundError("repository", repo, `This project does not trust a repository named '${repo}'.`, {
                details: ["Add it with 'sous repo add <url>'."],
            });
        }

        return {
            name: repo,
            url: entry.url,
            identity: this.source.identity(entry.url),
            ...(entry.provider === undefined ? {} : { provider: entry.provider }),
        };
    }
}

/** A copy of an object with its keys sorted. */
function sorted<T extends object>(value: T): T {
    const out: Record<string, unknown> = {};

    for (const key of Object.keys(value).sort()) {
        out[key] = (value as Record<string, unknown>)[key];
    }

    return out as T;
}
