/**
 * Building the index of a repository that publishes through its tags alone (`index: tags` in
 * `sous.repo.yaml`), from its tags and the manifests at those tags: the same index `sous repo
 * release` would write for the same repository, built with the same code (`readRepoSnapshot` and
 * `describeVersion`, `recipes.published`).
 *
 * What it costs, and what it keeps:
 *
 * - one `git ls-remote` lists every tag and `HEAD`;
 * - a bare repository under `$SOUS_HOME/cache/_tags/` holds the commits and trees of the tags seen
 *   so far, and only the manifests' contents: one fetch brings the commits and trees of new tags (no
 *   file contents), then one fetch the repository manifests at them, then one the recipe manifests;
 * - beside it, one JSON file keeps each tag's entry, keyed by the tag and checked against the object
 *   the tag points at, forever: a published tag never changes, so each version's manifest is read
 *   once. The dependencies settled by reading other repositories are kept there too.
 *
 * What each version installs (`contents`, ADR 0052) is worked out from the listing of its tag's
 * tree, which the commits and trees already fetched hold, so it costs no file contents; a tag kept
 * by a sous that predates contents gets them the next time the index is built.
 *
 * A version's content hash is the `Sous-Hash: sha256-...` line of its annotated tag's message. A
 * tag made by hand carries none: its recipe folder is fetched and hashed once, and the hash kept.
 * A version whose manifest has `copies` records them (`IndexVersion.copies`) the same way: the
 * hash from the tag's `Sous-Copies-Hash` line, or, without one, from the files its copies match,
 * checked out at the tag once (the folders their patterns start in) and listed by `recipes.copies`.
 * A version whose folder or copies cannot be hashed is left out of the index. A tag kept by a sous
 * that predates copies has no record of them, so it gets them the next time the index is built.
 *
 * Describing a version's dependencies needs `sous-plugin-refs`, whose services exist only once the
 * config is built. A build made while the config is being built (the `recipes.fetch` contributor)
 * leaves the dependencies out and says so (`complete: false`); the caller hands that index to the one
 * read that asked, and keeps nothing of it but the tag entries, which a later build completes. That
 * index still records each version's copies, from `Sous-Copies-Hash` or hashed by hand at the tag,
 * so a recipe restored then gets its copied files.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import semver from "semver";
import { ConfigError } from "@sous-io/sous-plugin-api";
import { copyGitPaths, readsEveryCopy, stableJsonStringify } from "@sous-io/sous-plugin-formats";
import type { ContentHash, IndexCopies, IndexFile, IndexRecipe, IndexRetiredRecipe, IndexVersion, RecipeTag } from "@sous-io/sous-plugin-formats/types";
import type { CanonicalRepository } from "@sous-io/sous-plugin-refs/types";
import type {
    IndexReader,
    PublishedRecipe,
    RemoteTag,
    RepositoryHostContext,
    RepositoryHostEntity,
    RepositoryToken,
    RepoSnapshot,
    SettledDependency,
    SnapshotRecipe,
    TreeReader,
    VersionDescription,
} from "../../types.js";
import { copySourcesOf, describeCopies } from "../published/copies-of.js";
import { PublishedData } from "../published/published-data.js";
import { settleDependencyLocations } from "../published/settle.js";
import { readRepoSnapshot } from "../published/snapshot.js";
import type { PublishedTools } from "../published/tools.js";
import { listedTreeReader, listTree, normalizeTreePath, readObjects, type TreeListing } from "../published/tree-reader.js";
import { identitySegments, messageOf } from "../support.js";


/** How many `git ls-tree` processes run at once. */
const LISTING_CONCURRENCY = 8;

/**
 * What the index records about a version beyond the hash, as kept for one tag.
 */
export interface CachedDescription extends VersionDescription {
    /**
     * The version's copies. `null` when its manifest has none (or could not be read at the tag), so
     * they are never described again; absent on a tag kept by a sous that predates copies (1.8.0),
     * which describes them on the next build. An older sous building its index from this cache
     * drops the key (an unknown key of an index version), whatever its value.
     */
    readonly copies?: IndexCopies | null;
}

