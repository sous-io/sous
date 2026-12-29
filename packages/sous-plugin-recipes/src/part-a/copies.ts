/**
 * `recipes.copies`: the one owner of the files a recipe manifest's `copies` bring in (law L1). It
 * lists them under a root, settles which file wins at one landing path, says what the copies hash
 * covers and which recipes own a repository path, and reports problems as data. The path rule
 * itself (repository patterns, `modifyPath`, landing paths, matching) is formats' `copy-paths.ts`.
 *
 * The build reads the `recipes.copies` config entries the `recipes.manifests` contributor adds
 * (law L8, declarations as config), through `ofRecipe`, `ofVersion` and `ofVersions` (a version
 * pinned for some holders alone has entries of its own); a release, which works on a working tree
 * or a checked-out tag with no active recipes, calls `list` with explicit inputs, and a repository
 * host fetching a version's copied files calls `listSources`, the one walk `list` is built on.
 *
 * ```ts
 * const listing = copies.list({ root: "/r", recipePath: "recipes/widget", copies, recipe: "acme/widget", tracked: true });
 * listing.files;  // [{ repoPath: "docs/install.md", source: "/r/docs/install.md", path: "references/install.md", verbatim: false, copy: 0 }]
 * ```
 */

import fs from "node:fs";
import path from "node:path";
import { ConfigError, type ServiceReader } from "@sous-io/sous-plugin-api";
import type {} from "@sous-io/sous-plugin-git/types";
import { copyLanding, copySourceMatches, copySourceOf } from "@sous-io/sous-plugin-formats";
import type { CopySource, HashedFile, RecipeCopy } from "@sous-io/sous-plugin-formats/types";
import type { HostGlobs } from "@sous-io/sous-plugin-host/types";
import type {
    ActiveRecipeRepository,
    ContentsConfig,
    CopiedFile,
    CopiesContentsPatterns,
    CopiesListing,
    CopiesListInput,
    CopiesOwnerCandidate,
    CopiesUnavailable,
    CopiesVersionListing,
    CopySourceFile,
    CopySourcesInput,
    CopyCollision,
    CopyCollisionSide,
    CopyProblem,
    RecipeCopiesEntry,
    RecipeContentsEntry,
    RecipesCopies,
} from "../types.js";
import { readConfig, RECIPES_CONTENTS_KEY, RECIPES_COPIES_KEY } from "./contents.js";
import { compareBytewise } from "./util.js";

export { RECIPES_COPIES_KEY };

/** The index file at a repository's root, never copied. */
const INDEX_FILE = "sous.index.json";

/** The store's marker file, never copied (the content hash skips it too). */
const STORE_MARKER = ".sous.entry.json";

/** What a listing with nothing in it gives. */
const EMPTY_LISTING: CopiesListing = Object.freeze({ files: [], matched: [], collisions: [] });

/** What `RecipeCopiesService` needs from outside. */
export interface CopiesDeps {
    readonly globs: Pick<HostGlobs, "matchSync" | "realPathInside" | "isMatch" | "hasGlob" | "staticBase">;
    /**
     * The files git tracks under `root`, relative to it with `/` separators, limited to the given
     * paths (every file when `paths` is empty), or `undefined` when `root` is in no git checkout.
     */
    trackedFiles(root: string, paths: readonly string[]): string[] | undefined;
}

/** How one copy is read: its repository patterns, and where its files land. */
interface CompiledCopy {
    readonly index: number;
    readonly copy: RecipeCopy;
    readonly source: CopySource;
    readonly landing: (repoFile: string) => string;
}

/** `recipes.copies`. */
export class RecipeCopiesService implements RecipesCopies {
    /** Listings by build (see `cacheScope`), then by recipe and its entries. */
    private readonly cache = new WeakMap<object, Map<string, CopiesListing>>();

    constructor(private readonly deps: CopiesDeps) {}

    list(input: CopiesListInput): CopiesListing {
        if (input.copies.length === 0) {
            return EMPTY_LISTING;
        }

        const compiled = input.copies.map((copy, index) => compileCopy(copy, index, input));
        const found = this.listSources({ root: input.root, sources: compiled.map((one) => one.source), tracked: input.tracked, recipe: input.recipe });
        const matched: CopiedFile[] = [];

        for (const one of compiled) {
            for (const { repoPath, source } of found) {
                if (copySourceMatches(one.source, repoPath)) {
                    matched.push({ repoPath, source, path: one.landing(repoPath), verbatim: one.copy.verbatim, copy: one.index });
                }
            }
        }

        return settle(input, matched);
    }

