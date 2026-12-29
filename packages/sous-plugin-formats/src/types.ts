/**
 * The contract of sous-plugin-formats: one parser per on-disk format,
 * reading a manifest file from disk, where a repository's manifest is, release
 * tag names, and the recipe content hash. Parsing is pure: it never works
 * out a repository identity or reads another file.
 *
 * Other plugins import this file type-only; its one value, `VariablePriority`, they import from the
 * package root.
 */

// ---------------------------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------------------------

/** A content hash: `sha256-` and 64 lowercase hexadecimal characters. */
export type ContentHash = `sha256-${string}`;

/** How one recipe brings in another: `subscribes` (the project subscribes to it too) or `depends`. */
export type DependencyKind = "subscribes" | "depends";

/** Keys starting `x-`: reading drops them without listing them, and a rewrite puts them back. */
export type Extensions = { [key: `x-${string}`]: unknown };

/** Whether a repository or recipe accepts proposed changes, and where to send them instead. */
export interface Submissions {
    /** Default `true`. */
    allowed: boolean;
    /** Where to propose changes instead, when not allowed here. */
    instead?: string;
}

/**
 * One thing reading a file left out because this Sous does not know it: a key the format does not
 * name (at any depth), or a whole entry of a list or map whose entries may be left out one at a
 * time. Keys starting `x-` are left out too, and never listed.
 */
export interface IgnoredItem {
    /** Where it was, as a path into the file: `contents[0].later`, `recipes.acme/widget`. */
    readonly path: string;
    /** `key` for a key the format does not name, `entry` for an entry left out whole. */
    readonly kind: "key" | "entry";
    /** Why, in plain words: `this version of Sous does not know the key 'later'`. */
    readonly reason: string;
}

/** An `IgnoredItem` with the file it was in. */
export interface IgnoredInFile extends IgnoredItem {
    /** The file, as the parser was told it: a path, or another label. */
    readonly file: string;
    /** The format's label: `recipe manifest`, `lockfile`. */
    readonly format: string;
}

/**
 * One format: parse and check a value read from disk, and write it back in its one stable form
 * ("The robustness principle": many forms read, one written).
 *
 * Every format reads the same way. A numeric `formatVersion` newer than `version` is checked
 * first and throws `NeedsNewerSousError` (from `@sous-io/sous-plugin-api`), whatever else the file
 * holds. Then what the format does not know is left out, never refused: every unknown key, at any
 * depth, and any entry of a list or map marked as droppable that fails its schema. Each is an
 * `IgnoredItem`. Anything else this Sous does not recognize makes the file unreadable.
 */
export interface FormatParser<T> {
    /** The format's name in messages: `lockfile`, `recipe manifest`. */
    readonly label: string;
    /** The newest version of the format this Sous reads; absent for a format with no version of its own. */
    readonly version?: number;
    /** The file name it lives in, when it has a fixed one (`sous.lock.json`). */
    readonly fileName?: string;
    /**
     * Checks a parsed value; throws a `ConfigError` naming `sourceLabel` and every problem. Each
     * key and entry left out goes to `onIgnored`, and is recorded in `formats.ignored` when the
     * parser came from the service container.
     */
    parse(value: unknown, sourceLabel: string, onIgnored?: (item: IgnoredItem) => void): T;
    /**
     * The same, returning the problems instead of throwing them, and what was left out beside the
     * value. A newer format version still throws `NeedsNewerSousError`.
     */
    check(
        value: unknown,
        sourceLabel: string,
    ): { value: T; ignored: IgnoredItem[]; issues?: undefined } | { value?: undefined; ignored?: undefined; issues: string[] };
}

/** A format sous also writes: stable JSON with sorted keys and a trailing newline. */
export interface WritableFormatParser<T> extends FormatParser<T> {
    /**
     * The file's text. Given `previous`, the file's text as it was read, what reading it left out
     * (including `x-` keys) is put back where its parent still exists and its key is free; inside
     * a list, only when the list's known content is unchanged. Throws `NeedsNewerSousError` when
     * `previous` is in a newer format version than this Sous reads, naming `sourceLabel`, so no
     * writer replaces a file this Sous cannot read.
     */
    stringify(value: T, previous?: string, sourceLabel?: string): string;
    /** An empty file of this format. */
    empty(): T;
}