/** What is kept about one tag. */
export interface CachedTag {
    /** The object the tag points at; a tag moved to another object is read again. */
    readonly object: string;
    readonly commit: string;
    readonly key: string;
    readonly version: string;
    /** Absent when the version is left out of the index (`leftOut` says why). */
    readonly hash?: ContentHash;
    readonly releasedAt?: string;
    /** The recipe folder the version was published from. */
    readonly path?: string;
    /** The description its manifest gave. */
    readonly summary?: string;
    /** What the index records beyond the hash; absent until the version could be described. */
    readonly described?: CachedDescription;
    readonly leftOut?: string;
}

/** The file kept beside each repository's objects. */
export interface TagCacheFile {
    readonly formatVersion: 1;
    /** The commits whose manifests are in the local repository. */
    readonly loaded: string[];
    readonly tags: Record<string, CachedTag>;
    /** Each dependency settled by reading other repositories, keyed as the manifest wrote it. */
    readonly settled: Record<string, SettledDependency>;
}

/** One repository to build an index for. */
export interface TagsBuildTarget {
    readonly identity: string;
    /** The repository's name when its manifest names none. */
    readonly fallbackName: string;
    readonly host: RepositoryHostEntity;
    readonly repository: CanonicalRepository;
    readonly context: RepositoryHostContext;
    /** The token found for the repository, handed to git for an HTTPS URL. */
    readonly token?: RepositoryToken;
    /** The clone URL that worked last time. */
    readonly first?: string;
    /** Reads another repository's index, to settle a dependency that reads more than one way. */
    readonly readIndex?: IndexReader;
}

/** What a build gave. */
export interface TagsBuildResult {
    readonly index: IndexFile;
    /**
     * What the index cache stores and hashes: the stable JSON (`stableJsonStringify`) of the index as
     * built, before the index format dropped anything this Sous does not know.
     */
    readonly text: string;
    /** False when the versions' dependencies were left out, because the refs services do not exist yet. */
    readonly complete: boolean;
    /** The clone URL that worked. */
    readonly url: string;
}

/** What the builder is made from. */
export interface TagsIndexBuilderOptions {
    /** `$SOUS_HOME/cache/_tags`. */
    readonly directory: string;
    readonly tools: () => PublishedTools;
    /** The running sous version, recorded as the index's generator. */
    readonly generator: () => string;
    readonly now?: () => Date;
    /** Whether the tags cache may be written; a dry run says no. Default: always. */
    readonly writable?: () => boolean;
}

/** A recipe tag the remote lists. */
interface ListedTag {
    readonly remote: RemoteTag;
    readonly parsed: RecipeTag;
}

/** What `git for-each-ref` says about a tag. */
interface TagFacts {
    /** The annotated tag's message; a lightweight tag has none. */
    readonly message?: string;
    readonly committedAt?: string;
}

/** Builds indexes from tags. */
export class TagsIndexBuilder {
    private readonly now: () => Date;

    constructor(private readonly options: TagsIndexBuilderOptions) {
        this.now = options.now ?? (() => new Date());
    }

    /** The bare repository a repository's objects are kept in. */
    gitDirOf(identity: string): string {
        return this.fileFor(identity, ".git");
    }

    /** The file a repository's tag entries are kept in. */
    cacheFileOf(identity: string): string {
        return this.fileFor(identity, ".json");
    }