    listSources(input: CopySourcesInput): CopySourceFile[] {
        const files: CopySourceFile[] = [];

        for (const repoPath of this.candidates(input)) {
            if (!input.sources.some((source) => copySourceMatches(source, repoPath))) {
                continue;
            }

            const source = checkedSource(input, repoPath, this.deps.globs);

            if (source !== undefined) {
                files.push({ repoPath, source });
            }
        }

        return files;
    }

    entries(config: ContentsConfig, recipe?: string): RecipeCopiesEntry[] {
        const value = readConfig(config, RECIPES_COPIES_KEY);

        if (!Array.isArray(value) || value.length === 0) {
            return [];
        }

        return value.filter((entry): entry is RecipeCopiesEntry => isEntry(entry) && (recipe === undefined || entry.recipe === recipe));
    }

    ofRecipe(config: ContentsConfig, recipe: string): CopiesListing {
        return this.listingOf(config, recipe, this.entries(config, recipe).filter((entry) => entry.holders === undefined));
    }

    ofVersion(config: ContentsConfig, recipe: string, dir: string): CopiesListing {
        return this.listingOf(config, recipe, this.entries(config, recipe).filter((entry) => entry.dir === dir));
    }

    ofAll(config: ContentsConfig): ReadonlyMap<string, CopiesListing> {
        const recipes = [...new Set(this.entries(config).filter((entry) => entry.holders === undefined).map((entry) => entry.recipe))].sort(compareBytewise);

        return new Map(recipes.map((recipe) => [recipe, this.ofRecipe(config, recipe)]));
    }

    ofVersions(config: ContentsConfig): CopiesVersionListing[] {
        return versionsOf(this.entries(config)).map((entries) => {
            const first = entries[0]!;

            return {
                recipe: first.recipe,
                dir: first.dir,
                ...(first.version === undefined ? {} : { version: first.version }),
                ...(first.holders === undefined ? {} : { holders: first.holders }),
                listing: this.listingOf(config, first.recipe, entries),
            };
        });
    }

    hashInput(listing: CopiesListing): HashedFile[] {
        const byPath = new Map<string, string>();

        for (const file of listing.matched) {
            byPath.set(file.repoPath, file.source);
        }

        return [...byPath.keys()].sort(compareBytewise).map((repoPath) => ({ path: repoPath, file: byPath.get(repoPath)! }));
    }

    owners(repoPath: string, recipes: readonly CopiesOwnerCandidate[]): string[] {
        const owning = recipes.filter((candidate) => insideFolder(repoPath, candidate.recipePath) || ownsThroughCopies(repoPath, candidate));

        return [...new Set(owning.map((candidate) => candidate.recipe))].sort(compareBytewise);
    }

    unmatched(recipe: string, listing: CopiesListing, contents: readonly CopiesContentsPatterns[]): CopyProblem[] {
        const byCopy = new Map<number, { all: number; left: string[] }>();

        for (const file of listing.files) {
            const counts = byCopy.get(file.copy) ?? { all: 0, left: [] };

            counts.all += 1;

            if (!contents.some((group) => this.publishes(group, file.path))) {
                counts.left.push(file.path);
            }

            byCopy.set(file.copy, counts);
        }

        return [...byCopy.entries()]
            .filter(([, counts]) => counts.left.length > 0)
            .sort(([left], [right]) => left - right)
            .map(([copy, counts]) => unmatchedProblem(recipe, copy, counts.left, counts.left.length === counts.all));
    }