/**
 * Every item the parsers from the service container left out in this process, each once, so
 * another plugin can report them. It never prints.
 */
export interface FormatsIgnored {
    /** Records items; one already recorded (same file, format, path and kind) is not added again. */
    record(items: readonly IgnoredInFile[]): void;
    /** Every item recorded, in the order first recorded. */
    all(): readonly IgnoredInFile[];
    /** The items recorded since the last call, in the order recorded; each is returned once. */
    takeNew(): IgnoredInFile[];
}

/** What a file requires to be used (`requires:`): a range of Sous versions, and npm plugins. */
export interface Requirements {
    /**
     * The Sous versions it can be used with, as an npm semver range with its plain meaning: a bare
     * `1.8.0` means exactly 1.8.0, `1.8` means `>=1.8.0 <1.9.0`, and `>=1.8.0` means 1.8.0 or later.
     */
    sous?: string;
    /** npm plugins, by package name, each with an npm semver range read the same way. */
    plugins?: Record<string, string>;
}

/** One requirement that what is running does not meet (`unmetRequirements`). */
export type UnmetRequirement =
    | { readonly kind: "sous"; readonly range: string; readonly running: string }
    | { readonly kind: "plugin"; readonly plugin: string; readonly range: string; readonly installed?: string };

// ---------------------------------------------------------------------------------------------
// The lockfile (`sous.lock.json`)
// ---------------------------------------------------------------------------------------------

/** The holder name a subscription of the project itself is recorded under in `requestedBy`. */
export type ProjectHolder = "project";

/** One repository the lockfile describes, keyed by the project's short name for it. */
export interface LockedRepo {
    url: string;
    /** Its canonical identity; filled in by `recipes.lock` when an older file lacks it, never by the parser. */
    identity?: string;
    /** The hash of the index the pins were resolved against. */
    indexHash?: ContentHash;
}

/** One pinned recipe, keyed by `namespace/recipe`. */
export interface LockedRecipe {
    /** The short name of its repository, a key of `repos`. */
    repo: string;
    version: string;
    hash: ContentHash;
    /** Who asked for it: `project`, or the keys of the recipes that depend on it. */
    requestedBy: string[];
    kind: DependencyKind;
    /**
     * Versions pinned for one holder alone, keyed by the holder's recipe key (ADR 0023, decision 4):
     * a holder whose range does not allow `version`, of a recipe it reaches only through `depends`.
     * Every key is also in `requestedBy`. Absent when every holder uses `version`.
     */
    pins?: Record<string, LockedPin>;
}

/** A version of a recipe pinned for one holder alone. */
export interface LockedPin {
    version: string;
    hash: ContentHash;
}

/** The lockfile: every pinned recipe and the repositories they come from. */
export interface Lockfile {
    formatVersion: number;
    repos: Record<string, LockedRepo>;
    recipes: Record<string, LockedRecipe>;
    /** The version of sous whose migrations the project last ran; every later migration is pending. */
    migratedVersion?: string;
    /**
     * Only in an override lockfile (the pins of what only override files subscribe to, kept outside
     * the project): the project root whose pins it holds.
     */
    project?: string;
}

// ---------------------------------------------------------------------------------------------
// Variable definitions (in recipe manifests and the index)
// ---------------------------------------------------------------------------------------------

/** The type of a recipe variable. */
export type VariableType = "string" | "number" | "boolean" | "enum" | "path" | "url";

/** Where an answer is stored: `shared` in `.sous/.env`, `local` in the gitignored `.sous/.env.local`. */
export type VariableScope = "shared" | "local";

/**
 * When `sous subscription add` and `sous update` ask a variable. `Standard`, the value when the
 * definition gives none: asked only when it has no default that fits, and required. `High`: asked
 * even when it has a default, and even when it is optional, with the default offered as the answer.
 * Plain `sous vars ask` reads neither. Written `standard` or `high` in a manifest or the index.
 */
export enum VariablePriority {
    Standard = "standard",
    High = "high",
}

/** A scalar a definition may give as a default or an example. */
export type VariableScalar = string | number | boolean;