    /**
     * Builds a repository's index from its tags.
     *
     * ```ts
     * const { index } = await builder.build({ identity: "github.com/sous-io/sous", host, repository, context, fallbackName: "sous" });
     * Object.keys(index.recipes); // -> ["core/sous-skills"]
     * ```
     *
     * @throws ConfigError when the host cannot read tags, the tags cannot be listed or fetched, or the
     *   manifest at `HEAD` cannot be read.
     */
    async build(target: TagsBuildTarget): Promise<TagsBuildResult> {
        const tools = this.options.tools();
        const source = target.host.tags;

        if (source === undefined) {
            throw new ConfigError(`${target.identity} publishes through its tags alone, and the '${target.host.id}' host cannot read tags.`);
        }

        const gitDir = this.gitDirOf(target.identity);
        // The entries describe what the local repository holds; without it, everything is read again.
        const cache = fs.existsSync(gitDir) ? this.readCache(target.identity) : emptyCache();
        const listing = await source.list(target.repository, target.context, this.gitOptions(target, target.first));
        let url = listing.url;
        const head = listing.head;

        if (head === undefined) {
            throw new ConfigError(`${target.identity} has no default branch, so sous cannot read its 'sous.repo.yaml'.`);
        }

        const listed = listing.tags.flatMap((remote): ListedTag[] => {
            const parsed = tools.tags.parse(remote.name);

            return parsed === undefined ? [] : [{ remote, parsed }];
        });
        const tags: Record<string, CachedTag> = {};

        for (const tag of listed) {
            const kept = cache.tags[tag.remote.name];

            if (kept !== undefined && kept.object === tag.remote.object) {
                tags[tag.remote.name] = kept;
            }
        }

        const fresh = listed.filter((tag) => tags[tag.remote.name] === undefined);
        const loaded = new Set(cache.loaded);
        const toFetch = [...fresh.map((tag) => tag.remote.name), ...(loaded.has(head) ? [] : ["HEAD"])];

        if (toFetch.length > 0) {
            url = (await source.fetch(target.repository, gitDir, { refs: toFetch }, target.context, this.gitOptions(target, url))).url;
        }

        const fetchObjects = async (objects: readonly string[]): Promise<void> => {
            if (objects.length > 0) {
                url = (await source.fetch(target.repository, gitDir, { objects }, target.context, this.gitOptions(target, url))).url;
            }
        };
        const describes = canDescribe(tools);
        // A tag described by a sous that predates contents (ADR 0052) gets them from its tree's listing,
        // and one described by a sous that predates copies gets those added.
        const undescribed = describes ? Object.entries(tags).filter(([, tag]) => tag.hash !== undefined && (needsDescribing(tag) || needsCopies(tag))) : [];
        // A build that cannot describe still reads, at kept tags an earlier such build left undescribed, the copies their messages carry.
        const awaitingDescription = describes ? [] : Object.entries(tags).filter(([, tag]) => tag.hash !== undefined && tag.described === undefined);
        const commits = [...new Set([head, ...fresh.map((tag) => tag.remote.commit), ...[...undescribed, ...awaitingDescription].map(([, tag]) => tag.commit)])];
        const read = await this.readSnapshots(tools, gitDir, commits, loaded, fetchObjects, target.identity);
        const headSnapshot = read.snapshots.get(head);

        if (headSnapshot === undefined) {
            throw new ConfigError(`Sous could not read the manifests of ${target.identity} at its default branch.\n  ${read.problems.get(head) ?? "the commit could not be read"}`);
        }

        for (const commit of read.loaded) {
            loaded.add(commit);
        }

        const settled = new Map(Object.entries(cache.settled));

        if (describes) {
            const result = await settleDependencyLocations(tools, headSnapshot, target.readIndex, settled);

            for (const [written, answer] of result.settled) {
                settled.set(written, answer);
            }
        }

        const published = new PublishedData(tools);
        let factsRead: Promise<Map<string, TagFacts>> | undefined;
        // Read once, and only when a tag needs its message.
        const factsOf = () => (factsRead ??= tagFacts(tools, gitDir));
        const byHand = new Map<string, HashByHand>();
        const copyProblems = new Map<string, string>();
        // A build that cannot describe versions still knows their copies, from the tag message or hashed
        // by hand, and a restore during the config build needs them; they go in this build's index
        // only, never the cache, which keeps the tag undescribed for a complete build.
        const undescribedCopies = new Map<string, IndexCopies>();
        const copiesOfUndescribed = async (name: string, commit: string, tagged: SnapshotRecipe): Promise<void> => {
            if ((tagged.manifest.copies ?? []).length === 0 || !readsEveryCopy(tagged.raw)) {
                return;
            }

            try {
                const sources = copySourcesOf(tagged);
                const message = (await factsOf()).get(name)?.message;
                const hash = message === undefined ? undefined : tools.tags.parseCopiesHash(message);

                if (hash !== undefined) {
                    undescribedCopies.set(name, { hash, sources });
                    return;
                }

                byHand.set(name, { ...(byHand.get(name) ?? { name, commit }), copies: tagged, undescribed: true });
            } catch {
                // A pattern that climbs out is reported by the complete build, which leaves the version out.
            }
        };
        /**
         * The copies part of a tag's description: `null` when its manifest has none; the hash its
         * message carries; or nothing yet, the tag queued to be hashed by hand. Nothing, and never
         * queued, when this Sous cannot read every copy (written for a newer Sous): the hash covers
         * files of copies it would not download. Left undescribed, the tag is read again by the
         * next build, so a newer Sous records its copies.
         */
        const copiesOfTag = async (name: string, commit: string, tagged: SnapshotRecipe | undefined): Promise<Pick<CachedDescription, "copies">> => {
            if (tagged === undefined || (tagged.manifest.copies ?? []).length === 0) {
                return { copies: null };
            }

            if (!readsEveryCopy(tagged.raw)) {
                return {};
            }

            try {
                const sources = copySourcesOf(tagged);
                const message = (await factsOf()).get(name)?.message;
                const hash = message === undefined ? undefined : tools.tags.parseCopiesHash(message);

                if (hash !== undefined) {
                    return { copies: { hash, sources } };
                }

                byHand.set(name, { ...(byHand.get(name) ?? { name, commit }), copies: tagged });
            } catch (error) {
                copyProblems.set(name, `its copies cannot be read at the tag: ${messageOf(error)}`);
            }

            return {};
        };
        const taggedAt = (commit: string, key: string) => {
            const snapshot = read.snapshots.get(commit);

            return { snapshot, tagged: snapshot?.recipes.find((recipe) => recipe.key === key) };
        };
        const describe = async (name: string, commit: string, key: string): Promise<CachedDescription | undefined> => {
            const { snapshot, tagged } = taggedAt(commit, key);

            // Release records a version whose recipe it could not read at the tag without dependencies.
            if (snapshot === undefined || tagged === undefined) {
                return { copies: null };
            }

            if (!describes) {
                await copiesOfUndescribed(name, commit, tagged);
                return undefined;
            }

            const reader = read.readers.get(commit);
            const contents = reader === undefined ? undefined : await published.contentsOf(reader, tagged);

            return { ...published.describeVersion(snapshot, tagged, { settled }), ...(contents === undefined ? {} : { contents }), ...(await copiesOfTag(name, commit, tagged)) };
        };
        const live = new Map(headSnapshot.recipes.map((recipe) => [recipe.key, recipe]));
        const facts = fresh.length > 0 ? await factsOf() : new Map<string, TagFacts>();

        for (const tag of fresh) {
            const key = tools.tags.keyOf(tag.parsed);
            const snapshot = read.snapshots.get(tag.remote.commit);
            const tagged = snapshot?.recipes.find((recipe) => recipe.key === key);
            // A recipe still published is hashed at the folder it lives in now, as release does.
            const recipePath = live.get(key)?.path ?? tagged?.path;
            const base = { object: tag.remote.object, commit: tag.remote.commit, key, version: tag.parsed.version };

            if (recipePath === undefined) {
                tags[tag.remote.name] = { ...base, leftOut: read.problems.get(tag.remote.commit) ?? `the repository manifest at that tag does not list '${key}'` };
                continue;
            }

            const fact = facts.get(tag.remote.name);
            const hash = fact?.message === undefined ? undefined : tools.tags.parseHash(fact.message);
            const described = await describe(tag.remote.name, tag.remote.commit, key);

            tags[tag.remote.name] = {
                ...base,
                ...(hash === undefined ? {} : { hash }),
                ...(fact?.committedAt === undefined ? {} : { releasedAt: fact.committedAt }),
                path: normalizeTreePath(recipePath),
                ...(tagged?.manifest.description === undefined ? {} : { summary: tagged.manifest.description }),
                ...(described === undefined ? {} : { described }),
            };

            if (hash === undefined) {
                byHand.set(tag.remote.name, { ...(byHand.get(tag.remote.name) ?? { name: tag.remote.name, commit: tag.remote.commit }), folder: normalizeTreePath(recipePath) });
            }
        }

        for (const [name, tag] of undescribed) {
            if (needsDescribing(tag)) {
                const described = await describe(name, tag.commit, tag.key);

                tags[name] = { ...tag, ...(described === undefined ? {} : { described }) };
            } else {
                tags[name] = { ...tag, described: { ...tag.described, ...(await copiesOfTag(name, tag.commit, taggedAt(tag.commit, tag.key).tagged)) } };
            }
        }

        for (const [name, tag] of awaitingDescription) {
            const { tagged } = taggedAt(tag.commit, tag.key);

            if (tagged !== undefined) {
                await copiesOfUndescribed(name, tag.commit, tagged);
            }
        }

        for (const [name, reason] of copyProblems) {
            tags[name] = leftOut(tags[name]!, reason);
        }

        await this.hashByHand(tools, gitDir, [...byHand.values()].filter((one) => !copyProblems.has(one.name)), tags, undescribedCopies, fetchObjects);

        this.writeCache(target.identity, { formatVersion: 1, loaded: [...loaded].sort(), tags: sortKeys(tags), settled: sortKeys(Object.fromEntries(settled)) });

        const assembled = this.assemble(tools, headSnapshot, tags, settled, target.fallbackName, describes, undescribedCopies);
        const index = tools.indexFile.parse(assembled, `the index built from the tags of ${target.identity}`);

        return { index, text: stableJsonStringify(assembled), complete: describes, url };
    }