    problems(config: ContentsConfig): CopyProblem[] {
        const entries = this.entries(config);

        if (entries.length === 0) {
            return [];
        }

        const contents = contentsEntries(config);
        const problems: CopyProblem[] = [];

        for (const version of versionsOf(entries)) {
            const first = version[0]!;
            const named = { recipe: first.recipe, ...(first.version === undefined ? {} : { version: first.version }), ...(first.holders === undefined ? {} : { holders: first.holders }) };

            if (first.repository === undefined) {
                problems.push(first.unavailable === undefined ? releasedWithoutCopies(named) : copiesUnavailable(named, first.unavailable));
                continue;
            }

            const listing = this.listingOf(config, first.recipe, version);

            problems.push(...listing.collisions.map((collision): CopyProblem => ({ kind: "collision", ...named, collision, message: collision.message })));

            // Only the shared version publishes anything, so only its files can be left unpublished.
            const groups = first.holders === undefined ? contents.filter((entry) => entry.recipe === first.recipe && entry.dir === first.dir) : [];

            if (groups.length > 0) {
                problems.push(...this.unmatched(first.recipe, listing, groups));
            }
        }

        return problems;
    }

    /**
     * `list` for the entries of one version, cached for one build (see `cacheScope`); empty, without
     * touching the disk, when there are none or they have no `repository`.
     */
    private listingOf(config: ContentsConfig, recipe: string, entries: readonly RecipeCopiesEntry[]): CopiesListing {
        const repository = entries[0]?.repository;

        if (entries.length === 0 || repository === undefined) {
            return EMPTY_LISTING;
        }

        const scope = cacheScope(config);
        const key = `${recipe}\n${JSON.stringify(entries)}`;
        let listings = this.cache.get(scope);
        const cached = listings?.get(key);

        if (cached !== undefined) {
            return cached;
        }

        const ordered = [...entries].sort((left, right) => left.index - right.index);
        const listing = this.list({
            root: repository.root,
            recipePath: repository.recipePath,
            recipeDir: ordered[0]!.dir,
            copies: ordered.map((entry) => entry.copy),
            recipe,
            tracked: ordered[0]!.tracked,
        });

        if (listings === undefined) {
            listings = new Map();
            this.cache.set(scope, listings);
        }

        listings.set(key, listing);

        return listing;
    }

    /** Whether a `contents` group's string patterns take a landing path. */
    private publishes(group: CopiesContentsPatterns, landing: string): boolean {
        const options = { dot: true };
        const include = group.include.filter((item): item is string => typeof item === "string");

        return include.some((pattern) => this.deps.globs.isMatch(landing, pattern, options)) && !(group.exclude ?? []).some((pattern) => this.deps.globs.isMatch(landing, pattern, options));
    }

    /**
     * Every repository path the sources could take, bytewise, with `.git`, `sous.index.json` at the
     * root and store markers left out: what git tracks under the sources' folders, or every file on
     * disk the include patterns match.
     */
    private candidates(input: CopySourcesInput): string[] {
        const includes = input.sources.flatMap((source) => source.include);

        if (includes.length === 0) {
            return [];
        }

        const tracked = input.tracked ? this.deps.trackedFiles(input.root, copyPathspecs(includes, this.deps.globs)) : undefined;
        const found =
            tracked ??
            this.deps.globs.matchSync(includes, { cwd: input.root, dot: true, followSymlinks: false, ignore: [".git/**", "**/.git/**"] });

        return [...new Set(found)].filter(mayBeCopied).sort(compareBytewise);
    }
}

/**
 * The `repository` of a recipe read from a working copy (a linked checkout, the project): the
 * working copy's root, and the recipe folder's path inside it with `/` separators.
 *
 * ```ts
 * workingCopyRepository("/home/me/widget-api", "/home/me/widget-api/recipes/widget");
 * // -> { root: "/home/me/widget-api", recipePath: "recipes/widget" }
 * ```
 */
export function workingCopyRepository(root: string, recipeDir: string): ActiveRecipeRepository {
    return { root, recipePath: path.relative(root, recipeDir).split(path.sep).join("/") };
}

/**
 * `CopiesDeps.trackedFiles` through sous-plugin-git: `git ls-files` in `root`, when
 * `git.checkouts` finds a checkout holding it (read from files, no process); `undefined` when none
 * does, when git is missing, or when git fails, so the listing falls back to the disk.
 */