/** How an answer is checked. */
export interface VariableValidation extends Extensions {
    /** A regular expression, run with a time limit. */
    pattern?: string;
    minLength?: number;
    maxLength?: number;
    min?: number;
    max?: number;
    /** The options of an `enum`. */
    enum?: string[];
}

/** A variable a recipe declares. */
export interface VariableDefinition extends Extensions {
    /** camelCase. */
    name: string;
    /** The environment variable that answers it, when the recipe names one. */
    env?: string;
    type: VariableType;
    /** The question. */
    prompt: string;
    /** A sentence or two shown above the question. */
    description: string;
    /** What a real answer looks like; documentation only. */
    example: VariableScalar;
    default?: VariableScalar;
    /** Default `true`. */
    required: boolean;
    /** Default `false`; a secret may not be scoped `shared`. */
    secret: boolean;
    /** Left out, `local` for a secret and `shared` for anything else. */
    scope: VariableScope;
    /** Absent means `VariablePriority.Standard`; a release copies it to the index only when written. */
    priority?: VariablePriority;
    /**
     * Whether an empty answer (`NAME=` or `NAME=""`) is valid. Only `true` allows it; absent means
     * `false`. A release copies it to the index only when written.
     */
    allowEmpty?: boolean;
    validate?: VariableValidation;
}

// ---------------------------------------------------------------------------------------------
// The recipe manifest (`sous.recipe.yaml`)
// ---------------------------------------------------------------------------------------------

/** A kind of content a recipe publishes. A plugin adds a kind with a `content-kind` entity. */
export type ContentKind = "skills" | "memories" | "prompts" | "config" | (string & {});

/**
 * An object holding a config expression key (`$if`, `$elseif`, `$else`, `$expr`, each optionally
 * qualified) or `$file`. In a manifest it is evaluated when a subscriber's config is built
 * (the manifest's declarations enter the config as values), so the manifest itself holds it as
 * written.
 */
export type ManifestExpression = { readonly [key: `$${string}`]: unknown };

/** A value as a manifest may write it: the value itself, or an expression that gives it. */
export type Expressible<T> = T | ManifestExpression;

/** Content written in place of a file; `path` is the path it is treated as having. */
export interface InlineContent {
    $inline: string;
    path: string;
}

/** One block of content a recipe publishes, after its expressions are evaluated. */
export interface RecipeContentGroup extends Extensions {
    kind: ContentKind;
    /** Glob patterns relative to the recipe, or inline content. */
    include: Array<string | InlineContent>;
    exclude?: string[];
}

/** One block of content as a manifest writes it: any value may be an expression. */
export interface RecipeContent extends Extensions {
    kind: Expressible<ContentKind>;
    /** Glob patterns relative to the recipe, inline content, or expressions giving either. */
    include: Array<Expressible<string | InlineContent>>;
    exclude?: Expressible<Array<Expressible<string>>>;
}

/** Where a copy's `include` and `exclude` patterns start: the repository's root, or the recipe's own folder. */
export type CopyRelativeTo = "repo" | "recipe";

/** One `modifyPath` step, read: what to find, and what goes in its place. */
export interface PathModification {
    /**
     * A plain string, matched only at the start of the path, or a regular expression written
     * between slashes with optional flags (`/-draft/g`, `/^DOCS\//i`).
     */
    find: string;
    /** What replaces the match; `""` removes it. With a regular expression it may use captured groups (`$1`). */
    replace: string;
}

/**
 * One entry of a manifest's `copies`, read: files from elsewhere in the recipe's repository,
 * brought into the recipe at `destination` and treated from then on as the recipe's own files.
 * Plain values only; a manifest's `copies` refuses expressions. Check one with `parseRecipeCopy`;
 * the path rule is `copySourceOf`, `compileModifyPath` and `copyLanding`.
 */
export interface RecipeCopy extends Extensions {
    /** Default `"repo"`. Only `"recipe"` accepts patterns that start with `..` segments. */
    relativeTo: CopyRelativeTo;
    /** Glob patterns naming the files to copy; at least one. */
    include: string[];
    /** Glob patterns left out of the copy: not hashed, not downloaded, not cached. */
    exclude?: string[];
    /** The folder inside the recipe the files land in: a plain relative path, no globs, no `..`. */
    destination: string;
    /** Default `false`: the files are processed like the recipe's own. `true` writes them byte for byte, names unchanged. */
    verbatim: boolean;
    /**
     * Changes each file's path before it lands under `destination`, replacing the default rule
     * (the path below the include pattern's static base). The steps apply in order. A manifest
     * may write one step or a list, each a string, a regular expression string or
     * `{ find, replace? }`; it is read as this list. Absent when the manifest sets none.
     */
    modifyPath?: PathModification[];
}