    /** The index, from the manifest at `HEAD` and every tag's entry. */
    private assemble(
        tools: PublishedTools,
        head: RepoSnapshot,
        tags: Record<string, CachedTag>,
        settled: Map<string, SettledDependency>,
        fallbackName: string,
        describes: boolean,
        undescribedCopies: ReadonlyMap<string, IndexCopies>,
    ): IndexFile {
        const namespaces: IndexFile["namespaces"] = {};

        for (const [name, declaration] of Object.entries(head.manifest.namespaces ?? {})) {
            namespaces[name] = declaration.description === undefined ? {} : { description: declaration.description };
        }

        const byKey = new Map<string, Array<[string, CachedTag]>>();

        for (const entry of Object.entries(tags)) {
            byKey.set(entry[1].key, [...(byKey.get(entry[1].key) ?? []), entry]);
        }

        const versionsOf = (key: string): Record<string, IndexVersion> => {
            const versions: Record<string, IndexVersion> = {};
            const sorted = [...(byKey.get(key) ?? [])].sort(([, left], [, right]) => semver.compare(left.version, right.version));

            for (const [name, tag] of sorted) {
                if (tag.hash === undefined) {
                    continue;
                }

                versions[tag.version] = {
                    hash: tag.hash,
                    tag: name,
                    prerelease: semver.prerelease(tag.version) !== null,
                    ...(tag.releasedAt === undefined ? {} : { releasedAt: tag.releasedAt }),
                    ...(tag.described === undefined ? copiesField(undescribedCopies.get(name)) : indexFieldsOf(tag.described)),
                } as IndexVersion;
            }

            return versions;
        };

        const recipes: IndexFile["recipes"] = {};
        const live = new Set(head.recipes.map((recipe) => recipe.key));

        for (const recipe of head.recipes) {
            // Release publishes only recipes in a namespace the manifest declares.
            if (!Object.hasOwn(namespaces, recipe.manifest.namespace)) {
                continue;
            }

            const versions = versionsOf(recipe.key);

            if (Object.keys(versions).length > 0) {
                const entry: IndexRecipe = { path: recipe.path, versions };

                if (recipe.manifest.description !== undefined) {
                    entry.description = recipe.manifest.description;
                }

                recipes[recipe.key] = entry;
            }
        }

        const retired: Record<string, IndexRetiredRecipe> = {};
        const declared = head.manifest.retired ?? {};
        const manifestName = path.relative(head.rootDir, head.manifestPath).split(path.sep).join("/");

        for (const key of [...byKey.keys()].filter((one) => !live.has(one)).sort()) {
            const versions = versionsOf(key);
            const newest = [...(byKey.get(key) ?? [])].filter(([, tag]) => tag.hash !== undefined).sort(([, left], [, right]) => semver.compare(left.version, right.version)).at(-1)?.[1];

            if (newest?.path === undefined || Object.keys(versions).length === 0) {
                continue;
            }

            const settledReplacements = describes
                ? new PublishedData(tools).settleReplacements({ key, written: declared[key]?.replacements ?? [], live, where: `${manifestName} retired['${key}']`, settled }).replacements
                : [];

            retired[key] = {
                path: newest.path,
                ...(newest.summary === undefined ? {} : { description: newest.summary }),
                ...(settledReplacements.length === 0 ? {} : { replacements: settledReplacements }),
                versions,
            };
        }

        return {
            formatVersion: 1,
            name: head.manifest.name ?? fallbackName,
            generatedAt: this.now().toISOString(),
            generator: this.options.generator(),
            namespaces,
            recipes,
            ...(Object.keys(retired).length === 0 ? {} : { retired }),
        };
    }