export function trackedFilesThroughGit(services: Pick<ServiceReader, "get" | "has">): CopiesDeps["trackedFiles"] {
    return (root, paths) => {
        if (!services.has("git.checkouts") || !services.has("git.runner") || services.get("git.checkouts").find(root) === undefined) {
            return undefined;
        }

        try {
            const result = services.get("git.runner").runSync(["--literal-pathspecs", "ls-files", "-z", "--", ...paths], { cwd: root, reject: false });

            return result.exitCode === 0 ? result.stdout.split("\0").filter((file) => file.length > 0) : undefined;
        } catch {
            return undefined;
        }
    };
}

/**
 * What a listing is cached under: one build. A contributor is handed a new builder on every run,
 * but the build's harness object is made once per config build (the engine makes a new one for the
 * build with no harness and for each harness's build, every time the config is built), so it is
 * the same for every contributor of one build and new in the next: a rebuild in the same process
 * sees edited files. A built config is its own scope, so compiling again from the same config
 * without building it again lists what that config listed: a copied file added or removed since
 * is seen once the config is built again (an edit to a copied file's text is seen at once, since
 * the compiler reads the real file).
 */
export function cacheScope(config: ContentsConfig): object {
    const harness = (config as { harness?: unknown }).harness;

    return "atPath" in config && typeof harness === "object" && harness !== null ? harness : config;
}

/** One copy, read: its repository patterns and its landing function, with the label errors name it by. */
function compileCopy(copy: RecipeCopy, index: number, input: CopiesListInput): CompiledCopy {
    const label = `${input.recipe} copies[${index}]`;

    return { index, copy, source: copySourceOf(copy, input.recipePath, label), landing: copyLanding(copy, input.recipePath, label) };
}

/**
 * The paths git is asked about for a set of include patterns (repository-relative): each pattern's
 * static folder (a pattern naming one file, that file), bytewise. `[]`, meaning everything, when a
 * pattern starts with a wildcard. The tags index checks these paths out to hash a tag's copies.
 *
 * ```ts
 * copyPathspecs(["docs/**\/*", "shared/layer.yaml"], hostGlobs);  // -> ["docs", "shared/layer.yaml"]
 * copyPathspecs(["**\/*.md"], hostGlobs);                          // -> []
 * ```
 */
export function copyPathspecs(includes: readonly string[], globs: Pick<HostGlobs, "hasGlob" | "staticBase">): string[] {
    const bases = includes.map((pattern) => (globs.hasGlob(pattern) ? globs.staticBase(pattern) : pattern));

    return bases.some((base) => base === "/" || base === "." || base === "") ? [] : [...new Set(bases)].sort(compareBytewise);
}

/** Whether a repository path may ever be copied: never inside `.git`, never the root's index, never a store marker. */
function mayBeCopied(repoPath: string): boolean {
    const segments = repoPath.split("/");

    return repoPath !== INDEX_FILE && !segments.includes(".git") && segments[segments.length - 1] !== STORE_MARKER;
}

/**
 * The real path of a matched file, or `undefined` when nothing (or no file) is there: a file git
 * still tracks but the working copy deleted, or a folder (a submodule). With `links: "leave-out"`,
 * also `undefined` for each file the default refuses.
 *
 * @throws ConfigError when the file is a symbolic link, when its real path leaves the root, or when
 *   it is reached through a linked folder.
 */
function checkedSource(input: CopySourcesInput, repoPath: string, globs: CopiesDeps["globs"]): string | undefined {
    const absolute = path.join(input.root, ...repoPath.split("/"));
    const refuse = (why: string, fix: string): undefined => {
        if (input.links === "leave-out") {
            return undefined;
        }

        throw refused(input, repoPath, why, fix);
    };
    let stat: fs.Stats;

    try {
        stat = fs.lstatSync(absolute);
    } catch {
        return undefined;
    }

    if (stat.isSymbolicLink()) {
        return refuse("is a symbolic link", "A copy takes only real files; copy the file the link points at instead.");
    }

    if (!stat.isFile()) {
        return undefined;
    }

    const real = globs.realPathInside(absolute, input.root);

    if (real === undefined) {
        return refuse(`leaves the repository: its real path is ${fs.realpathSync(absolute)}`, "A copy can only take files inside its own repository.");
    }

    // Inside the root, but through a linked folder: the file is not where the repository says.
    if (real !== path.join(globs.realPathInside(input.root, input.root) ?? input.root, ...repoPath.split("/"))) {
        return refuse(`is reached through a symbolic link (its real path is ${real})`, "A copy takes only real files; name the real folder in the copy's patterns instead.");
    }

    return real;
}