/**
 * One copy's patterns as repository-relative patterns, any leading `..` already resolved: what a
 * consumer downloads, as the index records it (`IndexCopies.sources`) and `copySourceOf` gives it.
 */
export interface CopySource {
    include: string[];
    exclude?: string[];
}

/** What git is given to reach every file a set of copy sources can match (`copyGitPaths`). */
export interface CopyGitPaths {
    /** The folders of a cone-mode sparse checkout; `undefined` for the whole tree. */
    readonly sparseFolders: readonly string[] | undefined;
    /** Literal paths for `git ls-files` and `git checkout <commit> --`; `[]` for everything. */
    readonly pathspecs: readonly string[];
}

/**
 * One declared edit to a document file, as a manifest writes it: `file` and
 * one or more operation keys, or a file-less operation. The editor plugin checks the operations.
 */
export type RecipeEdit = Readonly<Record<string, unknown>>;

/** The plugin a recipe ships: one bundled file, and optionally its types. */
export interface RecipePluginEntry {
    /** The bundle, relative to the recipe: `plugin/index.js`. */
    bundle: string;
    /** Its `.d.ts`, copied to `.sous/types/`. */
    types?: string;
}

/**
 * One `recommends` entry, as a manifest writes it in object form, and as `recommendationsOf` reads
 * either form.
 */
export interface RecommendationEntry {
    /** The recommended recipe or namespace, written as a `subscribes` entry would be. */
    ref: string;
    /** Why it is recommended, as written; shown trimmed and cleaned. */
    reason?: string;
}

/** A recipe's manifest. */
export interface RecipeManifest extends Extensions {
    formatVersion: number;
    /** Absent when the manifest leaves it to be worked out from where the recipe lives. */
    namespace?: string;
    name: string;
    /** Absent until the recipe is published. */
    version?: string;
    description?: string;
    submissions?: Submissions;
    /** Refs of recipes it uses (manifest form). */
    depends?: string[];
    /** Refs of recipes the project also subscribes to. */
    subscribes?: string[];
    /**
     * Recipes or namespaces the project is offered, never added without its consent; not
     * dependencies. Read both forms as one with `recommendationsOf`.
     */
    recommends?: Array<string | RecommendationEntry>;
    /**
     * Files from elsewhere in the repository, brought into the recipe. Absent when the manifest
     * has none. Plain values only; a copy this Sous cannot read is left out alone.
     */
    copies?: RecipeCopy[];
    /** Default `[]`. A group may itself be an expression. */
    contents: Array<Expressible<RecipeContent>>;
    variables?: VariableDefinition[];
    plugin?: RecipePluginEntry;
    requires?: Requirements;
    /** Each purpose's handlers, run in the order listed. */
    handlers?: RecipeHandlers;
    /** Declared edits to document files; each entry may be an expression. */
    edits?: Array<Expressible<RecipeEdit>>;
}

/** One handler a recipe lists: a file in the recipe and the function it exports. */
export interface RecipeHandlerEntry extends Extensions {
    /** Relative to the recipe: `handlers/prerequisites.js`. */
    file: string;
    /** The exported function: `checkCommands`. */
    handler: string;
}

/** A recipe manifest's `handlers` block: each purpose's handlers, in run order. */
export interface RecipeHandlers extends Extensions {
    check?: RecipeHandlerEntry[];
    configure?: RecipeHandlerEntry[];
    beforeBuild?: RecipeHandlerEntry[];
    afterBuild?: RecipeHandlerEntry[];
    uninstall?: RecipeHandlerEntry[];
    migrate?: RecipeHandlerEntry[];
}

// ---------------------------------------------------------------------------------------------
// The repository manifest (`sous.repo.yaml`)
// ---------------------------------------------------------------------------------------------

/** A namespace a repository publishes. */
export interface RepoNamespace extends Extensions {
    description?: string;
}