    /**
     * Reads the repository at each commit, through manifests only. The listings come first (no file
     * contents needed); then the repository manifests are fetched in one request and read; then the
     * recipe manifests they list, in one more. A commit read before has its manifests here already.
     */
    private async readSnapshots(
        tools: PublishedTools,
        gitDir: string,
        commits: readonly string[],
        loaded: ReadonlySet<string>,
        fetchObjects: (objects: readonly string[]) => Promise<void>,
        identity: string,
    ): Promise<{ snapshots: Map<string, RepoSnapshot>; readers: Map<string, TreeReader>; problems: Map<string, string>; loaded: string[] }> {
        const listings = new Map<string, TreeListing>();
        const problems = new Map<string, string>();

        for (let start = 0; start < commits.length; start += LISTING_CONCURRENCY) {
            await Promise.all(
                commits.slice(start, start + LISTING_CONCURRENCY).map(async (commit) => {
                    try {
                        listings.set(commit, await listTree(tools.git, gitDir, commit));
                    } catch (error) {
                        problems.set(commit, messageOf(error));
                    }
                }),
            );
        }

        const texts = new Map<string, string>();
        /** Brings the objects in (only for commits not read before), then reads their texts. */
        const load = async (wanted: Array<{ commit: string; object: string }>): Promise<void> => {
            const missing = wanted.filter((one) => !texts.has(one.object));

            await fetchObjects([...new Set(missing.filter((one) => !loaded.has(one.commit)).map((one) => one.object))]);

            for (const [object, text] of await readObjects(tools.git, gitDir, [...new Set(missing.map((one) => one.object))])) {
                texts.set(object, text);
            }
        };
        const absolute = (relative: string) => path.join(gitDir, ...relative.split("/").filter(Boolean));
        const relative = (file: string) => normalizeTreePath(path.relative(gitDir, file));
        const isFileIn = (listing: TreeListing) => (file: string) => listing.files.has(relative(file));

        // The repository manifest of each commit.
        const manifests = new Map<string, string>();

        for (const [commit, listing] of listings) {
            try {
                const location = tools.repoLocation.find(gitDir, isFileIn(listing));

                if (location !== undefined) {
                    manifests.set(commit, relative(location.path));
                }
            } catch (error) {
                problems.set(commit, messageOf(error));
            }
        }

        await load([...manifests].map(([commit, file]) => ({ commit, object: listings.get(commit)!.files.get(file)! })));

        // The recipe manifest of each folder each repository manifest lists.
        const recipeManifests: Array<{ commit: string; object: string }> = [];

        for (const [commit, file] of manifests) {
            const listing = listings.get(commit)!;

            try {
                const text = texts.get(listing.files.get(file)!) ?? "";
                const manifest = tools.repoManifest.parse(tools.manifests.parseText(text, file), file);

                for (const entry of manifest.recipes) {
                    const found = tools.manifests.find(absolute(normalizeTreePath(entry)), "recipe", isFileIn(listing));

                    if (found !== undefined) {
                        recipeManifests.push({ commit, object: listing.files.get(relative(found))! });
                    }
                }
            } catch {
                // Reading the snapshot below reports what is wrong with it.
            }
        }

        await load(recipeManifests);

        const snapshots = new Map<string, RepoSnapshot>();
        const readers = new Map<string, TreeReader>();

        for (const [commit, listing] of listings) {
            const reader = listedTreeReader({
                root: gitDir,
                label: `${identity} at ${commit.slice(0, 12)}`,
                ref: commit.slice(0, 12),
                listing,
                readObjects: async (objects) => {
                    const known = new Map(objects.filter((object) => texts.has(object)).map((object) => [object, texts.get(object)!]));
                    const rest = objects.filter((object) => !texts.has(object));

                    return rest.length === 0 ? known : new Map([...known, ...(await readObjects(tools.git, gitDir, rest))]);
                },
            });

            try {
                readers.set(commit, reader);
                snapshots.set(commit, await readRepoSnapshot(tools, reader));
            } catch (error) {
                problems.set(commit, messageOf(error));
            }
        }

        return { snapshots, readers, problems, loaded: [...listings.keys()] };
    }