/** The error for a matched file a copy may not take. */
function refused(input: CopySourcesInput, repoPath: string, why: string, fix: string): ConfigError {
    const who = input.recipe === undefined ? "A recipe" : `The recipe ${input.recipe}`;

    return new ConfigError(`${who} copies '${repoPath}', which ${why}.`, { details: [fix, `The repository's root is ${input.root}.`] });
}

/** The files that land, one per path (the later wins), and every collision on the way. */
function settle(input: CopiesListInput, matched: readonly CopiedFile[]): CopiesListing {
    const landed = new Map<string, CopiedFile>();
    const collisions: CopyCollision[] = [];

    for (const file of matched) {
        const before = landed.get(file.path);

        if (before !== undefined && before.repoPath !== file.repoPath) {
            collisions.push(collision(input.recipe, file.path, copySide(file), copySide(before)));
        }

        landed.set(file.path, file);
    }

    const files = [...landed.values()].sort((left, right) => compareBytewise(left.path, right.path));

    if (input.recipeDir !== undefined) {
        for (const file of files) {
            const own = path.join(input.recipeDir, ...file.path.split("/"));

            if (isFile(own)) {
                collisions.push(collision(input.recipe, file.path, copySide(file), { kind: "recipe", file: own }));
            }
        }
    }

    collisions.sort((left, right) => compareBytewise(left.path, right.path));

    return { files, matched: [...matched], collisions };
}

/** Whether a file (not a folder) is at a path. */
function isFile(candidate: string): boolean {
    try {
        return fs.statSync(candidate).isFile();
    } catch {
        return false;
    }
}

/** A copied file as one side of a collision. */
function copySide(file: CopiedFile): CopyCollisionSide {
    return { kind: "copy", copy: file.copy, repoPath: file.repoPath };
}

/**
 * A collision with its sentence.
 *
 * ```text
 * In the recipe acme/widget, two copied files land at 'references/x.md': 'notes/x.md' (copies[1]) replaces 'docs/x.md' (copies[0]).
 * In the recipe acme/widget, the copied file 'docs/x.md' (copies[0]) replaces the recipe's own file 'references/x.md'.
 * ```
 */
function collision(recipe: string, landing: string, kept: CopyCollisionSide, replaced: CopyCollisionSide): CopyCollision {
    const describe = (side: CopyCollisionSide) => (side.kind === "copy" ? `'${side.repoPath}' (copies[${side.copy}])` : `the recipe's own file '${landing}'`);
    const message =
        replaced.kind === "recipe"
            ? `In the recipe ${recipe}, the copied file ${describe(kept)} replaces ${describe(replaced)}.`
            : `In the recipe ${recipe}, two copied files land at '${landing}': ${describe(kept)} replaces ${describe(replaced)}.`;

    return { path: landing, kept, replaced, message };
}

/** Whether a repository path is a recipe's folder or inside it. */
function insideFolder(repoPath: string, recipePath: string): boolean {
    const folder = path.posix.normalize(recipePath.length === 0 ? "." : recipePath).replace(/\/+$/, "");

    return folder === "." || repoPath === folder || repoPath.startsWith(`${folder}/`);
}

/** Whether one of a recipe's copies' sources matches a repository path. */
function ownsThroughCopies(repoPath: string, candidate: CopiesOwnerCandidate): boolean {
    return candidate.copies.some((copy, index) => mayBeCopied(repoPath) && copySourceMatches(copySourceOf(copy, candidate.recipePath, `${candidate.recipe} copies[${index}]`), repoPath));
}

/** The `unmatched` problem of one copy. */
function unmatchedProblem(recipe: string, copy: number, files: readonly string[], whole: boolean): CopyProblem {
    const count = files.length === 1 ? "1 file" : `${files.length} files`;
    const message = whole
        ? `No contents entry of the recipe ${recipe} publishes any file of copies[${copy}] (${count}); templates of the recipe can still include them.`
        : `No contents entry of the recipe ${recipe} publishes ${count} of copies[${copy}]: ${files.join(", ")}. Templates of the recipe can still include them.`;

    return { kind: "unmatched", recipe, copy, files: [...files], whole, message };
}