/** Where a repository's published data lives: `embedded`, `tags`, or a `.json` path from the repository root. */
export type RepoIndexSetting = "embedded" | "tags" | `${string}.json`;

/**
 * The published data a repository manifest embeds under `published:`: the same as `sous.index.json`
 * holds, apart from `formatVersion`, `name` and `$comment`.
 */
export type PublishedIndex = Omit<IndexFile, "$comment" | "formatVersion" | "name">;

/** A recipe repository's manifest. Only `recipes` is required. */
export interface RepoManifest extends Extensions {
    formatVersion?: number;
    name?: string;
    description?: string;
    /** Where to read how to contribute. */
    contribute?: string;
    submissions?: Submissions;
    /** Where the published data lives; see `FormatsRepoLocation.publishedData`. */
    index?: RepoIndexSetting;
    /** Descriptions of the namespaces it publishes. */
    namespaces?: Record<string, RepoNamespace>;
    /**
     * Each recipe's directory, or a glob pattern matching recipe directories, relative to the
     * repository root. A single string in the file is read as a list of one.
     */
    recipes: string[];
    /**
     * The recipes this repository published once and retired, keyed `namespace/recipe`. A recipe
     * no longer listed under `recipes` is retired whether or not it has an entry here; an entry
     * only adds what the release records about it.
     */
    retired?: Record<string, RepoRetirement>;
    /** Written by sous: the embedded index. Its presence means the index lives here. */
    published?: PublishedIndex;
}

/** `formats.repo-manifest`: reads a repository manifest, and writes one whole. */
export interface RepoManifestFormat extends FormatParser<RepoManifest> {
    /**
     * The manifest as YAML: `# Note: Comments are systematically removed from this file.`, the
     * hand-edited fields in a fixed order, any other key the object carries, then a marker line
     * and the `published:` block. Given `previous`, the manifest's text as it was read (YAML or
     * JSON, chosen by the extension of `sourceLabel`, YAML when it has none), what reading it left
     * out is put back first, as `WritableFormatParser.stringify` does.
     */
    stringify(manifest: RepoManifest & Record<`x-${string}`, unknown>, previous?: string, sourceLabel?: string): string;
    /** The embedded index as a whole index file, or `undefined` without a `published:` block. */
    embeddedIndex(manifest: RepoManifest, fallbackName: string): IndexFile | undefined;
}

/** Where a repository manifest was found. */
export interface RepoManifestLocation {
    /** The manifest file, absolute. */
    readonly path: string;
    /** The directory holding it: the repository root, or its `.sous/` directory. */
    readonly directory: string;
    /** The repository root, absolute. */
    readonly root: string;
}

/**
 * Where a repository's published data is: in the manifest (`embedded`), in a JSON file (`file`),
 * in the repository's tags alone (`tags`), or nowhere yet (`none`).
 */
export type PublishedDataLocation =
    | { readonly kind: "embedded" }
    | { readonly kind: "file"; readonly path: string }
    | { readonly kind: "tags" }
    | { readonly kind: "none" };

/** Finding a repository's manifest and its published data. */
export interface FormatsRepoLocation {
    /** The directories a manifest may sit in, relative to the root, in the order they are looked in. */
    readonly directories: readonly string[];
    /**
     * Every path a manifest may have, relative to the root with forward slashes, in the order `find`
     * looks: `sous.repo.yaml` first, `.sous/sous.repo.jsonc` last. A client that cannot list a
     * repository's files reads them in this order and takes the first one found.
     */
    candidates(): string[];
    /**
     * The repository manifest of the repository at `root`: at the root, then in `.sous/`. `isFile`
     * says whether a path is a file; the filesystem unless another tree (a git commit) is read.
     */
    find(root: string, isFile?: (file: string) => boolean): RepoManifestLocation | undefined;
    /**
     * Where the published data lives: `index: tags`; `index: <path>.json`; `index: embedded` or a
     * `published:` block; a `sous.index.json` beside the manifest; otherwise nothing yet. `exists`
     * says whether a file exists; the filesystem unless another tree is read.
     */
    publishedData(manifest: RepoManifest, location: RepoManifestLocation, exists?: (file: string) => boolean): PublishedDataLocation;
}