    /**
     * Hashes what each tag's message carries no hash for: its recipe folder (no `Sous-Hash`), its
     * copies (no `Sous-Copies-Hash`), or both. The files are fetched in one request, each tag's
     * checked out once into a temporary directory (the recipe folder, and the folders its copies'
     * patterns start in), and hashed as release hashes them; the copies are listed by
     * `recipes.copies`, which refuses a symbolic link. A tag that cannot be hashed is left out. The
     * copies of a tag this build does not describe go in `undescribedCopies`, not in its entry.
     */
    private async hashByHand(
        tools: PublishedTools,
        gitDir: string,
        work: readonly HashByHand[],
        tags: Record<string, CachedTag>,
        undescribedCopies: Map<string, IndexCopies>,
        fetchObjects: (objects: readonly string[]) => Promise<void>,
    ): Promise<void> {
        if (work.length === 0) {
            return;
        }

        const objects: string[] = [];
        const pathsOf = new Map<string, string[]>();

        for (const one of work) {
            const listing = await listTree(tools.git, gitDir, one.commit);
            const paths = [...(one.folder === undefined ? [] : [one.folder]), ...(one.copies === undefined ? [] : copyCheckoutPaths(one.copies, listing))];
            const inPaths = (file: string) => paths.some((wanted) => wanted === "" || file === wanted || file.startsWith(`${wanted}/`));

            pathsOf.set(one.name, paths);

            for (const [file, object] of listing.files) {
                if (inPaths(file)) {
                    objects.push(object);
                }
            }
        }

        await fetchObjects([...new Set(objects)]);

        for (const one of work) {
            const scratch = await fs.promises.mkdtemp(path.join(os.tmpdir(), "sous-tag-hash-"));
            let reading = one.folder === undefined ? "copies" : "folder";

            try {
                const tree = path.join(scratch, "tree");
                const paths = pathsOf.get(one.name)!;

                await fs.promises.mkdir(tree);

                if (paths.length > 0) {
                    const pathspecs = paths.map((wanted) => (wanted === "" ? "." : wanted));

                    // A copy folder named `:x` is a path, never pathspec magic, as `git ls-files` reads it.
                    await tools.git.run(["--literal-pathspecs", "--work-tree", tree, "checkout", one.commit, "--", ...pathspecs], { cwd: gitDir, env: { GIT_INDEX_FILE: path.join(scratch, "index") } });
                }

                if (one.folder !== undefined) {
                    tags[one.name] = { ...tags[one.name]!, hash: await tools.hash.hashDirectory(path.join(tree, ...one.folder.split("/"))) };
                }

                if (one.copies !== undefined) {
                    reading = "copies";

                    const copies = await describeCopies(tools, { root: tree, tracked: false }, one.copies);

                    if (one.undescribed !== true) {
                        const kept = tags[one.name]!;

                        tags[one.name] = { ...kept, described: { ...kept.described, copies: copies ?? null } };
                    } else if (copies !== undefined) {
                        undescribedCopies.set(one.name, copies);
                    }
                }
            } catch (error) {
                tags[one.name] = leftOut(
                    tags[one.name]!,
                    reading === "folder" ? `its folder '${one.folder}' could not be read at the tag: ${messageOf(error)}` : `its copied files could not be read at the tag: ${messageOf(error)}`,
                );
            } finally {
                await fs.promises.rm(scratch, { recursive: true, force: true });
            }
        }
    }