/** How a problem names the recipe and version it is about. */
interface NamedVersion {
    readonly recipe: string;
    readonly version?: string;
    readonly holders?: readonly string[];
}

/** The recipe and version in a sentence: `acme/widget 1.2.0`, `acme/widget 1.0.0 (the version pinned for acme/app)`. */
function versionLabel(named: NamedVersion): string {
    const version = named.version === undefined ? named.recipe : `${named.recipe} ${named.version}`;

    return named.holders === undefined ? version : `${version} (the version pinned for ${named.holders.join(" and ")})`;
}

/** The `released-without-copies` problem of an installed recipe. */
function releasedWithoutCopies(named: NamedVersion): CopyProblem {
    return {
        kind: "released-without-copies",
        ...named,
        message:
            `The recipe ${versionLabel(named)} declares copies, but it was released by a version of Sous older than 1.8.0, which recorded no copied files, ` +
            "so it is built without them. Releasing the recipe again with Sous 1.8.0 or later records them.",
    };
}

/**
 * The `copies-unavailable` problem of an installed recipe: why its copied files are not on this
 * machine, what the build does, and what the user can do.
 *
 * ```text
 * The recipe acme/widget 1.2.0 copies files from elsewhere in its repository, but the repository host gitlab cannot download them (its plugin is older than Sous 1.8.0), so the recipe is built without them. Update the plugin that provides gitlab to a version made for Sous 1.8.0 or later, then build again.
 * ```
 */
function copiesUnavailable(named: NamedVersion, unavailable: CopiesUnavailable): CopyProblem {
    const start = `The recipe ${versionLabel(named)} copies files from elsewhere in its repository, but`;
    const built = "so the recipe is built without them.";
    const messages: Record<CopiesUnavailable["reason"], string> = {
        "host-cannot-fetch":
            "host" in unavailable && unavailable.host !== undefined
                ? `${start} the repository host ${unavailable.host} cannot download them (its plugin is older than Sous 1.8.0), ${built} ` +
                  `Update the plugin that provides ${unavailable.host} to a version made for Sous 1.8.0 or later, then build again.`
                : `${start} no repository host plugin installed here reads its repository, ${built} Install the plugin for the repository's host, then build again.`,
        "index-unknown":
            `${start} no copy of its repository's index on this machine lists the recipe, and Sous needs it to know which files to download, ${built} ` +
            "Run 'sous repo list --latest' while online to read the index again, then build again.",
        "not-downloaded": `${start} they are not on this machine, and this command downloads nothing. Running 'sous build' downloads them.`,
    };

    return { kind: "copies-unavailable", ...named, unavailable, message: messages[unavailable.reason] };
}

/**
 * The entries of each version, in config order within one: by recipe key, the shared version
 * first, then pinned versions by folder.
 */
function versionsOf(entries: readonly RecipeCopiesEntry[]): RecipeCopiesEntry[][] {
    const byVersion = new Map<string, RecipeCopiesEntry[]>();

    for (const entry of entries) {
        const key = `${entry.recipe}\0${entry.holders === undefined ? "0" : "1"}\0${entry.dir}`;

        byVersion.set(key, [...(byVersion.get(key) ?? []), entry]);
    }

    return [...byVersion.keys()].sort(compareBytewise).map((key) => byVersion.get(key)!);
}

/** The `recipes.contents` entries of a config, unchecked beyond their shape. */
function contentsEntries(config: ContentsConfig): RecipeContentsEntry[] {
    const value = readConfig(config, RECIPES_CONTENTS_KEY);

    return Array.isArray(value) ? (value as RecipeContentsEntry[]).filter((entry) => typeof entry?.recipe === "string" && Array.isArray(entry.include)) : [];
}

/** Whether a value has the shape of a `recipes.copies` entry. */
function isEntry(value: unknown): value is RecipeCopiesEntry {
    const entry = value as RecipeCopiesEntry;

    return (
        typeof value === "object" &&
        value !== null &&
        typeof entry.recipe === "string" &&
        typeof entry.dir === "string" &&
        typeof entry.index === "number" &&
        typeof entry.copy === "object" &&
        entry.copy !== null &&
        Array.isArray(entry.copy.include)
    );
}