// ---------------------------------------------------------------------------------------------
// The namespace manifest (`sous.namespace.yaml`)
// ---------------------------------------------------------------------------------------------

/** A file describing one namespace. */
export interface NamespaceManifest extends Extensions {
    /** Absent means 1. */
    formatVersion?: number;
    /** The namespace it describes, kebab-case. */
    name?: string;
    description?: string;
}

// ---------------------------------------------------------------------------------------------
// Release tags (`namespace/recipe@version`)
// ---------------------------------------------------------------------------------------------

/** One release tag, taken apart. */
export interface RecipeTag {
    /** The tag as git holds it. */
    readonly tag: string;
    readonly namespace: string;
    readonly name: string;
    readonly version: string;
}

/**
 * Release tag names, and the `Sous-Hash: sha256-...` and `Sous-Copies-Hash: sha256-...` lines of
 * an annotated tag's message.
 */
export interface FormatsTags {
    /** `namespace/name@version`. */
    tagFor(namespace: string, name: string, version: string): string;
    /** `key@version`. */
    tagOfKey(key: string, version: string): string;
    /** The recipe key a tag belongs to. */
    keyOf(tag: RecipeTag): string;
    /** Takes a tag apart, or `undefined` when it is not a recipe release tag. */
    parse(tag: string): RecipeTag | undefined;
    /** `Sous-Hash: sha256-...`. */
    hashTrailer(hash: ContentHash): string;
    /** `Sous-Copies-Hash: sha256-...`. */
    copiesHashTrailer(hash: ContentHash): string;
    /**
     * A whole tag message: the subject, a blank line, the hash line, then the copies hash line
     * when `copiesHash` is given. Without it the message is what a release with no copies writes.
     */
    messageWithHash(subject: string, hash: ContentHash, copiesHash?: ContentHash): string;
    /** The hash a tag message carries, or `undefined`. */
    parseHash(message: string): ContentHash | undefined;
    /** The copies hash a tag message carries, or `undefined` (no copies, or released before them). */
    parseCopiesHash(message: string): ContentHash | undefined;
}

/** What a repository manifest says about one recipe it retired. */
export interface RepoRetirement extends Extensions {
    /**
     * The recipes subscribers are offered in its place, each a recipe ref as `depends` takes one:
     * `acme/gadget` in this repository, or a locator naming a recipe in another one. Zero or more.
     */
    replacements?: string[];
}

// ---------------------------------------------------------------------------------------------
// The index (`sous.index.json`)
// ---------------------------------------------------------------------------------------------

/** One dependency a published version recorded. */
export interface IndexDependency {
    /** The exact version it resolved to at release. */
    version?: string;
    /** The range the recipe declared. */
    range?: string;
    /** The identity of another repository it lives in. */
    repo?: string;
    /** The ref exactly as the manifest wrote it. */
    declared?: string;
    kind?: DependencyKind;
}

/** One published version of a recipe. */
export interface IndexVersion {
    hash: ContentHash;
    /** `namespace/recipe@version`. */
    tag: string;
    prerelease: boolean;
    seeded?: boolean;
    releasedAt?: string;
    dependencies?: Record<string, IndexDependency>;
    variables?: VariableDefinition[];
    depends?: string[];
    subscribes?: string[];
    /**
     * The version's `recommends` list, settled at release. Written, even when empty, beside
     * `depends` and `subscribes`; absent on a version released by a sous that predates it.
     */
    recommends?: IndexRecommendation[];
    /**
     * What the version installs, one entry per item, by kind then name. Absent on a version
     * released by a sous that predates it (1.6.0); an empty list means it installs nothing.
     */
    contents?: IndexContentItem[];
    /** The format version of the version's manifest; absent means 1, and a release writes it only above 1. */
    manifestFormatVersion?: number;
    /** The version's manifest `requires` block, unchanged; absent when the manifest states none. */
    requires?: Requirements;
    /**
     * The files the version's copies bring in. Absent when the manifest has no copies, and on a
     * version released before copies (1.8.0). `hash` stays the hash of the recipe folder alone.
     */
    copies?: IndexCopies;
}