    /** The token and URL a git command is handed. */
    private gitOptions(target: TagsBuildTarget, first: string | undefined): { token?: RepositoryToken; first?: string } {
        return { ...(target.token === undefined ? {} : { token: target.token }), ...(first === undefined ? {} : { first }) };
    }

    /** The kept entries, or none; a damaged file costs one more read of every tag. */
    readCache(identity: string): TagCacheFile {
        try {
            const parsed = JSON.parse(fs.readFileSync(this.cacheFileOf(identity), "utf8")) as Partial<TagCacheFile>;

            if (parsed.formatVersion === 1 && parsed.tags !== undefined && typeof parsed.tags === "object") {
                return { formatVersion: 1, loaded: Array.isArray(parsed.loaded) ? parsed.loaded : [], tags: parsed.tags, settled: parsed.settled ?? {} };
            }
        } catch {
            // Read again from the repository.
        }

        return emptyCache();
    }

    private writeCache(identity: string, cache: TagCacheFile): void {
        if (this.options.writable?.() === false) {
            return;
        }

        const file = this.cacheFileOf(identity);

        try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, `${JSON.stringify(cache, null, 4)}\n`, "utf8");
        } catch {
            // The cache only saves time; losing it costs reading the manifests again.
        }
    }

    private fileFor(identity: string, suffix: string): string {
        const segments = identitySegments(identity);
        const last = segments.pop() ?? "repository";

        return path.join(this.options.directory, ...segments, `${last}${suffix}`);
    }
}

