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
 *
 * Describing a version's dependencies needs `sous-plugin-refs`, whose services exist only once the
 * config is built. A build made while the config is being built (the `recipes.fetch` contributor)
 * leaves the dependencies out and says so (`complete: false`); the caller hands that index to the one
 * read that asked, and keeps nothing of it but the tag entries, which a later build completes.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import semver from "semver";
import { ConfigError } from "@sous-io/sous-plugin-api";
import { stableJsonStringify } from "@sous-io/sous-plugin-formats";
import type { ContentHash, IndexFile, IndexRecipe, IndexRetiredRecipe, IndexVersion, RecipeTag } from "@sous-io/sous-plugin-formats/types";
import type { CanonicalRepository } from "@sous-io/sous-plugin-refs/types";
import type { IndexReader, RemoteTag, RepositoryHostContext, RepositoryHostEntity, RepositoryToken, RepoSnapshot, SettledDependency, TreeReader, VersionDescription } from "../../types.js";
import { PublishedData } from "../published/published-data.js";
import { settleDependencyLocations } from "../published/settle.js";
import { readRepoSnapshot } from "../published/snapshot.js";
import type { PublishedTools } from "../published/tools.js";
import { listedTreeReader, listTree, normalizeTreePath, readObjects, type TreeListing } from "../published/tree-reader.js";
import { identitySegments, messageOf } from "../support.js";


/** How many `git ls-tree` processes run at once. */
const LISTING_CONCURRENCY = 8;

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
    readonly described?: VersionDescription;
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
        // A tag described by a sous that predates contents (ADR 0052) gets them from its tree's listing.
        const undescribed = describes
            ? Object.entries(tags).filter(([, tag]) => tag.hash !== undefined && (tag.described === undefined || (tag.described.variables !== undefined && tag.described.contents === undefined)))
            : [];
        const commits = [...new Set([head, ...fresh.map((tag) => tag.remote.commit), ...undescribed.map(([, tag]) => tag.commit)])];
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
        const describe = async (commit: string, key: string): Promise<VersionDescription | undefined> => {
            const snapshot = read.snapshots.get(commit);
            const tagged = snapshot?.recipes.find((recipe) => recipe.key === key);

            // Release records a version whose recipe it could not read at the tag without dependencies.
            if (snapshot === undefined || tagged === undefined) {
                return {};
            }

            if (!describes) {
                return undefined;
            }

            const reader = read.readers.get(commit);
            const contents = reader === undefined ? undefined : await published.contentsOf(reader, tagged);

            return { ...published.describeVersion(snapshot, tagged, { settled }), ...(contents === undefined ? {} : { contents }) };
        };
        const live = new Map(headSnapshot.recipes.map((recipe) => [recipe.key, recipe]));
        const facts = fresh.length > 0 ? await tagFacts(tools, gitDir) : new Map<string, TagFacts>();
        const unhashed: Array<{ name: string; commit: string; path: string }> = [];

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
            const described = await describe(tag.remote.commit, key);

            tags[tag.remote.name] = {
                ...base,
                ...(hash === undefined ? {} : { hash }),
                ...(fact?.committedAt === undefined ? {} : { releasedAt: fact.committedAt }),
                path: normalizeTreePath(recipePath),
                ...(tagged?.manifest.description === undefined ? {} : { summary: tagged.manifest.description }),
                ...(described === undefined ? {} : { described }),
            };

            if (hash === undefined) {
                unhashed.push({ name: tag.remote.name, commit: tag.remote.commit, path: normalizeTreePath(recipePath) });
            }
        }

        for (const [name, tag] of undescribed) {
            const described = await describe(tag.commit, tag.key);

            tags[name] = { ...tag, ...(described === undefined ? {} : { described }) };
        }

        await this.hashByHand(tools, gitDir, unhashed, tags, fetchObjects);

        this.writeCache(target.identity, { formatVersion: 1, loaded: [...loaded].sort(), tags: sortKeys(tags), settled: sortKeys(Object.fromEntries(settled)) });

        const assembled = this.assemble(tools, headSnapshot, tags, settled, target.fallbackName, describes);
        const index = tools.indexFile.parse(assembled, `the index built from the tags of ${target.identity}`);

        return { index, text: stableJsonStringify(assembled), complete: describes, url };
    }

    /** The index, from the manifest at `HEAD` and every tag's entry. */
    private assemble(tools: PublishedTools, head: RepoSnapshot, tags: Record<string, CachedTag>, settled: Map<string, SettledDependency>, fallbackName: string, describes: boolean): IndexFile {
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
                    ...(tag.described ?? {}),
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
     * Hashes the recipe folder of each tag whose message carries no `Sous-Hash`: its files are fetched
     * in one request, checked out into a temporary directory, and hashed as release hashes them.
     */
    private async hashByHand(
        tools: PublishedTools,
        gitDir: string,
        unhashed: ReadonlyArray<{ name: string; commit: string; path: string }>,
        tags: Record<string, CachedTag>,
        fetchObjects: (objects: readonly string[]) => Promise<void>,
    ): Promise<void> {
        if (unhashed.length === 0) {
            return;
        }

        const objects: string[] = [];

        for (const one of unhashed) {
            const listing = await listTree(tools.git, gitDir, one.commit);

            for (const [file, object] of listing.files) {
                if (file.startsWith(`${one.path}/`)) {
                    objects.push(object);
                }
            }
        }

        await fetchObjects([...new Set(objects)]);

        for (const one of unhashed) {
            const work = await fs.promises.mkdtemp(path.join(os.tmpdir(), "sous-tag-hash-"));

            try {
                const tree = path.join(work, "tree");

                await fs.promises.mkdir(tree);
                await tools.git.run(["--work-tree", tree, "checkout", one.commit, "--", one.path], { cwd: gitDir, env: { GIT_INDEX_FILE: path.join(work, "index") } });
                tags[one.name] = { ...tags[one.name]!, hash: await tools.hash.hashDirectory(path.join(tree, ...one.path.split("/"))) };
            } catch (error) {
                const { hash: _hash, ...rest } = tags[one.name]!;

                tags[one.name] = { ...rest, leftOut: `its folder '${one.path}' could not be read at the tag: ${messageOf(error)}` };
            } finally {
                await fs.promises.rm(work, { recursive: true, force: true });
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