/** What a version's copies bring in, as a release recorded it. */
export interface IndexCopies {
    /**
     * The content hash of the copied files at their repository paths, in the record format of the
     * recipe hash (`FormatsRecipeHash.hashFiles`).
     */
    hash: ContentHash;
    /** One entry per copy, in manifest order. */
    sources: CopySource[];
}

/** One recipe an index lists. */
export interface IndexRecipe {
    path: string;
    description?: string;
    /** At least one, keyed by version. */
    versions: Record<string, IndexVersion>;
}

/** One item a published version installs into a subscriber (ADR 0052). */
export interface IndexContentItem {
    /** The content group's kind: `skills`, `memories`, `prompts`, `config`, or one a plugin adds. */
    kind: string;
    /** The item's name: `resume-task` for the skill in `skills/resume-task/`. */
    name: string;
    /** A hash over the item's files; equal hashes mean the same files. */
    hash: ContentHash;
}

/**
 * One recommendation a published version records, settled at release. It is not a dependency:
 * nothing resolves or pins it until the project accepts it.
 */
export interface IndexRecommendation {
    /** `namespace/recipe`, or a bare `namespace` for a whole namespace. */
    key: string;
    /** The identity of another repository it lives in; absent for this same repository. */
    repo?: string;
    /** The entry's ref exactly as the manifest wrote it. */
    declared: string;
    /** The range a recipe recommendation may take; absent for a namespace. */
    range?: string;
    /** Why it is recommended, as the manifest wrote it. */
    reason?: string;
}

/** One replacement an index suggests for a retired recipe. */
export interface IndexReplacement {
    /** `namespace/recipe`. */
    key: string;
    /** The identity of another repository it lives in; absent for this same repository. */
    repo?: string;
    /** The entry exactly as `sous.repo.yaml` wrote it. */
    declared: string;
}

/** One recipe an index keeps as retired: every version it published, and what replaces it. */
export interface IndexRetiredRecipe {
    path: string;
    description?: string;
    /** In the order `sous.repo.yaml` lists them; absent or empty when there are none. */
    replacements?: IndexReplacement[];
    /** At least one, keyed by version. */
    versions: Record<string, IndexVersion>;
}

/** One namespace an index lists. */
export interface IndexNamespace {
    description?: string;
}

/** A repository's index: every recipe and version it publishes. */
export interface IndexFile {
    $comment?: string;
    formatVersion: number;
    name: string;
    generatedAt: string;
    /** The sous version that wrote it. */
    generator: string;
    namespaces: Record<string, IndexNamespace>;
    recipes: Record<string, IndexRecipe>;
    /** Recipes it published once and no longer does; never a key `recipes` also holds. */
    retired?: Record<string, IndexRetiredRecipe>;
}

// ---------------------------------------------------------------------------------------------
// The links map (`sous.links.json`) and the store entry (`.sous.entry.json`)
// ---------------------------------------------------------------------------------------------

/** How a link was made: a checkout sous cloned, or a path the user named. */
export type LinkOrigin = "clone" | "path";

/** One linked repository. */
export interface RepoLink {
    /** Absolute. */
    path: string;
    linkedAt: string;
    origin: LinkOrigin;
}

/** A links map, project or machine-wide, keyed by repository short name. */
export interface LinksMap {
    formatVersion: number;
    links: Record<string, RepoLink>;
}

/** The marker of one recipe version in the store. */
export interface StoreEntry {
    formatVersion: number;
    /** The repository identity. */
    repo: string;
    namespace: string;
    name: string;
    version: string;
    hash: ContentHash;
    fetchedAt: string;
    lastAccessAt: string;
    sizeBytes: number;
    /** A digest of every file's name, size and modification time when the hash last matched. */
    statFingerprint?: string;
}

// ---------------------------------------------------------------------------------------------
// formats.manifests and formats.recipe-hash
// ---------------------------------------------------------------------------------------------

/** Which manifest to look for. */
export type ManifestKind = "recipe" | "repo" | "namespace";

/** A manifest found on disk. */
export interface FoundManifest<T> {
    /** The file it was read from (`sous.recipe.yaml`, `.yml`, `.json` or `.jsonc`). */
    readonly path: string;
    readonly manifest: T;
    /** What reading the manifest left out because this Sous does not know it; `[]` when nothing was. */
    readonly ignored: readonly IgnoredInFile[];
}