/** One tag whose message lacks a hash: its recipe folder's, its copies', or both. */
interface HashByHand {
    readonly name: string;
    readonly commit: string;
    /** The recipe folder to hash, when the message carries no `Sous-Hash`. */
    readonly folder?: string;
    /** The recipe at the tag, when its copies need hashing (no `Sous-Copies-Hash`). */
    readonly copies?: PublishedRecipe;
    /** True when this build does not describe the tag, so its copies are not kept in its entry. */
    readonly undescribed?: boolean;
}

/** Whether a kept tag was described by a sous that predates its description, or contents (ADR 0052). */
function needsDescribing(tag: CachedTag): boolean {
    return tag.described === undefined || (tag.described.variables !== undefined && tag.described.contents === undefined);
}

/** Whether a kept tag was described by a sous that predates copies, which recorded nothing about them. */
function needsCopies(tag: CachedTag): boolean {
    return tag.described !== undefined && !Object.hasOwn(tag.described, "copies");
}

/** A tag left out of the index, for a reason: its hash dropped. */
function leftOut(tag: CachedTag, reason: string): CachedTag {
    const { hash: _hash, ...rest } = tag;

    return { ...rest, leftOut: reason };
}

/** The `copies` field of an index version, when there are copies. */
function copiesField(copies: IndexCopies | undefined): Partial<IndexVersion> {
    return copies === undefined ? {} : { copies };
}

/** What a tag's description adds to its index entry: everything but the marker of no copies. */
function indexFieldsOf(described: CachedDescription | undefined): Partial<IndexVersion> {
    if (described === undefined) {
        return {};
    }

    const { copies, ...rest } = described;

    return copies === null || copies === undefined ? rest : { ...rest, copies };
}

/**
 * The paths a tag's copies are checked out from: the copies' pathspecs (`copyGitPaths`) the tag's
 * listing holds (a path the tag lacks would fail the checkout, and holds nothing to copy anyway),
 * or `""`, the whole tree, when the pathspecs are everything.
 */
function copyCheckoutPaths(recipe: PublishedRecipe, listing: TreeListing): string[] {
    const specs = copyGitPaths(copySourcesOf(recipe)).pathspecs;

    if (specs.length === 0) {
        return [""];
    }

    const files = [...listing.files.keys()];

    return specs.filter((spec) => files.some((file) => file === spec || file.startsWith(`${spec}/`)));
}

/** A cache with nothing in it. */
function emptyCache(): TagCacheFile {
    return { formatVersion: 1, loaded: [], tags: {}, settled: {} };
}

/** Whether the refs services describing a version needs exist yet (only once the config is built). */
function canDescribe(tools: PublishedTools): boolean {
    try {
        return tools.refs !== undefined && tools.format !== undefined;
    } catch {
        return false;
    }
}

/** Field and record separators for `git for-each-ref`: a NUL between fields, an RS after each tag. */
const FOR_EACH_REF_FORMAT = ["%(refname:strip=2)", "%(*objectname)", "%(*committerdate:iso-strict)", "%(committerdate:iso-strict)", "%(contents)"].join("%00") + "%1e";

/** Each local tag's message (annotated tags only) and the date of the commit it names, with one `git for-each-ref`. */
async function tagFacts(tools: PublishedTools, gitDir: string): Promise<Map<string, TagFacts>> {
    const result = await tools.git.run(["for-each-ref", `--format=${FOR_EACH_REF_FORMAT}`, "refs/tags"], { cwd: gitDir });
    const facts = new Map<string, TagFacts>();

    for (const record of result.stdout.split("\x1e")) {
        const [name, peeled, peeledDate, ownDate, contents] = record.replace(/^\n/, "").split("\0");

        if (name === undefined || name === "") {
            continue;
        }

        const annotated = peeled !== undefined && peeled !== "";
        const date = annotated ? peeledDate : ownDate;
        const parsed = date === undefined || date === "" ? undefined : new Date(date);

        facts.set(name, {
            ...(annotated && contents !== undefined ? { message: contents } : {}),
            ...(parsed === undefined || Number.isNaN(parsed.getTime()) ? {} : { committedAt: parsed.toISOString() }),
        });
    }

    return facts;
}

/** A copy of a record with its keys sorted. */
function sortKeys<T>(value: Record<string, T>): Record<string, T> {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]!]));
}