/** Reading files in the formats sous reads, from disk. */
export interface FormatsManifests {
    /**
     * The manifest file in a directory, or `undefined`. For `repo`, the directory is a repository
     * root, and the manifest is looked for there, then in its `.sous/` directory. `isFile` says
     * whether a path is a file; the filesystem unless another tree (a git commit) is read.
     */
    find(directory: string, kind: ManifestKind, isFile?: (file: string) => boolean): string | undefined;
    /** Reads and checks the recipe manifest in a directory; `undefined` when there is none. */
    readRecipe(directory: string): Promise<FoundManifest<RecipeManifest> | undefined>;
    /**
     * Reads and checks the repository manifest of a repository root (at the root, then in `.sous/`);
     * `undefined` when there is none.
     */
    readRepo(directory: string): Promise<FoundManifest<RepoManifest> | undefined>;
    /** Reads and checks the namespace manifest in a directory; `undefined` when there is none. */
    readNamespace(directory: string): Promise<FoundManifest<NamespaceManifest> | undefined>;
    /** The same as `readRecipe`, throwing a `NotFoundError` when there is none. */
    requireRecipe(directory: string): Promise<FoundManifest<RecipeManifest>>;
    /** The same as `readRepo`, throwing a `NotFoundError` when there is none. */
    requireRepo(directory: string): Promise<FoundManifest<RepoManifest>>;
    /** Parses YAML, JSON or JSONC text by the file's extension, unchecked. */
    parseText(text: string, fileName: string): unknown;
    /** Reads and parses a YAML, JSON or JSONC file, unchecked. */
    readFile(path: string): Promise<unknown>;
}

/** One file given to `FormatsRecipeHash.hashFiles`. */
export interface HashedFile {
    /** Its path in the hash: relative, `/` separators (`docs/guide.md`). */
    readonly path: string;
    /** Where it is on disk: an absolute path. */
    readonly file: string;
}

/** The content hash a release writes and the store checks. */
export interface FormatsRecipeHash {
    /** The hash of a recipe directory's files, names and contents, in bytewise order. */
    hashDirectory(directory: string): Promise<ContentHash>;
    /** The same, blocking. */
    hashDirectorySync(directory: string): ContentHash;
    /**
     * The hash of the given files, each recorded under its `path`: equal to `hashDirectory` of a
     * folder holding exactly those files at those paths. Throws when two files share a path.
     */
    hashFiles(files: readonly HashedFile[]): Promise<ContentHash>;
    /** Whether two hashes are equal, ignoring case. */
    equal(left: string, right: string): boolean;
    /** Whether text is a well-formed content hash. */
    isHash(text: string): text is ContentHash;
}

// ---------------------------------------------------------------------------------------------
// Declarations
// ---------------------------------------------------------------------------------------------

declare module "@sous-io/sous-plugin-api" {
    interface SousServices {
        /** `sous.lock.json`. */
        "formats.lockfile": WritableFormatParser<Lockfile>;
        /** `sous.recipe.yaml`. */
        "formats.recipe-manifest": FormatParser<RecipeManifest>;
        /** `sous.repo.yaml`. */
        "formats.repo-manifest": RepoManifestFormat;
        /** `sous.namespace.yaml`. */
        "formats.namespace-manifest": FormatParser<NamespaceManifest>;
        /** Where a repository's manifest and published data are. */
        "formats.repo-location": FormatsRepoLocation;
        /** Release tag names and the `Sous-Hash` line. */
        "formats.tags": FormatsTags;
        /** `sous.index.json`. */
        "formats.index-file": WritableFormatParser<IndexFile>;
        /** `sous.links.json`. */
        "formats.links-map": WritableFormatParser<LinksMap>;
        /** `.sous.entry.json`. */
        "formats.store-entry": WritableFormatParser<StoreEntry>;
        /** One variable definition, as a manifest or an index holds it. */
        "formats.variable-definition": FormatParser<VariableDefinition>;
        /** Reading manifest files from disk. */
        "formats.manifests": FormatsManifests;
        /** The recipe content hash. */
        "formats.recipe-hash": FormatsRecipeHash;
        /** What the parsers left out in this process, for another plugin to report. */
        "formats.ignored": FormatsIgnored;
    }
}
