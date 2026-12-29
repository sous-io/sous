/**
 * The contract of sous-plugin-recipes: everything about getting
 * recipes into a project. Repositories and their hosts, trust, subscriptions, which recipes are
 * active on this machine, resolving versions, the lockfile, downloading during config building, the
 * store, the index cache, links and checkouts, the core recipe, recipe config layers, recipe
 * plugins, the catalog and update plans. It also implements `compiler.namespace-resolver`.
 *
 * Its contributors (no registry entries): `recipes.fetch`, `recipes.core`, `recipes.config-layers`,
 * `recipes.plugins`. During config building other contributors read the active recipes through
 * `active-recipe` entities (agent addition), since `config`-lifetime services exist only after.
 *
 * Other plugins import this file type-only.
 */

import type { CheckSwitchSource, NeedsNewerSousError, Prompter, Reporter, ServiceContext, VariableEntry } from "@sous-io/sous-plugin-api";
import type {
    ContentHash,
    ContentKind,
    CopySource,
    DependencyKind,
    HashedFile,
    InlineContent,
    IndexContentItem,
    IndexCopies,
    IndexDependency,
    IndexFile,
    IndexRecommendation,
    IndexReplacement,
    IndexVersion,
    LinkOrigin,
    LockedRecipe,
    Lockfile,
    NamespaceManifest,
    RecipeCopy,
    RecipeManifest,
    RepoManifest,
    RepoManifestLocation,
    StoreEntry,
    VariableDefinition,
} from "@sous-io/sous-plugin-formats/types";
import type {} from "@sous-io/sous-plugin-compiler/types";
import type { ConfdManaged } from "@sous-io/sous-plugin-confd/types";
import type { OverrideScopeInput } from "@sous-io/sous-lib-override-flags";
import type { CanonicalRepository, NamedRef, RefLocation, RepositoryLocator, SousRef } from "@sous-io/sous-plugin-refs/types";

// =============================================================================================
// Config keys: repos, subscriptions, store
// =============================================================================================

/** One trusted repository, keyed under `repos` by the project's short name for it. Adding it trusts it. */
export interface RepoEntry {
    url: string;
    /** Default `true`; `false` opts out of a repository sous provides itself. */
    enabled?: boolean;
    /** The `repository-host` entity id; inferred from the URL when left out. */
    provider?: string;
    /** Install the newest in-range version of every recipe from this repository, unless a more specific setting says otherwise. */
    alwaysPull?: boolean;
    /** The version range of every recipe from this repository, unless a more specific setting gives one. */
    range?: string;
    addedAt?: string;
    /** `user`, or the ref of the recipe whose dependency pulled it in. */
    addedBy?: string;
}

/**
 * Version settings for a namespace or recipe the project does not subscribe to directly, keyed
 * under `versions` by `namespace` or `namespace/recipe`. A subscription entry for the same key wins.
 */
export interface VersionsEntry {
    alwaysPull?: boolean;
    /** `*` allows any version. */
    range?: string;
    prerelease?: boolean;
}

/** One subscription, keyed under `subscriptions` by `namespace` or `namespace/recipe`. */
export interface SubscriptionEntry {
    /** Default `true`; `false` switches it off, keeping its pins, wherever the file that sets it applies. */
    enabled?: boolean;
    /** Default `*`. */
    range?: string;
    prerelease?: boolean;
    alwaysPull?: boolean;
    addedAt?: string;
    /** `user`, or the ref of the recipe that co-subscribed it. */
    addedBy?: string;
}

/** The `store` config key, defaults filled in. */
export interface StoreSettings {
    /** Size cap past which least-recently-used entries are collected. Default 1 GiB. */
    maxBytes: number;
    /** How long a fetched index stays fresh. Default 300. */
    freshnessSeconds: number;
    /** How often watch mode checks upstream. Default 300. */
    watchPollSeconds: number;
    /**
     * How long a read strategy or clone URL that worked stays the one tried first, counted from
     * when it became first. Default 604800 (seven days).
     */
    strategyMemorySeconds: number;
}

/** Who added a repository or subscription by hand. */
export type AddedByUser = "user";

// =============================================================================================
// The repository-host entity (read strategies and token sources)
// =============================================================================================

/** What a host can do beyond reading. */
export type RepositoryHostFeature = "fetch" | "submit" | "proposals" | (string & {});

/** What a host's methods get. */
export interface RepositoryHostContext extends ServiceContext {
    /** Where to report; never print. */
    readonly reporter: Reporter;
    readonly signal?: AbortSignal;
}

/** A token a token source found. */
export interface RepositoryToken {
    readonly value: string;
    /** Where it came from: `GITLAB_TOKEN`, `git credential fill`, `glab`. */
    readonly source: string;
}

/** One place a token may come from, tried in order. A missing source gives `undefined`. */
export interface RepositoryTokenSource {
    id: string;
    /** For the error that lists each attempt. */
    label: string;
    token(repository: CanonicalRepository, ctx: RepositoryHostContext): Promise<RepositoryToken | undefined>;
    /**
     * Like `token`, but saying why there is none (`GITLAB_TOKEN unset`), for the error that lists
     * each attempt. `missing: undefined` says nothing (a CLI that is not installed). Optional:
     * without it, the error says the source found none.
     */
    find?(repository: CanonicalRepository, ctx: RepositoryHostContext): Promise<{ readonly token: RepositoryToken } | { readonly missing: string | undefined }>;
    /** One command that would make this source work: `export GITLAB_TOKEN=<a token with read_repository>`. */
    fix?(repository: CanonicalRepository): string | undefined;
}

/** How a recipe's subtree is fetched. */
export interface RecipeTreeOptions {
    /** The clone URL that worked last time, tried before the host's usual order. */
    readonly first?: string;
    /**
     * The token sous found for the repository, handed to git for an HTTPS clone in an
     * `http.<url>.extraHeader` set through the environment of that one command: never in a URL,
     * never written to disk.
     */
    readonly token?: RepositoryToken;
}

/** What fetching a recipe's subtree did. */
export interface RecipeTreeFetched {
    /** The clone URL that worked. */
    readonly url: string;
}

/** One file to read from a repository. */
export interface RepositoryReadRequest {
    readonly repository: CanonicalRepository;
    /** The file, relative to the root: `sous.index.json`. */
    readonly path: string;
    /** A branch, tag or `HEAD`. */
    readonly ref: string;
    /** The ETag of the cached copy, for a conditional request. */
    readonly etag?: string;
    /** The token found, for a strategy that uses one. */
    readonly token?: RepositoryToken;
}

/** What one read attempt gave. */
export type RepositoryReadOutcome =
    | { readonly ok: true; readonly text: string; readonly ref: string; readonly etag?: string }
    | { readonly ok: true; readonly notModified: true; readonly etag?: string }
    | {
          readonly ok: false;
          readonly reason: string;
          /** The HTTP status the host answered with, when it answered; a 401 or 403 to a token sends the next token source's token. */
          readonly status?: number;
      };

/** One way to read a file, tried in order; a plugin can add its own. */
export interface RepositoryReadStrategy {
    /** `http-token`, `http`, `git`. Remembered per repository in `$SOUS_HOME/cache/read-strategies.json`. */
    id: string;
    label: string;
    /** True when it needs a token; it is skipped when none is found. */
    usesToken?: boolean;
    /**
     * True when the server may answer with a copy it cached for a while, such as
     * `raw.githubusercontent.com` (up to five minutes). A read that must see the current file
     * (`--latest`, or a recipe missing from the cached index) tries it only after every other strategy.
     */
    servesCachedCopies?: boolean;
    /**
     * True when it is used only by a read that must see the current file, such as GitHub's contents
     * API without a token, which allows only 60 requests an hour. Other reads skip it.
     */
    onlyForCurrentReads?: boolean;
    read(request: RepositoryReadRequest, ctx: RepositoryHostContext): Promise<RepositoryReadOutcome>;
    /** One line that would make this strategy work: `set up git access to gitlab.com (an SSH key, or a credential helper)`. */
    fix?(repository: CanonicalRepository): string | undefined;
}

/** One tag of a remote repository, as `git ls-remote` lists it. */
export interface RemoteTag {
    /** The tag's name, without `refs/tags/`: `review/checklist@1.2.0`. */
    readonly name: string;
    /** The object the tag ref points at: the tag object of an annotated tag, else the commit. */
    readonly object: string;
    /** The commit the tag names. */
    readonly commit: string;
}

/** What listing a remote repository's tags found. */
export interface RemoteTagListing {
    /** The URL that answered, so later fetches try it first. */
    readonly url: string;
    /** The commit the remote's default branch (`HEAD`) points at, when it has one. */
    readonly head?: string;
    readonly tags: readonly RemoteTag[];
}

/** What to fetch into a local copy of a repository's objects. */
export interface TagFetchRequest {
    /**
     * Tags to fetch, by name, with `HEAD` for the default branch: their commits and trees only (one
     * commit deep, no file contents). A tag lands at `refs/tags/<name>`, `HEAD` at `refs/sous/head`.
     */
    readonly refs?: readonly string[];
    /** Objects to fetch by id: the file contents (blobs) a reader needs. */
    readonly objects?: readonly string[];
}

/**
 * Reading a repository through git alone, for a repository that publishes through its tags (`index:
 * tags` in `sous.repo.yaml`): one `git ls-remote` lists its tags, and fetches bring only what a
 * reader asks for into a local bare repository sous keeps.
 */
export interface RepositoryTagSource {
    /** Lists the remote's tags and its `HEAD` with one `git ls-remote`. */
    list(repository: CanonicalRepository, ctx: RepositoryHostContext, options?: RecipeTreeOptions): Promise<RemoteTagListing>;
    /**
     * Fetches into the bare repository at `gitDir`, creating it first when it does not exist. Returns
     * the clone URL that worked.
     */
    fetch(repository: CanonicalRepository, gitDir: string, request: TagFetchRequest, ctx: RepositoryHostContext, options?: RecipeTreeOptions): Promise<RecipeTreeFetched>;
}

/** Whether the host's command line tool is signed in. */
export interface RepositoryAuthStatus {
    readonly ok: boolean;
    /** One plain sentence: who is signed in, or what to install or run. */
    readonly detail: string;
}

/** The host's command line tool (`gh`, `glab`), needed only to propose changes. */
export interface RepositoryHostCli {
    readonly command: string;
    readonly label: string;
    /** How to install it. */
    readonly install: string;
}

/** A fork made to propose changes from. */
export interface ForkedRepository {
    readonly owner: string;
    readonly name: string;
    readonly httpsUrl: string;
    readonly sshUrl: string;
}

/** A change to propose. */
export interface ChangeProposal {
    branch: string;
    base?: string;
    title: string;
    body: string;
    draft: boolean;
    /** The account the branch was pushed to, when not the repository itself. */
    head?: { owner: string };
}

/** A proposal made or updated. */
export interface ProposedChange {
    readonly url?: string;
    readonly detail: string;
}

/** A proposal's state. */
export type ProposalState = "open" | "merged" | "closed";

/** One proposal. */
export interface ProposalSummary {
    readonly id: string;
    readonly url?: string;
    readonly state: ProposalState;
    readonly title: string;
    readonly draft: boolean;
    readonly base?: string;
}

/** Finding the proposal of a branch. */
export interface ProposalQuery {
    branch: string;
    fromFork: boolean;
    forkOwner?: string;
}

/** A proposal's review state. */
export type ProposalReview = "approved" | "changes requested" | "review required";

/** A proposal's status, for `repo submit --status`. */
export interface ProposalStatus {
    readonly proposal: ProposalSummary;
    readonly review?: ProposalReview;
    readonly checks?: { readonly passed: number; readonly failed: number; readonly pending: number };
    readonly mergeable?: boolean;
}

/** One file a scaffold writes, relative to the new repository's root. */
export interface ScaffoldFile {
    readonly path: string;
    readonly content: string;
    /** Marks it executable. */
    readonly executable?: boolean;
    /**
     * What the person must do before the file works, as one or more sentences; `repo init` prints
     * it as a warning (the GitLab pipeline's `SOUS_RELEASE_TOKEN`).
     */
    readonly warning?: string;
}

/** What a scaffold is for, as a host's CI workflow sees it. */
export interface ScaffoldOptions {
    readonly name: string;
    readonly namespace?: string;
    /** The sous version the workflow installs. */
    readonly sousVersion: string;
}

/**
 * A `repository-host` entity: a host of recipe repositories, with its read strategies
 * and token sources. Write-path methods are present only on hosts that declare `submit` or
 * `proposals`. Nothing host-specific lives outside the host plugins (rule 5).
 */
export interface RepositoryHostEntity extends RepositoryLocator {
    /** What it can do. */
    features: readonly RepositoryHostFeature[];
    /** The read strategies, tried in order. */
    readStrategies: readonly RepositoryReadStrategy[];
    /** The token sources, tried in order. */
    tokenSources?: readonly RepositoryTokenSource[];
    /**
     * Checks a path typed for a repository on this machine before it is added, throwing a
     * `ConfigError` that explains a path mistake (nothing there, a file, no repository manifest).
     * Hosts of local paths provide it.
     */
    checkTypedPath?(typed: string, resolved: string, ctx: RepositoryHostContext): void | Promise<void>;
    /**
     * Fetches one recipe's subtree at one tag into a directory, never the whole repository. Returns
     * the clone URL that worked, when it tried more than one, so the next download tries it first.
     */
    fetchRecipeTree(
        repository: CanonicalRepository,
        recipePath: string,
        tag: string,
        destination: string,
        ctx: RepositoryHostContext,
        options?: RecipeTreeOptions,
    ): Promise<RecipeTreeFetched | void>;
    /**
     * Fetches the files a recipe version copies from elsewhere in its repository, at the version's
     * tag, into a directory: every file one of `sources` matches (`copySourceMatches`), at its
     * repository path (`<destination>/docs/guides/install.md`). Only files git tracks at the tag;
     * never `sous.index.json` at the root, a `.git` folder or a symbolic link. The sources are the
     * index version entry's `copies.sources`. Optional: a host without it cannot fetch copied files,
     * and a recipe it serves is built without them.
     */
    fetchCopiedFiles?(
        repository: CanonicalRepository,
        tag: string,
        sources: readonly CopySource[],
        destination: string,
        ctx: RepositoryHostContext,
        options?: RecipeTreeOptions,
    ): Promise<RecipeTreeFetched | void>;
    /**
     * Lists and fetches the repository's tags with git, for a repository that publishes through its
     * tags alone. A host without it cannot read such a repository.
     */
    tags?: RepositoryTagSource;
    /** What it calls a proposal: `pull request`, `merge request`. */
    proposalNoun?: string;
    cli?: RepositoryHostCli;
    authStatus?(ctx: RepositoryHostContext): Promise<RepositoryAuthStatus>;
    /** Whether the user may push; `undefined` when it cannot tell. */
    canPush?(repository: CanonicalRepository, ctx: RepositoryHostContext): Promise<boolean | undefined>;
    fork?(repository: CanonicalRepository, ctx: RepositoryHostContext): Promise<ForkedRepository>;
    proposeChange?(repository: CanonicalRepository, proposal: ChangeProposal, ctx: RepositoryHostContext): Promise<ProposedChange>;
    findProposal?(repository: CanonicalRepository, query: ProposalQuery, ctx: RepositoryHostContext): Promise<ProposalSummary | undefined>;
    proposalStatus?(repository: CanonicalRepository, id: string, ctx: RepositoryHostContext): Promise<ProposalStatus>;
    updateProposal?(repository: CanonicalRepository, id: string, update: { title?: string; body?: string }, ctx: RepositoryHostContext): Promise<ProposedChange>;
    /** The CI workflow and other host files a new recipe repository gets (`repo.init`). */
    scaffoldFiles?(options: ScaffoldOptions): ScaffoldFile[];
    /**
     * A file's address in the browser, on a branch:
     * `fileUrl("https://gitlab.com/acme/recipes", "main", "CONTRIBUTING.md")` gives
     * `https://gitlab.com/acme/recipes/-/blob/main/CONTRIBUTING.md`.
     */
    fileUrl?(repositoryUrl: string, branch: string, file: string): string;
}

// =============================================================================================
// The active-recipe entity, and recipes.active
// =============================================================================================

/** Where an active recipe's files come from. */
export type ActiveRecipeSource = "store" | "link" | "core" | "project";

/** What every `active-recipe` entity holds, wherever its files come from. */
interface ActiveRecipeBase {
    /** `namespace/recipe`. */
    id: string;
    namespace: string;
    name: string;
    kind: DependencyKind;
    requestedBy: string[];
    /** The directory holding its files. */
    dir: string;
    manifest: RecipeManifest;
    /**
     * Where the files its manifest's `copies` bring in are, for every way a recipe is used:
     *
     * - `root` is a folder holding the copied files AT THEIR REPOSITORY PATHS: the working copy's
     *   root for a linked recipe (the linked folder, which holds `sous.repo.yaml` at its root or in
     *   `.sous/`, the root a release takes repository paths from) or for one of the project's
     *   own recipes (the project root); the `+copies` store entry's folder for an installed recipe.
     * - `recipePath` is the recipe folder's path inside the repository (relative, `/` separators,
     *   `""` for a recipe at the root), which `relativeTo: recipe` patterns and `modifyPath` start
     *   from.
     *
     * Absent for an installed recipe that has no copies entry: its manifest has no `copies`, or its
     * version was released by an older Sous, which recorded none.
     */
    repository?: ActiveRecipeRepository;
}

/** Where an active recipe's copied files are; see `ActiveRecipeBase.repository`. */
export interface ActiveRecipeRepository {
    /** Absolute: the folder holding the copied files at their repository paths. */
    root: string;
    /** The recipe folder's path inside the repository: relative, `/` separators. */
    recipePath: string;
}

/**
 * An `active-recipe` entity (agent addition) for a locked recipe: one reached from the
 * subscriptions switched on on this machine, added by the `recipes.fetch` contributor once its
 * files are on disk. Plain data.
 */
export interface LockedActiveRecipe extends ActiveRecipeBase {
    /** The repository's short name. */
    repo: string;
    /** The repository's identity. */
    identity: string;
    version: string;
    hash: ContentHash;
    source: Exclude<ActiveRecipeSource, "project">;
    /**
     * The versions pinned for one holder alone (ADR 0023, decision 4), each with its own files. Only
     * that holder's includes and answers read them; nothing of theirs reaches the project.
     */
    pins?: ActiveRecipePin[];
    /**
     * Why `repository` is absent though the version may copy files (see `CopiesUnavailable`), for
     * the build's warning; absent when the version has none, or they are here.
     */
    copiesUnavailable?: CopiesUnavailable;
}

/**
 * An `active-recipe` entity for one of the project's own recipes: a recipe the `projectRecipes`
 * paths cover, read live from the working tree by the `recipes.project` contributor on every
 * build. It has no lockfile entry and no store entry; `version` is there only when its manifest
 * names one.
 */
export interface ProjectActiveRecipe extends ActiveRecipeBase {
    /** Always `project`, the reserved repository name the project's own recipes show under. */
    repo: "project";
    /** Always `project`. */
    identity: "project";
    version?: string;
    hash?: ContentHash;
    source: "project";
    /** Where its namespace came from. */
    namespaceFrom: NamespaceSource;
    /** The file that gave its namespace, for `namespace-file` and `package-json`. */
    namespaceFile?: string;
    pins?: undefined;
}

/** An `active-recipe` entity: a locked recipe, or one of the project's own. */
export type ActiveRecipeEntity = LockedActiveRecipe | ProjectActiveRecipe;

/** A version of an active recipe pinned for one holder alone. */
export interface ActiveRecipePin {
    /** The recipe key of the holder. */
    holder: string;
    version: string;
    hash: ContentHash;
    /** The directory holding this version's files. */
    dir: string;
    manifest: RecipeManifest;
    /** Where this version's copied files are; see `ActiveRecipeBase.repository`. */
    repository?: ActiveRecipeRepository;
    /** Why `repository` is absent though this version may copy files; see `LockedActiveRecipe.copiesUnavailable`. */
    copiesUnavailable?: CopiesUnavailable;
}

/** A locked recipe that is not active here, and why (4: one line per skipped recipe). */
export interface SkippedRecipe {
    readonly key: string;
    readonly reason: "subscription-disabled" | "repository-disabled" | "untrusted" | "missing" | "not-reached";
    /** The subscription that switched it off. */
    readonly subscription?: string;
    /** Set when the recipe has no subscription of its own, and `subscription` reaches it only as a dependency. */
    readonly indirect?: true;
    /** The file that set it, when known (`conf.d/610-mac.jsonc`). */
    readonly setBy?: string;
    /** One plain sentence. */
    readonly message: string;
}

/** A recipe of a switched-off subscription that is built anyway, because switched-on recipes depend on it. */
export interface StillBuiltRecipe {
    readonly key: string;
    /** The switched-off subscription that holds it. */
    readonly subscription: string;
    /** The switched-on recipes that depend on it, bytewise. */
    readonly neededBy: readonly string[];
    /** The file that switched the subscription off, when known (`conf.d/520-local.jsonc`). */
    readonly setBy?: string;
    /** One plain sentence: `acme/base is switched off but still built: acme/gadget and acme/widget depend on it.` */
    readonly message: string;
}

/** One file of an active recipe's content. */
export interface RecipeContentFile {
    /** Relative to the recipe, `/`-separated. For inline content, its `path`. */
    readonly path: string;
    /**
     * Absolute: the recipe's folder joined with `path`. For inline content and for a copied file
     * no file exists there; a copied file's bytes are in `source`, and the compiler reads it at this
     * path through `compiler.file-lookup`.
     */
    readonly file: string;
    /**
     * The absolute directory a consumer names the file relative to: the static part of the include
     * pattern that matched it (`skills/**` gives `<recipe>/skills`; a pattern naming one file gives
     * that file's directory).
     */
    readonly base: string;
    /** Set for inline content (`{ $inline, path }`): the content itself, which no file holds. */
    readonly content?: string;
    /** Set for a file a copy brought in (`copies`): the real file whose bytes it has, absolute. */
    readonly source?: string;
    /** Set for a copied file: true when its copy is `verbatim`, so it is written byte for byte, its name unchanged. */
    readonly verbatim?: boolean;
}

/**
 * A `content-kind` entity: a kind of content a recipe's manifest may publish. sous-plugin-recipes
 * registers `skills`, `memories`, `prompts` and `config`; a plugin adds its own, and its
 * contributor responds to the `recipes.contents` entries of that kind.
 *
 * ```ts
 * sous.entities.add("content-kind", { id: "claude-code-plugin", description: "A Claude Code plugin folder." });
 * ```
 */
export interface ContentKindEntity {
    /** The kind's name, as a manifest writes it after `kind:`. */
    id: string;
    /** What content of this kind is, for errors and listings. */
    description: string;
}

/**
 * One entry of the config key `recipes.contents`: one `contents` group of one active recipe held
 * through `subscribes`, its expressions evaluated. The `recipes.manifests` contributor adds them,
 * in recipe-key order then manifest order (law L8, declarations as config).
 *
 * ```jsonc
 * {
 *     "recipe": "acme/widget",
 *     "dir": "/home/me/.sous/store/github.com/acme/recipes/acme/widget/1.2.0",
 *     "kind": "skills",
 *     "include": ["skills/**", { "$inline": "# Hello", "path": "skills/hello/SKILL.md" }],
 *     "exclude": ["skills/private/**"]
 * }
 * ```
 */
export interface RecipeContentsEntry {
    /** The recipe that declared it: `namespace/recipe`. */
    readonly recipe: string;
    /** The recipe's folder, absolute; `include` and `exclude` are relative to it. */
    readonly dir: string;
    readonly kind: ContentKind;
    /** Glob patterns relative to `dir`, or inline content. */
    readonly include: ReadonlyArray<string | InlineContent>;
    readonly exclude?: readonly string[];
}

/** The fields of an active recipe that listing its content reads. */
export type ContentRecipe = Pick<ActiveRecipeEntity, "id" | "kind" | "dir" | "manifest">;

/** One `recipes.contents` entry, its files listed. */
export interface ActiveRecipeContent {
    /** The recipe that declared it: `namespace/recipe`. */
    readonly recipe: string;
    readonly kind: ContentKind;
    readonly entry: RecipeContentsEntry;
    /** Bytewise within each include pattern, in the order of the block's `include` list; a file matched by two patterns is listed once, under the first. */
    readonly files: readonly RecipeContentFile[];
}

/** Reading config values: a built config, or a contributor's builder (its reads are then recorded). */
export type ContentsConfig = { get(path: string): unknown } | { atPath(path: string): { get(): unknown } };

/**
 * Which files recipes publish: a reader of the config key `recipes.contents`. Dot files count,
 * `exclude` patterns are applied, and links whose target is not a file are left out.
 */
export interface RecipesContents {
    /** The `recipes.contents` entries of one kind, in config order. */
    entries(config: ContentsConfig, kind: ContentKind): RecipeContentsEntry[];
    /**
     * One entry's files. Given the config, the files the entry's recipe copies in (`recipes.copies`)
     * whose landing paths match the entry's `include` patterns, and not its `exclude`, are among
     * them at those paths; a copied file replaces the recipe's own file at the same path. Without
     * the config, only the recipe's own files and inline content.
     */
    files(entry: RecipeContentsEntry, config?: ContentsConfig): RecipeContentFile[];
    /**
     * Only the copied files among one entry's files: those the entry's recipe copies in
     * (`recipes.copies`) whose landing paths its `include` patterns match, and not its `exclude`,
     * in the order of the `include` list, bytewise within a pattern. `dot` (`boolean = true`) says
     * whether a pattern matches a dot name, as `files` always does; a reader that lists the
     * recipe's own files with a glob of its own passes the glob's setting, so a copied file is
     * matched by the same rule.
     *
     * ```ts
     * contents.copiedFiles(entry, config, { dot: false });
     * // -> [{ path: "config/b.yaml", file: "<recipe>/config/b.yaml", base: "<recipe>/config", source: "/r/shared/b.yaml", verbatim: false }]
     * ```
     */
    copiedFiles(entry: RecipeContentsEntry, config: ContentsConfig, options?: { readonly dot?: boolean }): RecipeContentFile[];
    /** The entries of one kind, each with its files: `entries` then `files`, copied files included. */
    of(config: ContentsConfig, kind: ContentKind): ActiveRecipeContent[];
}

// =============================================================================================
// Copies: recipes.copies
// =============================================================================================

/**
 * One entry of the config key `recipes.copies`: one entry of an active recipe's manifest `copies`,
 * with what acting on it needs, so nothing reads the manifest again (law L8). The
 * `recipes.manifests` contributor adds one per copy of every active recipe, those held through
 * `depends` too, in recipe-key order then manifest order.
 *
 * ```jsonc
 * {
 *     "recipe": "acme/widget",
 *     "dir": "/home/me/widget-api/recipes/widget",
 *     "repository": { "root": "/home/me/widget-api", "recipePath": "recipes/widget" },
 *     "tracked": true,
 *     "index": 0,
 *     "copy": { "relativeTo": "repo", "include": ["docs/**\/*"], "destination": "skills/w/references", "verbatim": true }
 * }
 * ```
 */
export interface RecipeCopiesEntry {
    /** The recipe: `namespace/recipe`. */
    readonly recipe: string;
    /** The recipe's folder, absolute; landing paths are relative to it. */
    readonly dir: string;
    /** The entity's `repository`; absent when there is none (no copied files can be found). */
    readonly repository?: ActiveRecipeRepository;
    /** The version, when the recipe has one (a project's own recipe may not), for messages. */
    readonly version?: string;
    /**
     * Set for a version pinned for some holders alone (`LockedActiveRecipe.pins`), not the shared
     * one: the holders' recipe keys, bytewise. `dir` is that version's own folder.
     */
    readonly holders?: readonly string[];
    /** True when only files git tracks are taken: a working copy (a linked recipe, a project's own). False for a store entry. */
    readonly tracked: boolean;
    /**
     * Set when `repository` is absent because the store has no copied files for a version that may
     * have some: what `LockedActiveRecipe.copiesUnavailable` says (`host-cannot-fetch` with the
     * host's id, `index-unknown`, `not-downloaded`, `needs-newer-sous`). Absent with no `repository` means an older Sous
     * released the version, recording no copies.
     */
    readonly unavailable?: CopiesUnavailable;
    /** The copy's place in the manifest's `copies`, from 0. */
    readonly index: number;
    /** The copy, as `parseRecipeCopy` checks it. */
    readonly copy: RecipeCopy;
}

/** What listing a set of copies needs, given explicitly (a release works without an active-recipe config). */
export interface CopiesListInput {
    /** Absolute: the folder holding the files at their repository paths. */
    readonly root: string;
    /** The recipe folder's path inside the repository: relative, `/` separators. */
    readonly recipePath: string;
    /**
     * The recipe's own folder, absolute. When given, a copied file landing where the recipe has a
     * file of its own is reported as a collision (the copied file wins).
     */
    readonly recipeDir?: string;
    /** The copies, in manifest order. */
    readonly copies: readonly RecipeCopy[];
    /** The recipe, `namespace/recipe`, for messages. */
    readonly recipe: string;
    /**
     * True: only files git tracks under `root` (every file on disk when `root` is in no git
     * checkout). False: every file on disk (a `+copies` store entry).
     */
    readonly tracked: boolean;
}

/** One file a copy brings into a recipe. */
export interface CopiedFile {
    /** Its path in the repository: relative, `/` separators (`docs/guides/install.md`). */
    readonly repoPath: string;
    /** The real file, absolute, its links resolved. */
    readonly source: string;
    /** Where it lands inside the recipe folder: relative, `/` separators (`skills/w/references/guides/install.md`). */
    readonly path: string;
    /** True when its copy is `verbatim`. */
    readonly verbatim: boolean;
    /** The copy that brought it: its place in the manifest's `copies`, from 0. */
    readonly copy: number;
}

/** One side of a collision: a copied file, or a file of the recipe's own. */
export type CopyCollisionSide =
    | { readonly kind: "copy"; readonly copy: number; readonly repoPath: string }
    | { readonly kind: "recipe"; readonly file: string };

/**
 * Two files at one landing path. The rule: a copied file wins over the recipe's own file; between
 * two copies the one listed later wins; within one copy, the file later in bytewise order of its
 * repository path wins.
 */
export interface CopyCollision {
    /** The landing path inside the recipe. */
    readonly path: string;
    /** The file kept. */
    readonly kept: CopyCollisionSide;
    /** The file it replaces. */
    readonly replaced: CopyCollisionSide;
    /** One plain sentence naming both sources. */
    readonly message: string;
}

/** The files a set of copies brings in. */
export interface CopiesListing {
    /** The files that land, one per landing path (collisions settled), bytewise by `path`. */
    readonly files: readonly CopiedFile[];
    /** Every file the copies' sources match, losers of collisions included, in copy order then bytewise; what the copies hash covers. */
    readonly matched: readonly CopiedFile[];
    /** Every collision, bytewise by `path`. */
    readonly collisions: readonly CopyCollision[];
}

/**
 * What listing the files copy sources match needs: the one walk `list` is built on, which the
 * repository hosts use too when they fetch a version's copied files.
 */
export interface CopySourcesInput {
    /** Absolute: the folder holding the files at their repository paths. */
    readonly root: string;
    /** Repository-relative sources (`copySourceOf` gives one for a manifest's copy), in manifest order. */
    readonly sources: readonly CopySource[];
    /** As `CopiesListInput.tracked`. */
    readonly tracked: boolean;
    /** The recipe, `namespace/recipe`, for messages; absent where it is not known (a host's fetch). */
    readonly recipe?: string;
    /**
     * How a symbolic link among the matched files is treated (and a file reached through a linked
     * folder, or whose real path leaves `root`): `refuse` (the default) throws, as a release and a
     * build do; `leave-out` skips it, as a fetch does, whose hash check then refuses a damaged set.
     */
    readonly links?: "refuse" | "leave-out";
}

/** One file copy sources match, at its repository path. */
export interface CopySourceFile {
    /** Its path in the repository: relative, `/` separators. */
    readonly repoPath: string;
    /** The real file, absolute, its links resolved. */
    readonly source: string;
}

/** The copied files of one version of an active recipe: the shared version, or one pinned for some holders alone. */
export interface CopiesVersionListing {
    /** `namespace/recipe`. */
    readonly recipe: string;
    /** The version's folder, absolute. */
    readonly dir: string;
    readonly version?: string;
    /** Set for a pinned version: its holders, as `RecipeCopiesEntry.holders`. */
    readonly holders?: readonly string[];
    readonly listing: CopiesListing;
}

/** A recipe with its copies, for asking which recipes own a repository path. */
export interface CopiesOwnerCandidate {
    /** `namespace/recipe`. */
    readonly recipe: string;
    /** The recipe folder's path inside the repository. */
    readonly recipePath: string;
    readonly copies: readonly RecipeCopy[];
}

/** A `contents` group's patterns, for asking which copied files no group publishes. */
export interface CopiesContentsPatterns {
    readonly include: ReadonlyArray<string | InlineContent>;
    readonly exclude?: readonly string[];
}

/**
 * Something about a recipe's copies worth telling, as data; the command layer (or the build, as
 * a warning) presents it.
 *
 * - `collision`: two files at one landing path; see `CopyCollision`.
 * - `unmatched`: files of a copy that no `contents` group matches, so they are written nowhere,
 *   though a template of the recipe can still include them. `whole` is true when none of the
 *   copy's files is matched.
 * - `released-without-copies`: an installed recipe whose manifest has `copies`, but whose version
 *   was released by an older Sous, which recorded no copies, so it is built without them.
 *   Reported only when no other reason is known (`RecipeCopiesEntry.unavailable` is absent).
 * - `copies-unavailable`: an installed recipe whose copied files are not on this machine for the
 *   reason `unavailable` gives, so it is built without them.
 *
 * `version` and `holders` name the version, when it has one, and the holders of a pinned version.
 */
export type CopyProblem =
    | { readonly kind: "collision"; readonly recipe: string; readonly version?: string; readonly holders?: readonly string[]; readonly collision: CopyCollision; readonly message: string }
    | { readonly kind: "unmatched"; readonly recipe: string; readonly copy: number; readonly files: readonly string[]; readonly whole: boolean; readonly message: string }
    | { readonly kind: "released-without-copies"; readonly recipe: string; readonly version?: string; readonly holders?: readonly string[]; readonly message: string }
    | {
          readonly kind: "copies-unavailable";
          readonly recipe: string;
          readonly version?: string;
          readonly holders?: readonly string[];
          readonly unavailable: CopiesUnavailable;
          readonly message: string;
      };

/**
 * `recipes.copies`: the one owner of everything about the files a recipe's `copies` bring in.
 * Listing them (only files git tracks in a working copy; never `sous.index.json` at the root,
 * anything under a `.git` folder or a store marker; a symbolic link or a real path leaving the
 * root refused), where each lands, which wins at one path, what the copies hash covers, and which
 * recipes own a repository path. The build, the fetch, the index and the release all use it.
 * It never prints; problems are data.
 *
 * ```ts
 * const copies = services.get("recipes.copies");
 *
 * // Explicitly, as a release does on a working tree or a checked-out tag:
 * const listing = copies.list({ root: repo, recipePath: "recipes/widget", recipeDir, copies: manifest.copies ?? [], recipe: "acme/widget", tracked: true });
 * const hash = await services.get("formats.recipe-hash").hashFiles(copies.hashInput(listing));
 *
 * // From the finished config, for one active recipe (cached for the life of the config):
 * copies.ofRecipe(config, "acme/widget").files;  // [{ repoPath: "docs/install.md", path: "skills/w/references/install.md", ... }]
 * ```
 */
export interface RecipesCopies {
    /**
     * The files of a set of copies under a root: each file's repository path, real path, landing
     * path, `verbatim` and copy; collisions settled and listed. Reads the disk (and git, when
     * `tracked`).
     *
     * @throws ConfigError naming the recipe and the path, when a matched file is a symbolic link or
     *   its real path leaves `root`; what `copySourceOf` and `copyLanding` throw for a copy that is
     *   not valid.
     */
    list(input: CopiesListInput): CopiesListing;
    /**
     * Every file under a root that one of the sources matches, once each, bytewise by repository
     * path: only files git tracks when `tracked` (every file on disk outside a git checkout); never
     * `sous.index.json` at the root, anything under a `.git` folder or a store marker. `list` is
     * built on it; a repository host fetching a version's copied files calls it with
     * `links: "leave-out"`.
     *
     * ```ts
     * copies.listSources({ root: "/r", sources: [{ include: ["docs/**\/*"] }], tracked: true });
     * // -> [{ repoPath: "docs/install.md", source: "/r/docs/install.md" }]
     * ```
     *
     * @throws ConfigError naming the recipe and the path, unless `links` is `leave-out`, when a
     *   matched file is a symbolic link, is reached through a linked folder, or its real path leaves
     *   `root`.
     */
    listSources(input: CopySourcesInput): CopySourceFile[];
    /**
     * The `recipes.copies` entries of a config, in config order; of one recipe when `recipe` is
     * given. A pinned version's entries (`holders`) are among them.
     */
    entries(config: ContentsConfig, recipe?: string): RecipeCopiesEntry[];
    /**
     * `list` for one active recipe's shared version, from its `recipes.copies` entries: cached for
     * the life of the config (one build), and empty, without touching the disk, for a recipe with
     * no copies or no `repository`.
     */
    ofRecipe(config: ContentsConfig, recipe: string): CopiesListing;
    /** `ofRecipe` for the version of a recipe whose folder is `dir`: the shared version, or one pinned for some holders alone. */
    ofVersion(config: ContentsConfig, recipe: string, dir: string): CopiesListing;
    /** `ofRecipe` for every recipe that has copies, by recipe key. */
    ofAll(config: ContentsConfig): ReadonlyMap<string, CopiesListing>;
    /** `ofVersion` for every version with copies, pinned versions included: by recipe key, the shared version first, then by folder. */
    ofVersions(config: ContentsConfig): CopiesVersionListing[];
    /**
     * What the copies hash covers, for `formats.recipe-hash` `hashFiles`: every file the sources
     * match (collision losers too) at its repository path, once each.
     */
    hashInput(listing: CopiesListing): HashedFile[];
    /**
     * Which recipes own a repository path: those whose folder holds it, or one of whose copies'
     * sources match it. Bytewise. A release maps a changed file to recipes with it.
     */
    owners(repoPath: string, recipes: readonly CopiesOwnerCandidate[]): string[];
    /**
     * The files of each copy that no `contents` group matches, as `unmatched` problems: one per
     * copy with any such file.
     */
    unmatched(recipe: string, listing: CopiesListing, contents: readonly CopiesContentsPatterns[]): CopyProblem[];
    /**
     * Every problem with the copies of the config's active recipes: collisions, recipes released
     * without their copies, and (for recipes with `recipes.contents` entries) copied files no entry
     * publishes. A build warns about the first two.
     */
    problems(config: ContentsConfig): CopyProblem[];
}

/** Which recipes are active on this machine. */
export interface RecipesActive {
    /** Every active recipe, in lockfile order. */
    list(): ActiveRecipeEntity[];
    get(key: string): ActiveRecipeEntity | undefined;
    /** Locked recipes that are not active here, and why. */
    skipped(): SkippedRecipe[];
    /**
     * Recipes of switched-off subscriptions that are active anyway, because switched-on recipes
     * depend on them. Optional, so a stand-in may leave it out.
     */
    switchedOffButBuilt?(): StillBuiltRecipe[];
    /**
     * Subscribed recipes the project's own recipes of the same keys replace, each with the notice
     * a build prints. Optional, so a stand-in may leave it out.
     */
    replacedByProject?(): ReplacedRecipe[];
    /** Every active recipe's content of one kind, read from `recipes.contents` (see {@link RecipesContents.of}). */
    contents(kind: ContentKind): ActiveRecipeContent[];
    /** Every variable the active recipes define, with the recipe defining it. */
    variables(): Array<{ readonly recipe: ActiveRecipeEntity; readonly definition: VariableDefinition }>;
}

/**
 * A subscribed recipe the project's own recipe of the same key replaces: it keeps its pin, and is
 * not built while the project's recipe exists.
 */
export interface ReplacedRecipe {
    /** `namespace/recipe`. */
    readonly key: string;
    /** The repository the subscribed recipe comes from. */
    readonly repo: string;
    /** The switched-on subscriptions holding it directly; empty when only other recipes depend on it. */
    readonly subscriptions: readonly string[];
    /**
     * True when every subscription holding it is one sous adds itself (`core`): nothing is said
     * about it then.
     */
    readonly quiet: boolean;
    /** One plain sentence: `Skipped the subscribed acme:tooling/review-helpers: this project's own recipe tooling/review-helpers is used instead.` */
    readonly message: string;
}

// =============================================================================================
// The project's own recipes, and recipes.finder
// =============================================================================================

/** The `projectRecipes` config key, defaults filled in. */
export interface ProjectRecipesSettings {
    /**
     * `string[] = [".sous/recipes/*"]`. The folders holding the project's own recipes, relative to
     * the project root; glob patterns are allowed. A matched folder that is not a recipe is
     * searched for recipe folders beneath it. `[]` turns the project's own recipes off.
     */
    paths: string[];
    /** `string[] = []`. Project recipes not to use: `namespace` or `namespace/recipe` patterns. */
    exclude: string[];
}

/**
 * Where a recipe's namespace came from, in the order they are tried:
 *
 * - `manifest`: its manifest names it;
 * - `namespace-file`: the nearest `sous.namespace.yaml` above the recipe that sets a `name`;
 * - `folder`: the first folder under the path that found it (`.sous/recipes/a/b/review-helpers` gives `a`);
 * - `config-name`: the sous config's `name`;
 * - `package-json`: the nearest `package.json` name, without its npm scope;
 * - `git-origin`: the repository name of the git `origin` remote;
 * - `project-folder`: the project folder's name.
 *
 * Every search stops at the root; every inferred name is kebab-cased.
 */
export type NamespaceSource = "manifest" | "namespace-file" | "folder" | "config-name" | "package-json" | "git-origin" | "project-folder";

/** A namespace worked out for one recipe. */
export interface InferredNamespace {
    readonly namespace: string;
    readonly from: NamespaceSource;
    /** The file that gave it, for `namespace-file` and `package-json`. */
    readonly file?: string;
}

/** One recipe folder a list of paths covers. */
export interface CoveredRecipeFolder {
    /** The recipe's folder, absolute. */
    readonly dir: string;
    /** The static part of the path that found it, absolute (`.sous/recipes` for `.sous/recipes/*`). */
    readonly base: string;
    /** The path that found it, as written. */
    readonly path: string;
}

/** One recipe the finder found. */
export interface FoundRecipe extends CoveredRecipeFolder {
    /** `namespace/recipe`. */
    readonly key: string;
    readonly namespace: string;
    readonly name: string;
    /** Its manifest file. */
    readonly manifestFile: string;
    readonly manifest: RecipeManifest;
    /** The manifest exactly as it was parsed, `x-` keys included. */
    readonly raw: unknown;
    readonly namespaceFrom: NamespaceSource;
    /** The file that gave its namespace, for `namespace-file` and `package-json`. */
    readonly namespaceFile?: string;
}

/** One `sous.namespace.yaml` the finder read. */
export interface FoundNamespaceFile {
    readonly file: string;
    /** The folder holding it. */
    readonly dir: string;
    readonly manifest: NamespaceManifest;
    /**
     * The namespace it describes: its `name`, else its folder's name, kebab-cased; `undefined` when
     * neither leaves a name.
     */
    readonly namespace?: string;
}

/** What to search. */
export interface RecipeFindOptions {
    /** The project or repository root, absolute: paths are relative to it, and every search stops at it. */
    readonly root: string;
    /** Folders or glob patterns, relative to `root`. */
    readonly paths: readonly string[];
    /** The sous config's `name`, when it has one (namespace step 3). */
    readonly configName?: string;
}

/** What to search in a tree: the root is the tree's. */
export type TreeFindOptions = Omit<RecipeFindOptions, "root">;

/** What a search found. */
export interface RecipeFindResult {
    /** Bytewise by key. A key found twice is listed once, from the first folder bytewise. */
    readonly recipes: FoundRecipe[];
    /** Every `sous.namespace.yaml` read on the way, bytewise by file. */
    readonly namespaceFiles: FoundNamespaceFile[];
    /** One plain sentence for each folder that could not be read, and each key found twice. */
    readonly problems: string[];
}

/**
 * `recipes.finder`: the one place recipe paths are expanded and namespaces inferred. The
 * `recipes.project` contributor, linked checkouts and authoring all use it.
 *
 * ```ts
 * const found = await ctx.services.get("recipes.finder").find({ root, paths: [".sous/recipes/*"], configName: "Acme Widget" });
 * // found.recipes[0] -> { key: "tooling/review-helpers", namespaceFrom: "folder", dir: "/p/.sous/recipes/tooling/review-helpers", ... }
 * ```
 */
export interface RecipesFinder {
    /** Every recipe folder the paths cover, bytewise by folder; a folder covered twice is listed once. */
    expand(root: string, paths: readonly string[]): Promise<CoveredRecipeFolder[]>;
    /** A recipe's namespace: the one its manifest names, else the first the inference order gives. */
    namespaceOf(folder: CoveredRecipeFolder, manifest: RecipeManifest, options: Pick<RecipeFindOptions, "root" | "configName">): Promise<InferredNamespace>;
    /** Every recipe the paths cover, each with its namespace and where it came from. */
    find(options: RecipeFindOptions): Promise<RecipeFindResult>;
    /**
     * The same, in any tree: a working tree, or a repository at a tag read from the git object
     * store. Paths are relative to the tree's root, and every search stops at it.
     */
    findIn(reader: TreeReader, options: TreeFindOptions): Promise<RecipeFindResult>;
}

/**
 * The config key `recipes.repository` (law L8): the project's own `sous.repo.yaml`, when it has one,
 * added by the `recipes.project` contributor.
 */
export interface ProjectRepositoryDeclaration {
    readonly file: string;
    readonly manifest: RepoManifest;
}

/**
 * One entry of the config key `recipes.namespaces` (law L8): a `sous.namespace.yaml` in the project,
 * added by the `recipes.project` contributor.
 */
export interface ProjectNamespaceDeclaration {
    readonly file: string;
    /** The folder holding it. */
    readonly dir: string;
    readonly name?: string;
    readonly description?: string;
}

// =============================================================================================
// recipes.trust
// =============================================================================================

/** A repository a recipe needs that the project does not trust yet. */
export interface MissingRepo {
    readonly name: string;
    readonly url?: string;
    readonly identity?: string;
    readonly provider?: string;
    readonly requiredBy: ReadonlyArray<{ readonly ref: string; readonly requestedBy: string }>;
}

/** How to confirm trust. */
export interface ConfirmTrustOptions {
    /** `--yes`: trust without asking. */
    yes?: boolean;
    dryRun?: boolean;
    /** The managed files trust is written to: the project's (the default) or an override folder's. */
    managed?: ConfdManaged;
}

/** What confirming trust did. */
export interface ConfirmTrustResult {
    readonly accepted: MissingRepo[];
    /** Names written to `conf.d/500-repos.jsonc`. */
    readonly added: string[];
    /** Repositories with no URL to trust. */
    readonly needUrl: string[];
}

/** Where trust questions go: the chain's own (`ctx` fits). */
export interface ChainIo {
    readonly prompter: Prompter;
    readonly reporter: Reporter;
}

/** Trust: which repositories the project accepts recipes from; nothing inside an untrusted one runs. */
export interface RecipesTrust {
    /** Every trusted, enabled repository, by short name. */
    trusted(): Record<string, RepoEntry>;
    /** Whether a repository (by short name, URL or identity) is trusted. */
    isTrusted(repository: string): boolean;
    /** The short name a URL or identity is trusted under. */
    nameOf(repository: string): string | undefined;
    /** Asks (or, with `yes`, does not ask) to trust repositories, then adds them; asks through `io`. */
    confirm(missing: readonly MissingRepo[], options: ConfirmTrustOptions, io: ChainIo): Promise<ConfirmTrustResult>;
    /**
     * Only the question of `confirm`: asks (or, with `yes` or `dryRun`, does not ask) through `io`,
     * and throws when trust is declined or cannot be asked. Writes nothing, so a command can trust
     * in memory (a "what if" config) until everything else has passed, then `record`.
     */
    decide(missing: readonly MissingRepo[], options: ConfirmTrustOptions, io: ChainIo): Promise<void>;
    /** Only the writing of `confirm`: adds each repository to `conf.d/500-repos.jsonc`; one with no URL is named in `needUrl`. */
    record(missing: readonly MissingRepo[], options?: { dryRun?: boolean; managed?: ConfdManaged }): Promise<{ added: string[]; needUrl: string[] }>;
}

// =============================================================================================
// recipes.resolver and recipes.lock
// =============================================================================================

/** One recipe or namespace to resolve. */
export interface RecipeRequest {
    ref: NamedRef;
    range?: string;
    prerelease?: boolean;
    /** `project`, or the key of the recipe asking. */
    requestedBy: string;
    kind?: DependencyKind;
}

/** One recipe resolved to a version. */
export interface ResolvedRecipe {
    readonly key: string;
    readonly namespace: string;
    readonly name: string;
    readonly repo: string;
    readonly identity: string;
    readonly version: string;
    readonly hash: ContentHash;
    readonly tag: string;
    readonly path: string;
    readonly kind: DependencyKind;
    readonly requestedBy: string[];
    /** Each holder's range, and how it holds the recipe (`subscribes` when left out). */
    readonly ranges: ReadonlyArray<{ readonly range: string; readonly requestedBy: string; readonly kind?: DependencyKind }>;
    readonly prerelease: boolean;
    readonly dependencies?: Record<string, IndexDependency>;
    readonly variables?: VariableDefinition[];
    readonly declares?: { readonly depends: string[]; readonly subscribes: string[] };
    /**
     * The versions pinned for one holder alone (ADR 0023, decision 4): a holder that reaches the
     * recipe through `depends` and whose range does not allow `version`. Every other holder uses
     * `version`. Absent or empty when every holder does.
     */
    readonly pins?: readonly ResolvedPin[];
}

/** A version of a resolved recipe pinned for one holder alone. */
export interface ResolvedPin {
    /** The recipe key of the holder. */
    readonly holder: string;
    readonly version: string;
    readonly hash: ContentHash;
    readonly tag: string;
    readonly dependencies?: Record<string, IndexDependency>;
    readonly variables?: VariableDefinition[];
    readonly declares?: { readonly depends: string[]; readonly subscribes: string[] };
}

/** How to resolve. */
export interface ResolveOptions {
    /** Lets prereleases match. */
    prerelease?: boolean;
    /** Versions to keep where they still satisfy every range, by key (holding the lock). */
    keep?: Readonly<Record<string, string>>;
    /** Versions pinned for one holder alone to keep while that holder's range allows them, by key, then by holder. */
    keepPins?: Readonly<Record<string, Readonly<Record<string, string>>>>;
    /** Indexes to use instead of the cached ones (a "what if" plan). */
    indexes?: ReadonlyMap<string, IndexFile>;
    /** Checks upstream for newer indexes first. */
    latest?: boolean;
    /**
     * Says nothing when upstream cannot be read and a cached index answers instead. A check for
     * newer versions is quiet; resolving what to lock warns.
     */
    quiet?: boolean;
    /**
     * `boolean = false`. Downloads into this machine's recipe store every resolved recipe whose
     * manifest could not be read (its files are not here, and its index does not record what it
     * depends on), then resolves again, until every manifest is read or nothing more can be
     * downloaded. The result's `downloaded` lists what was downloaded; a recipe still in
     * `unreadable` could not be, and `downloadFailures` says why.
     */
    download?: boolean;
    /**
     * Where this run's requirement switches are read (`skipsSousVersionChecks`): the calling chain's
     * `ctx`, or a `ConfigBuilder` while the config is built. While `--skip-sous-version-checks` or
     * `SOUS_SKIP_SOUS_VERSION_CHECKS` is on, a version's `requires.sous` never holds it back. Every
     * caller that has a `ctx` passes it; when absent, only the environment is read, so the flag
     * goes unseen.
     */
    checks?: CheckSwitchSource;
}

/** What a resolve found. */
export interface ResolveResult {
    readonly resolved: ResolvedRecipe[];
    readonly missingRepos: MissingRepo[];
    /** Recipe keys whose manifests could not be read. */
    readonly unreadable: string[];
    /** Dependency cycles, each as the keys around it. */
    readonly cycles: string[][];
    /**
     * With `download`: the recipes downloaded into the store to read their manifests, labelled as
     * a restore labels them (`namespace/recipe`, or `namespace/recipe version 1.0.0 for <holder>`).
     * The next `recipes.lock` restore reports them as restored.
     */
    readonly downloaded?: string[];
    /** With `download`: why each recipe still in `unreadable` could not be downloaded. */
    readonly downloadFailures?: ReadonlyArray<{ readonly key: string; readonly reason: string }>;
    /**
     * The recipes for which a newer version in range was left out because this Sous cannot use it,
     * each with the version taken instead, by key. Absent or empty when none was. The command
     * layer prints each one's `message`.
     */
    readonly heldBack?: readonly HeldBackVersion[];
    /**
     * Every version the indexes this resolve read publish in a form this Sous cannot read, so the
     * index left it out, by repository, key and version. Absent or empty when there is none.
     */
    readonly leftOut?: readonly LeftOutVersion[];
}

/**
 * Why this Sous cannot use one published version of a recipe:
 *
 * - `requires-sous`: its manifest's `requires.sous` (`range`) excludes the running Sous;
 * - `manifest-format`: its manifest is in a newer Recipe Manifest Format Version (`found`) than
 *   this Sous reads;
 * - `unreadable-entry`: its index entry, or its manifest, cannot be read at all, so no reason is known.
 */
export type UnusableReason =
    | { readonly kind: "requires-sous"; readonly range: string }
    | { readonly kind: "manifest-format"; readonly found: number }
    | { readonly kind: "unreadable-entry" };

/** A newer version in range that a resolve left out, and the version it took instead. */
export interface HeldBackVersion {
    /** `namespace/recipe`. */
    readonly key: string;
    /** The repository's short name. */
    readonly repo: string;
    /** The newest version in range that this Sous cannot use. */
    readonly version: string;
    readonly reason: UnusableReason;
    /** The version taken instead. */
    readonly using: string;
    /** The Recipe Manifest Format Version of the version taken instead. */
    readonly usingFormat: number;
    /** The running Sous's version. */
    readonly sousVersion: string;
    /**
     * The sentence a command prints for it, in the maintainer's wording:
     * `tooling/lint 1.4.0 requires Sous >=1.9.0; using tooling/lint 1.3.2, instead. Run "sous upgrade" to use tooling/lint 1.4.0.`
     */
    readonly message: string;
}

/** What stops a command because the lockfile pins a version this Sous cannot use. */
export interface PinnedUnusableFacts {
    /** `namespace/recipe`. */
    readonly key: string;
    /** The pinned version. */
    readonly version: string;
    readonly reason: UnusableReason;
    /** The running Sous's version. */
    readonly sousVersion: string;
    /** Where the format version was read, when it was read from a file: the manifest's path. */
    readonly file?: string;
}

/** Which command a pinned version this Sous cannot use stops: a build, or `sous update`. */
export type PinnedUnusablePurpose = "build" | "update";

/**
 * What the error carries that stops a command because the lockfile pins a version this Sous cannot
 * use. `recipes.resolver` (`resolve`, `resolveSubscriptions`), `recipes.lock` (`restore`) and the
 * config build throw it; its message and details are the full message of the maintainer's wording.
 * A caller that turns their other errors into a printed problem lets this one through, recognized by
 * `pinned`, since it must stop the command. Two of its classes are also a `SousRequirementError`
 * (an unmet `requires.sous`) or a `NeedsNewerSousError` (a newer Recipe Manifest Format); the third,
 * an index entry or store entry this Sous cannot read at all, is a `ConfigError`.
 */
export interface PinnedUnusableStop {
    readonly pinned: PinnedUnusableFacts;
    readonly purpose: PinnedUnusablePurpose;
}

/** One version an index publishes in a form this Sous cannot read, so reading the index left it out. */
export interface LeftOutVersion {
    /** The repository's short name. */
    readonly repo: string;
    /** `namespace/recipe`. */
    readonly key: string;
    readonly version: string;
}

// ---------------------------------------------------------------------------------------------
// recipes.versions
// ---------------------------------------------------------------------------------------------

/** A version setting a subscription, `versions` or repository entry may hold. */
export type VersionSettingField = "alwaysPull" | "range" | "prerelease";

/**
 * Where the value of a version setting in effect came from:
 *
 * - `recipe`, `namespace`: the entry for the recipe's own key or its namespace, a subscription
 *   entry (`entry: "subscription"`) or a `versions` entry (`entry: "versions"`);
 * - `holder`: a recipe that brings it in (`key`) and always pulls, because of `via`;
 * - `repository`: its repository's entry under `repos`;
 * - `default`: no setting applies.
 */
export type VersionSettingSource =
    | { readonly level: "recipe" | "namespace"; readonly key: string; readonly entry: "subscription" | "versions" }
    | { readonly level: "holder"; readonly key: string; readonly via: VersionSettingSource }
    | { readonly level: "repository"; readonly key: string }
    | { readonly level: "default" };

/** A version setting in effect, and where it came from. */
export interface EffectiveVersionSetting<T> {
    readonly value: T;
    readonly source: VersionSettingSource;
}

/** A key whose subscription entry and `versions` entry set one field differently; the subscription entry wins. */
export interface VersionSettingDisagreement {
    readonly key: string;
    readonly field: VersionSettingField;
    readonly subscription: unknown;
    readonly versions: unknown;
}

/** What a question about one recipe may also need. */
export interface VersionSettingOptions {
    /** The lockfile whose holder lists say what brings each recipe in. Default: the project's lockfile. */
    readonly lockfile?: Pick<Lockfile, "recipes">;
    /** The recipe's repository, when the lockfile does not pin it. */
    readonly repo?: string;
}

/**
 * `recipes.versions`: the version settings in effect for any recipe key, and where each came from.
 * The build, the resolver, `sous get` and the list commands all ask it, so they never disagree.
 *
 * ```ts
 * const versions = ctx.services.get("recipes.versions");
 *
 * versions.shouldAlwaysPull("workflow/task-files");          // true when the namespace 'workflow' always pulls
 * versions.alwaysPull("workflow/task-files").source;         // { level: "namespace", key: "workflow", entry: "subscription" }
 * versions.range("workflow/task-files", { repo: "the-pantry" }).value; // "^1.2.0"
 * ```
 */
export interface RecipesVersions {
    /** The always-pull setting in effect, by the order of ADR 0049, decision 9. */
    alwaysPull(key: string, options?: VersionSettingOptions): EffectiveVersionSetting<boolean>;
    /** Whether a build may move the recipe to the newest version in range: `alwaysPull(key).value`. */
    shouldAlwaysPull(key: string, options?: VersionSettingOptions): boolean;
    /** The project's range in effect (`*` by default); the ranges of the recipes that bring it in apply on top. */
    range(key: string, options?: VersionSettingOptions): EffectiveVersionSetting<string>;
    /** Whether prerelease versions take part. */
    prerelease(key: string): EffectiveVersionSetting<boolean>;
    /** Every key whose subscription entry and `versions` entry disagree. */
    disagreements(): VersionSettingDisagreement[];
    /** Where a setting came from, as a noun phrase: `the subscription to the namespace 'workflow'`. */
    describeSource(source: VersionSettingSource): string;
}

/** Resolving subscriptions to versions, and keeping only what is reachable. */
export interface RecipesResolver {
    /** Resolves requests and everything they depend on. */
    resolve(requests: readonly RecipeRequest[], options?: ResolveOptions): Promise<ResolveResult>;
    /** Resolves every subscription in the config, and what the project's own recipes need from other repositories. */
    resolveSubscriptions(options?: ResolveOptions): Promise<ResolveResult>;
    /** The request one configured subscription makes, by its key; throws when the key cannot be read. */
    subscriptionRequest(key: string): RecipeRequest;
    /**
     * The requests the project's own recipes make of other repositories: one per `depends` or
     * `subscribes` entry that names no recipe of the project's own, requested by the project
     * recipe's key. `resolveSubscriptions` resolves them too. Optional, so a stand-in may leave it out.
     */
    projectRequests?(): RecipeRequest[];
    /** The lockfile keys reachable from the subscriptions switched on here and the project's own recipes. */
    reachable(lockfile: Lockfile): string[];
}

/** One change between two lockfiles. */
export interface LockChange {
    readonly key: string;
    readonly from?: string;
    readonly to?: string;
    /** Set when the change is to the version pinned for this holder alone (ADR 0023, decision 4). */
    readonly holder?: string;
}

/**
 * A pinned recipe whose version stayed while what holds it changed: who requests it
 * (`requestedBy`), or whether it is pinned as a subscription or as a dependency (`kind`).
 */
export interface LockEntryChange {
    readonly key: string;
    /** The version pinned, before and after. */
    readonly version: string;
    /** Who requested it before and after, when that changed. */
    readonly requestedBy?: { readonly from: readonly string[]; readonly to: readonly string[] };
    /** Why it is pinned, before and after, when that changed. */
    readonly kind?: { readonly from: DependencyKind; readonly to: DependencyKind };
}

/** What changed between two lockfiles. */
export interface LockDiff {
    readonly added: LockChange[];
    readonly removed: LockChange[];
    readonly updated: LockChange[];
    /** Recipes whose version stayed, while who requests them or why they are pinned changed. */
    readonly changed: LockEntryChange[];
    readonly reposAdded: string[];
    readonly reposRemoved: string[];
    readonly unchanged: boolean;
}

/** What restoring the store from the lockfile did. */
export interface RestoreReport {
    readonly restored: string[];
    readonly alreadyPresent: string[];
    readonly failed: ReadonlyArray<{ readonly key: string; readonly reason: string }>;
}

/**
 * A recipe the lockfile pins that its repository retired: it still builds at the pinned version,
 * and gets no more updates.
 */
export interface RetiredRecipe {
    /** `namespace/recipe`. */
    readonly key: string;
    /** The short name of the repository that retired it. */
    readonly repo: string;
    /** The version the lockfile pins. */
    readonly version: string;
    /** Who holds it: `project` for one of the project's subscriptions, else the recipes that depend on it. */
    readonly requestedBy: readonly string[];
    /** The project's switched-on subscription that names it directly, when there is one. */
    readonly subscription?: string;
    /** The recipes its repository offers in its place, in the order the repository lists them. */
    readonly replacements: readonly RetiredReplacement[];
}

/** One recipe offered in place of a retired one. */
export interface RetiredReplacement {
    /** `namespace/recipe`. */
    readonly key: string;
    /**
     * What to subscribe with: `<repository>:<namespace>/<recipe>` when this project has added the
     * repository publishing it, else the locator the retiring repository wrote.
     */
    readonly ref: string;
    /** The short name this project gives the repository publishing it; absent when the project has not added it. */
    readonly repo?: string;
    /** The identity of the repository publishing it (`github.com/acme/recipes`). */
    readonly identity: string;
}

/**
 * A recipe or namespace that a recipe this project holds through a subscription or `subscribes`
 * recommends, and that the project neither subscribes to, holds, nor declined (ADR 0044).
 */
export interface OutstandingRecommendation {
    /** The recommended recipe (`namespace/recipe`) or whole namespace (`namespace`), as `declinedRecommendations` records it. */
    readonly target: string;
    /**
     * What to subscribe with: `<repository>:<target>` when this project has added the repository
     * publishing it, else the locator the recommending recipe wrote.
     */
    readonly ref: string;
    /** The recipe that recommends it, `namespace/recipe`. */
    readonly recommendedBy: string;
    /** Why, as the recommending recipe wrote it, with control characters and escapes removed and shortened to the reason cap. */
    readonly reason?: string;
    /** The short name this project gives the repository publishing it; absent when the project has not added it. */
    readonly repo?: string;
    /** The identity of the repository publishing it (`github.com/acme/recipes`). */
    readonly identity: string;
    /** In an update plan: true when the recommending recipe's pinned version did not recommend it. */
    readonly new?: boolean;
}

/** What a command did with the recommendations it offered. */
export interface RecommendationOutcome {
    /** Subscribed to, each as the project's own subscription. */
    readonly accepted: readonly OutstandingRecommendation[];
    /** Declined, and recorded under `declinedRecommendations`. */
    readonly declined: readonly OutstandingRecommendation[];
    /** Neither: no terminal to ask in and no switch answering them, or a dry run. */
    readonly pending: readonly OutstandingRecommendation[];
    /** Accepted, but the subscription failed, each with why. */
    readonly failed: ReadonlyArray<OutstandingRecommendation & { readonly problem: string }>;
}

/** Inputs that answer recommendations ahead of time (`--accept-recommendations`, `--decline-recommendations`). */
export interface RecommendationFlags {
    /** Subscribes to every recommendation offered, without asking. */
    acceptRecommendations?: boolean;
    /** Declines every recommendation offered, without asking. */
    declineRecommendations?: boolean;
}

/** How `recipes.lock` writes. */
export interface LockWriteOptions {
    /** Says what would change, and writes nothing. */
    dryRun?: boolean;
    /**
     * Subscription keys and repository names the caller has just written to an override file,
     * which the config does not show yet: their pins go to the override lockfile. Everything the
     * config already shows is placed by the layers that set it.
     */
    heldByOverrides?: { subscriptions?: readonly string[]; repos?: readonly string[] };
}

/**
 * The lockfile: read, write, diff, restore. Works out a missing identity after parsing. Reads see
 * the project lockfile and the override lockfile as one; writes split them.
 */
export interface RecipesLock {
    /** The project lockfile, `.sous/sous.lock.json`. */
    path(): string;
    /**
     * The override lockfile, which pins the subscriptions and repositories only override files set:
     * `$SOUS_HOME/overrides/locks/<hash of the project root>.lock.json`, one per project root.
     */
    overridePath(): string;
    /** The lockfile every reader sees: the project lockfile and the override lockfile as one, or an empty one when there is neither. */
    read(): Lockfile;
    /**
     * Writes it in its one stable form, split between the project lockfile and the override
     * lockfile (removed once it pins nothing); returns what changed.
     */
    write(lockfile: Lockfile, options?: LockWriteOptions): Promise<LockDiff>;
    /**
     * Whether the project lockfile and the override lockfile each hold what the config says they
     * should; false once an override file adds or drops a subscription or a repository with no
     * write since, which the next `sous build` repairs by writing the lockfile again.
     */
    inPlace(): boolean;
    /** What changed between two lockfiles. */
    diff(before: Lockfile, after: Lockfile): LockDiff;
    /** The lockfile resolved recipes make, keeping entries for switched-off subscriptions. */
    fromResolved(resolved: readonly ResolvedRecipe[], previous?: Lockfile): Lockfile;
    /**
     * The same lockfile, with the hash of the cached index filled in for each trusted repository
     * whose entry lacks one; the same object when there is nothing to fill in.
     */
    withIndexHashes(lockfile: Lockfile): Lockfile;
    /** Downloads every pinned recipe missing from the store. */
    restore(options?: { keys?: readonly string[]; signal?: AbortSignal }): Promise<RestoreReport>;
    /**
     * The pinned recipes whose repository retired them, as the cached indexes say; nothing is read
     * upstream. `keys` limits it to those recipes (default: every pinned recipe).
     */
    retired(lockfile?: Lockfile, keys?: readonly string[]): RetiredRecipe[];
    /** One pinned recipe. */
    get(key: string): LockedRecipe | undefined;
    /**
     * The versions a resolve holds while every range allows them (`ResolveOptions.keep` and
     * `keepPins`): every locked version but those of the keys in `except`.
     */
    held(lockfile: Lockfile, except?: Iterable<string>): Pick<ResolveOptions, "keep" | "keepPins">;
    /** Whether the project has a lockfile on disk yet. */
    exists(): boolean;
    /**
     * The version of sous whose migrations the project last ran (`migratedVersion`), or undefined
     * when the lockfile does not record one. Only the migrations plugin decides what it means.
     */
    migratedVersion(): string | undefined;
    /** Records the version of sous whose migrations the project last ran, keeping everything else. */
    setMigratedVersion(version: string, options?: { dryRun?: boolean }): Promise<void>;
}

// =============================================================================================
// recipes.store and recipes.index-cache
// =============================================================================================

/** One recipe version in the store. */
export interface StoreKey {
    identity: string;
    namespace: string;
    name: string;
    version: string;
}

/** A recipe version found in the store. */
export interface StoreHit {
    readonly dir: string;
    readonly entry: StoreEntry;
    /**
     * Set when the entry's marker is in a newer format version than this Sous reads: why it cannot be
     * read, naming the marker file and both format versions. Its files may then be used, read-only,
     * only when `entry.hash` (the hash of the files as they are now) matches the hash the lockfile
     * pins; the rest of `entry` is worked out from the key and the files, never from the marker.
     */
    readonly newerMarker?: NeedsNewerSousError;
}

/** How to collect garbage. */
export interface StoreGcOptions {
    /** Default: `store.maxBytes`. */
    maxBytes?: number;
    /** Never evicts these. Default: every pinned recipe of this project. */
    keep?: readonly StoreKey[];
    dryRun?: boolean;
}

/** What a collection did. */
export interface StoreGcReport {
    readonly evicted: StoreEntry[];
    readonly kept: StoreEntry[];
    readonly bytesBefore: number;
    readonly bytesAfter: number;
    readonly dryRun: boolean;
    /** The work directories an interrupted download left in the store root, removed (or, in a dry run, to be removed). */
    readonly abandoned?: readonly string[];
}

/** The machine-wide recipe store. */
export interface RecipesStore {
    readonly root: string;
    entryDir(key: StoreKey): string;
    /** Copies a fetched recipe in, checking its hash. */
    put(key: StoreKey, sourceDir: string, expectedHash?: ContentHash): Promise<StoreEntry>;
    get(key: StoreKey): Promise<StoreHit | undefined>;
    has(key: StoreKey): Promise<boolean>;
    remove(key: StoreKey): Promise<void>;
    list(): Promise<StoreEntry[]>;
    gc(options?: StoreGcOptions): Promise<StoreGcReport>;
}

/** Where an index came from. */
export type IndexSource = "cache" | "network" | "stale" | "link";

/** What sous knows about a cached index. */
export interface IndexMeta {
    readonly url: string;
    readonly identity: string;
    readonly fetchedAt: string;
    readonly lastCheckedAt: string;
    readonly etag?: string;
    /** The sha256 of the cached file's text: the index file exactly as the repository served it, or the stable JSON of an index it embeds or that its tags make. */
    readonly hash: ContentHash;
    /** The read strategy that worked. */
    readonly strategy?: string;
    /**
     * Where the cached copy came from, relative to the repository root: the manifest that embeds it
     * (`sous.repo.yaml`, `.sous/sous.repo.yaml`), an index file (`sous.index.json`), or `tags`.
     * `etag` belongs to that file, so it is sent only when that file is read again.
     */
    readonly readFrom?: string;
}

/** An index, with where it came from. */
export interface CachedIndex {
    readonly repo: string;
    readonly index: IndexFile;
    readonly source: IndexSource;
    readonly meta?: IndexMeta;
    /** Why upstream could not be read, when `source` is `stale`. */
    readonly problem?: string;
}

/** How to get an index. */
export interface GetIndexOptions {
    /** Checks upstream even when the cache is fresh (`--latest`). */
    latest?: boolean;
    /** Never goes upstream (`--installed`). */
    offline?: boolean;
    signal?: AbortSignal;
}

/** A failed read, listing each attempt. */
export interface IndexReadFailure {
    readonly repo: string;
    readonly attempts: ReadonlyArray<{ readonly strategy: string; readonly reason: string }>;
    readonly fixes: readonly string[];
}

/** One repository to read an index of: the project's short name (or the identity), its URL and identity. */
export interface IndexUpstreamTarget {
    readonly name: string;
    readonly url: string;
    readonly identity: string;
    /** The `repository-host` entity id, when the entry names one. */
    readonly provider?: string;
}

/**
 * Why git could not clone a recipe from one URL:
 *
 * - `git-missing`: git is not installed, or not on `PATH`.
 * - `credentials`: the host refused git, or git had no way to sign in (no credential helper, no SSH key, an
 *   unknown SSH host key).
 * - `network`: git could not reach the host.
 * - `timeout`: git did not finish in time.
 * - `missing-tag`: the host has no such tag (it was released but never pushed, or deleted).
 * - `other`: anything else; git's own words say what.
 */
export type RecipeDownloadProblem = "git-missing" | "credentials" | "network" | "timeout" | "missing-tag" | "other";

/** One clone URL a recipe download tried, and why it failed. */
export interface RecipeDownloadAttempt {
    readonly url: string;
    /** The host the URL names, when it names one (`gitlab.com`). */
    readonly host: string | undefined;
    readonly problem: RecipeDownloadProblem;
    /** What git said, in a line: `could not read Username for 'https://gitlab.com': terminal prompts disabled`. */
    readonly reason: string;
}

/** One pinned recipe to put in the store. */
export interface EnsureInStoreTarget {
    /** `namespace/recipe`. */
    readonly key: string;
    /** What the lockfile pins. */
    readonly entry: LockedRecipe;
    /** The project's short name for the repository. */
    readonly repo: string;
    readonly url: string;
    readonly identity: string;
    readonly provider?: string;
}

/** What {@link RecipesIndexCache.ensureInStore} needs besides the cache. */
export interface EnsureInStoreOptions {
    readonly store: RecipesStore;
    readonly hosts: readonly RepositoryHostEntity[];
    readonly context: RepositoryHostContext;
    /** `store.freshnessSeconds`. */
    readonly freshnessSeconds?: number;
}

/** Where a pinned recipe is in the store. */
export interface EnsuredRecipe {
    readonly entry: StoreEntry;
    /** The directory holding its files. */
    readonly dir: string;
    /** Whether this call downloaded anything: its files, or the files it copies from its repository. */
    readonly downloaded: boolean;
    /**
     * The files the version copies from its repository (its index entry's `copies`), in their own
     * store entry (`<version>+copies`). Absent when the version has none, or they are not here
     * (`copiesUnavailable` says why, when it matters).
     */
    readonly copies?: EnsuredCopies;
    /** Why the version's copied files are not here, when it may have some; the build goes on without them. */
    readonly copiesUnavailable?: CopiesUnavailable;
}

/** Where a pinned version's copied files are in the store. */
export interface EnsuredCopies {
    /** The `+copies` entry's directory: the files at their repository paths. */
    readonly dir: string;
    /** The recipe folder's path inside its repository, from the index's recipe entry. */
    readonly recipePath: string;
    /** Whether this call downloaded them. */
    readonly downloaded: boolean;
}

/**
 * Why a pinned version's copied files are not here, as data for the caller to report:
 *
 * - `host-cannot-fetch`: the version's index entry records copies, but no repository host reads its
 *   repository, or the one that does has no `fetchCopiedFiles` (a host plugin older than Sous 1.8.0).
 *   `host` is the host's id, when there is one.
 * - `index-unknown`: no index on this machine lists the version and none could be read, so whether
 *   it copies files is unknown, and the store holds none for it.
 * - `not-downloaded`: the index records copies, they are not in the store, and the command
 *   downloads nothing (one that reads no recipe files, such as `sous repo list`).
 * - `needs-newer-sous`: the version's manifest has copies this Sous cannot read whole (written for
 *   a newer Sous), and its index records none: an index built from tags leaves them out, since the
 *   files this Sous would download are fewer than the ones the tag's copies hash covers.
 */
export type CopiesUnavailable =
    | { readonly reason: "host-cannot-fetch"; readonly host?: string }
    | { readonly reason: "index-unknown" }
    | { readonly reason: "not-downloaded" }
    | { readonly reason: "needs-newer-sous" };

/**
 * Cached repository indexes, and when to look upstream. Each config has its own, which reads the
 * repositories that config trusts; every one shares the one cache on disk. Not usable while the
 * config is built.
 */
export interface RecipesIndexCache {
    /**
     * Reads a repository's index upstream right now, writing nothing to the cache. Throws when upstream cannot be read.
     * Works for a repository this project does not trust, which `get` does not.
     */
    fetchUpstream(target: IndexUpstreamTarget, options?: { signal?: AbortSignal }): Promise<IndexFile>;
    /**
     * Makes sure one pinned recipe version is in the store: the copy already there when its hash matches the
     * locked one, else a download of exactly that version at its tag. Throws when the version cannot be fetched.
     */
    ensureInStore(target: EnsureInStoreTarget, options: EnsureInStoreOptions): Promise<EnsuredRecipe>;
    /** The index of a trusted repository, by short name. Throws a `SousError` built from an `IndexReadFailure`. */
    get(repo: string, options?: GetIndexOptions): Promise<CachedIndex>;
    /** The indexes of every trusted, enabled repository; failures listed, not thrown. */
    getAll(options?: GetIndexOptions): Promise<{ indexes: CachedIndex[]; failed: IndexReadFailure[] }>;
    /** The cached index, never going upstream. */
    cached(repo: string): CachedIndex | undefined;
    /** Whether the cached index is still fresh (`store.freshnessSeconds`, `alwaysPull`). */
    isFresh(repo: string): boolean;
    meta(repo: string): IndexMeta | undefined;
    /**
     * Whether falling back to a repository's cached copy still has to be reported in this command:
     * `true` the first time it is asked for a repository, `false` after, so it is reported once.
     */
    firstStaleNotice(repo: string): boolean;
    /** Forgets a cached index. */
    forget(repo: string): Promise<void>;
    /**
     * Whether the calling code runs in a dry run: inside an intent run with `dryRun: true`, or in a config
     * built for a command line that asks for one (`RunPlan.dryRun`); a run beside it is not. While it is, the cache reads
     * upstream exactly when it otherwise would, keeps what it read in memory instead of on disk (every
     * later read in the run sees it), and recipe downloads go to {@link dryRunDirectory} instead of
     * the store. Nothing on this machine is written.
     */
    inDryRun(): boolean;
    /**
     * The temporary directory the dry run under way downloads recipes to, made on first use and
     * removed when the dry run ends (at the latest when the process exits, even after a failure);
     * `undefined` outside a dry run.
     */
    dryRunDirectory(): string | undefined;
}

// =============================================================================================
// recipes.links and recipes.declarations
// =============================================================================================

/** Where a link is kept. */
export type LinkScope = "project" | "global";

/** A link in force. */
export interface ResolvedLink {
    readonly repo: string;
    readonly path: string;
    readonly origin: LinkOrigin;
    readonly linkedAt: string;
    readonly scope: LinkScope;
}

/** Links: the project and machine-wide links maps. A project link wins over a global one. */
export interface RecipesLinks {
    /** Every link in force, by repository short name. */
    all(): Record<string, ResolvedLink>;
    get(repo: string): ResolvedLink | undefined;
    /** The links map file of a scope. */
    path(scope: LinkScope): string;
    /** Records a link. */
    set(repo: string, link: { path: string; origin: LinkOrigin }, scope: LinkScope, options?: { dryRun?: boolean }): Promise<ResolvedLink>;
    /** Forgets a link; returns the one removed. */
    remove(repo: string, scope: LinkScope, options?: { dryRun?: boolean }): Promise<ResolvedLink | undefined>;
}

/** One `depends` or `subscribes` entry. */
export interface DependencyDeclaration {
    /** The ref exactly as written. */
    readonly declared: string;
    readonly kind: DependencyKind;
    /** The ref it parses to (manifest form). */
    readonly ref: NamedRef;
    /** True when it names a recipe, false for a whole namespace. */
    readonly named: boolean;
}

/** How one recipe brings in another. */
export interface RecipesDeclarations {
    /** Every declaration of a manifest or a published version, `subscribes` first. */
    of(source: { readonly depends?: readonly string[]; readonly subscribes?: readonly string[] }): DependencyDeclaration[];
    /** The declaration of a recipe that covers a key, or `undefined`. */
    covering(source: { readonly depends?: readonly string[]; readonly subscribes?: readonly string[] }, key: string): DependencyDeclaration | undefined;
}

// =============================================================================================
// recipes.published: the facts a repository publishes
// =============================================================================================

/**
 * Something wrong with what a repository publishes. Problems are collected rather than thrown, so
 * one run reports everything at once.
 */
export interface PublishedProblem {
    readonly level: "error" | "warning";
    /** Where it was found: a repository-relative file, with a field path when there is one, or a flag. */
    readonly where: string;
    /** The recipe, `namespace/recipe`, or `undefined` for the repository. */
    readonly recipe?: string;
    readonly file?: string;
    readonly message: string;
}

/** A recipe manifest that names its namespace and its version, as publishing needs. */
export type PublishableRecipeManifest = RecipeManifest & { namespace: string; version: string };

/**
 * One recipe of a repository, as describing what it publishes needs it. Its manifest names its
 * namespace; a version it leaves out counts as none when a sibling's range is worked out.
 */
export interface PublishedRecipe {
    /** `namespace/name`. */
    readonly key: string;
    /** The folder, relative to the repository root, as the repository manifest lists it. */
    readonly path: string;
    readonly manifest: RecipeManifest & { namespace: string };
}

/** A repository's files at one version, for listing what a recipe's `copies` take. */
export interface RepositoryFiles {
    /**
     * Absolute: a folder holding the repository's files at their repository paths, such as the
     * working tree's root or a checkout of a tag (at least the folders the copies' patterns start in).
     */
    readonly root: string;
    /**
     * True: only files git tracks under `root` (every file on disk when `root` is in no git
     * checkout). False: every file on disk, for a checkout that holds only the version's files.
     */
    readonly tracked: boolean;
}

/** A repository, as describing what it publishes needs it. */
export interface PublishedRepo {
    /** The repository manifest's path; only its file name appears in messages. */
    readonly manifestPath: string;
    readonly manifest: RepoManifest;
    /** Every recipe it lists, in order. */
    readonly recipes: readonly PublishedRecipe[];
}

/**
 * Reads the files of one repository tree: a working tree on disk, or a commit in the git object
 * store, read with no checkout. Paths are relative to the repository root, with forward slashes.
 */
export interface TreeReader {
    /** The repository root on disk, absolute: the working tree, or the repository the objects are read from. */
    readonly root: string;
    /** What is read, for messages: the root, or the root and the ref. */
    readonly label: string;
    /** The name a file is given in messages and parse errors: its absolute path, or `<ref>:<path>`. */
    nameOf(relativePath: string): string;
    /** Whether a path is a file of the tree. */
    isFile(relativePath: string): boolean;
    /** Whether a path is a directory of the tree; `""` is the root. */
    isDirectory(relativePath: string): boolean;
    /** A file's text, or `undefined` when the tree has no such file. */
    readText(relativePath: string): Promise<string | undefined>;
    /** Several files' texts at once, keyed by path; a path the tree lacks is left out. */
    readTexts(relativePaths: readonly string[]): Promise<Map<string, string>>;
    /** Every file below a directory (default the root), sorted; a working tree's `.git` is left out. */
    listFiles(relativeDir?: string): string[];
    /**
     * The names of the folders directly in a directory (a link to a folder counts), unsorted; a
     * working tree's `.git` is left out. A reader without it is listed through `listFiles`.
     */
    childDirectories?(relativeDir: string): string[];
    /**
     * The git object id of every file below a directory, keyed by its path relative to that
     * directory: the ids a commit's listing holds, or, in a working tree, each file hashed the way
     * git hashes it. A reader without it cannot say what a version contains.
     */
    objectIds?(relativeDir: string): Promise<Map<string, string>>;
}

/** What `readSnapshot` may be told. */
export interface ReadSnapshotOptions {
    /**
     * The sous config's `name`, for a recipe whose namespace is worked out from it (namespace
     * step 3). A client reading another repository has none.
     */
    readonly configName?: string;
}

/** One recipe read from a repository tree. */
export interface SnapshotRecipe extends PublishedRecipe {
    /** The folder, absolute (under the reader's root; at a commit, not on disk). */
    readonly dir: string;
    /** The recipe manifest, absolute (as `dir`). */
    readonly manifestPath: string;
    /** The manifest exactly as it was parsed, `x-` keys included. */
    readonly raw: unknown;
    /** Where its namespace came from: its manifest, or the inference order (`recipes.finder`). */
    readonly namespaceFrom: NamespaceSource;
    /** The file that gave its namespace, for `namespace-file` and `package-json`. */
    readonly namespaceFile?: string;
}

/** A repository as one tree holds it: its manifest and every recipe the manifest lists. */
export interface RepoSnapshot extends PublishedRepo {
    /** The repository root, absolute. */
    readonly rootDir: string;
    /** Where the repository manifest is: at the root, or in `.sous/`. */
    readonly location: RepoManifestLocation;
    /** The repository manifest, absolute. */
    readonly manifestPath: string;
    readonly manifest: RepoManifest;
    /**
     * Every recipe the manifest's `recipes` paths cover that could be read, bytewise by key, each
     * with the namespace its manifest names or the inference order gives.
     */
    readonly recipes: SnapshotRecipe[];
    /** Every `sous.namespace.yaml` between a recipe and the root, bytewise by file. */
    readonly namespaceFiles: FoundNamespaceFile[];
    /** Every entry that could not be read, as an error; every key a recipe manifest dropped, as a warning. */
    readonly problems: PublishedProblem[];
}

/** What one dependency written several ways settled on, at release. */
export interface SettledDependency {
    /** The canonical identity of the repository publishing it. */
    readonly identity: string;
    /** The recipe keys it reaches there: one for a recipe, every recipe of a namespace. */
    readonly keys: string[];
    /** The range the manifest wrote. */
    readonly range?: string;
    /** The namespace, when it settled to a whole namespace rather than to recipes. */
    readonly namespace?: string;
}

/** What settling found. */
export interface SettleResult {
    /** Keyed by the dependency as written, trimmed. */
    readonly settled: Map<string, SettledDependency>;
    /** Every one is an error. */
    readonly problems: PublishedProblem[];
}

/** Reads the index of the repository at a location. */
export type IndexReader = (location: RefLocation) => Promise<IndexFile>;

/** Where one declared dependency lives. */
export type DeclaredLocation =
    | { readonly where: "remote"; readonly repo: string; readonly range: string }
    | {
          readonly where: "sibling";
          readonly range?: string;
          /** True when the manifest names this recipe itself, not only its namespace. */
          readonly named: boolean;
      };

/** One declared dependency, with the manifest entry that brings it in. */
export type DeclaredDependency = DeclaredLocation & { readonly declared: string; readonly kind: DependencyKind };

/** The dependencies a manifest declares, a whole-namespace one expanded into its recipes. */
export interface DeclaredDependencies {
    /** Keyed `namespace/recipe`; a later declaration wins. */
    readonly byKey: Map<string, DeclaredDependency>;
    /** The namespaces of this repository the manifest declares whole. */
    readonly namespaces: Set<string>;
}

/**
 * What a published version records beyond its hash, tag and date. `manifestFormatVersion` is
 * present only above 1, and `requires` only when the manifest states one.
 */
export type VersionDescription = Pick<IndexVersion, "dependencies" | "depends" | "subscribes" | "recommends" | "variables" | "contents" | "manifestFormatVersion" | "requires">;

/** One recommendation as a release records it, and whether its range is the default for a sibling. */
export interface SettledRecommendation {
    readonly entry: IndexRecommendation;
    /** True for a sibling recipe named with no range, recorded as `^<its version at release>`. */
    readonly siblingDefault: boolean;
}

/** What `describeVersion` needs beyond the repository and the recipe. */
export interface DescribeVersionOptions {
    /** The dependencies settled from several readings, keyed by the dependency as written. */
    readonly settled?: Map<string, SettledDependency>;
    /**
     * The version each recipe is released at, keyed `namespace/recipe`, where it differs from its
     * manifest (the versions a release is about to publish).
     */
    readonly publishing?: Readonly<Record<string, string>>;
    /** The declared dependencies, when the caller already has them. */
    readonly declared?: DeclaredDependencies;
}

/** What `settleReplacements` needs. */
export interface SettleReplacementsInput {
    /** The retired recipe, `namespace/recipe`. */
    readonly key: string;
    /** Its replacements, as the repository manifest writes them. */
    readonly written: readonly string[];
    /** The recipes the repository publishes now. */
    readonly live: ReadonlySet<string>;
    /** Where the entry is, for problems. */
    readonly where: string;
    readonly settled?: Map<string, SettledDependency>;
}

/**
 * The facts a recipe repository publishes about each version (its dependencies, the lists its
 * manifest declares, its recommendations, its variables), and the settling of dependencies written several ways. One
 * implementation, used by `sous repo release` and by every client reading a repository.
 */
export interface RecipesPublished {
    /** The dependencies a recipe's manifest declares, a whole-namespace one expanded into its recipes. */
    declaredDependencies(repo: PublishedRepo, recipe: PublishedRecipe, settled?: Map<string, SettledDependency>): DeclaredDependencies;
    /** What a version of a recipe records beyond its hash, tag and date; recorded even when empty. */
    describeVersion(repo: PublishedRepo, recipe: PublishedRecipe, options?: DescribeVersionOptions): VersionDescription;
    /** Reads the working tree at `root`. */
    workingTree(root: string): TreeReader;
    /**
     * Reads the tree of a commit (a tag, a branch, a hash) in the repository at `root` from the git
     * object store, with no checkout.
     */
    treeAt(root: string, ref: string): Promise<TreeReader>;
    /**
     * Reads a repository from a tree: finds its manifest (at the root, then in `.sous/`), reads it,
     * and reads the manifest of every recipe its `recipes` paths cover (folders or glob patterns,
     * expanded by `recipes.finder`), working out the namespace of each that names none.
     *
     * @throws ConfigError when the tree holds no repository manifest, or it cannot be read.
     */
    readSnapshot(reader: TreeReader, options?: ReadSnapshotOptions): Promise<RepoSnapshot>;
    /**
     * A recipe's `recommends` list as a version records it, each entry settled like a `subscribes`
     * entry; `options.declared` is not used.
     */
    recommendations(repo: PublishedRepo, recipe: PublishedRecipe, options?: DescribeVersionOptions): SettledRecommendation[];
    /** The keys of the recipes in the same repository a recipe depends on or recommends, a location left out. */
    siblingKeys(repo: PublishedRepo, key: string): string[];
    /** The keys of the recipes in the same repository a recipe depends on, its recommendations and a location left out. */
    dependencySiblingKeys(repo: PublishedRepo, key: string): string[];
    /** The replacements a repository manifest names for one retired recipe, each settled to one recipe. */
    settleReplacements(input: SettleReplacementsInput): { replacements: IndexReplacement[]; problems: PublishedProblem[] };
    /** Whether readings need an index to settle: more than one, or a browser path. */
    needsSettling(readings: readonly SousRef[]): boolean;
    /**
     * Settles every dependency (and every replacement of a retired recipe) that reads more than one
     * way, by reading the index of each candidate repository. Nothing is read for the others.
     */
    settle(repo: PublishedRepo, readIndex?: IndexReader): Promise<SettleResult>;
    /**
     * Reads `sous.index.json` at `HEAD` through the location's `repository-host` entity: its token
     * sources in order, then its read strategies in order, the first that reads it winning. The host
     * reports to `reporter` when one is given.
     */
    readIndex(location: RefLocation, reporter?: Reporter): Promise<IndexFile>;
    /**
     * What a recipe installs, item by item, as the index records it under `contents` (ADR 0052),
     * from the files of its folder in a tree. `undefined` when the reader cannot list object ids.
     */
    contentsOf(reader: TreeReader, recipe: PublishedRecipe): Promise<IndexContentItem[] | undefined>;
    /**
     * What the index records about a version's copies (`IndexVersion.copies`): each copy's
     * patterns made repository-relative, in manifest order (`sources`), and the hash of every file
     * they match, at its repository path (`hash`), listed by `recipes.copies` and hashed by
     * `formats.recipe-hash` `hashFiles`. `undefined`, with nothing read, when the manifest has no
     * copies. Release and the tags index both record a version's copies through it.
     *
     * ```ts
     * // A release from the working tree:
     * await published.copiesOf({ root: repoDir, tracked: true }, recipe);
     * // A release checking a tag: the whole repository checked out at the tag.
     * await git.withTree(tag, "", (checkout) => published.copiesOf({ root: checkout, tracked: true }, tagged));
     * // -> { hash: "sha256-...", sources: [{ include: ["docs/**\/*"], exclude: ["docs/adrs/**"] }] }
     * ```
     *
     * @throws ConfigError naming the recipe and the path, for a pattern that climbs above the
     *   repository, a matched file that is a symbolic link, or a real path that leaves `root`.
     */
    copiesOf(files: RepositoryFiles, recipe: PublishedRecipe): Promise<IndexCopies | undefined>;
    /** The variable definitions added, removed and changed between two versions, in the order `after` lists them, then the removed ones. */
    compareVariables(before: readonly VariableDefinition[], after: readonly VariableDefinition[]): VariableDefinitionChange[];
}

// =============================================================================================
// recipes.changes: what an update changes
// =============================================================================================

/** One variable definition added, removed or changed between two versions of a recipe. */
export interface VariableDefinitionChange {
    readonly name: string;
    readonly change: "added" | "removed" | "changed";
    /** The fields that changed, sorted; set for `changed` only. */
    readonly fields?: string[];
    /** A removal, or a definition that accepts less than before: usually a major change. */
    readonly breaking: boolean;
}

/** One item a recipe installs, as a summary names it. */
export interface ContentItemName {
    /** `skills`, `memories`, `prompts`, `config`, or a kind a plugin adds. */
    readonly kind: string;
    readonly name: string;
}

/** One dependency or recommendation added, removed or changed between two versions of a recipe. */
export interface DependencyChange {
    /** `namespace/recipe`, or a bare namespace for a recommended namespace. */
    readonly key: string;
    /**
     * `depends` (a build dependency), `subscribes` (a co-subscription) or `recommends`; for a
     * `changed` dependency, what it is in the newer version. `undefined` when the index records
     * neither (a version recorded before sous recorded how each dependency was declared).
     */
    readonly list?: "depends" | "subscribes" | "recommends";
    readonly change: "added" | "removed" | "changed";
    /** For `changed`: how it was before, when that differs: its list, its range. */
    readonly was?: { readonly list?: "depends" | "subscribes"; readonly range?: string };
    /** For `changed`, the range it may take now, when that changed. */
    readonly range?: string;
}

/** What one recipe's update from one version to another changes, from its repository's index. */
export interface VersionChanges {
    readonly key: string;
    /** The repository's short name in this project. */
    readonly repo: string;
    readonly from: string;
    readonly to: string;
    /** The versions the index does not list, or every version when sous has no copy of the index; nothing else is known then. */
    readonly unknownVersions?: readonly string[];
    /** The items added, updated and removed; absent when either version records no contents (`contentsNotRecorded`). */
    readonly contents?: {
        readonly added: readonly ContentItemName[];
        readonly updated: readonly ContentItemName[];
        readonly removed: readonly ContentItemName[];
    };
    /** The versions whose index entry records no contents (released before sous 1.6.0). */
    readonly contentsNotRecorded?: readonly string[];
    /** The variable definitions that changed; absent when either version records none. */
    readonly variables?: readonly VariableDefinitionChange[];
    /** The dependencies and recommendations that changed; absent when either version records none. */
    readonly dependencies?: readonly DependencyChange[];
    /** Set when its repository retired it (ADR 0042), with the replacements it offers. */
    readonly retired?: RetiredRecipe;
    /**
     * The summary as labels and values, ready for a report to show under the line naming the
     * update. Every report shows this one summary.
     *
     * ```text
     * Added:      the skill resume-task
     * Updated:    the skills start-task and update-task-file
     * Removed:    the memory task-file-rules
     * Variables:  asks one new question, taskFileTemplate
     * ```
     */
    readonly summary: readonly VariableEntry[];
}

/** One update to summarize. */
export interface VersionChangeRequest {
    /** `namespace/recipe`. */
    readonly key: string;
    readonly from: string;
    readonly to: string;
    /** The repository's short name; default: the one the lockfile records for the key. */
    readonly repo?: string;
    /** The repository's index; default: the cached copy. */
    readonly index?: IndexFile;
    /** The lockfile the retired check reads; default: the one on disk. */
    readonly lockfile?: Lockfile;
}

/**
 * What an update changes, as every report of one shows it: the update plan, a pin moved because a
 * recipe prefers newer versions, and the newer versions a build reports (ADR 0052). Reads only the
 * indexes (the cached copies unless given); nothing is read upstream and no recipe is fetched.
 */
export interface RecipesChanges {
    /** What one recipe's update changes. */
    between(request: VersionChangeRequest): VersionChanges;
    /**
     * What each moved pin of a lockfile diff changes (`updated`, holder pins included), in the diff's
     * order. `before` is the lockfile the diff starts from, which says each recipe's repository.
     */
    ofDiff(diff: LockDiff, before: Lockfile, indexes?: ReadonlyMap<string, IndexFile>): VersionChanges[];
}

// =============================================================================================
// Intents
// =============================================================================================

/** An intent a handler ran afterwards through `ctx.run` (`vars.ask`, `build`), and what it gave. */
export interface IntentFollowUp {
    readonly intent: string;
    /** The result, typed by the intent's own plugin. */
    readonly result?: unknown;
    /** Why it was not run (`--no-build`, `--dry-run`). */
    readonly skipped?: string;
}

/** Inputs every intent that changes recipes accepts. */
export interface RecipeChangeFlags {
    /** Shows what would change, writing nothing. */
    dryRun?: boolean;
    /** Skips the build afterwards. */
    noBuild?: boolean;
}

/** Inputs that answer recipe questions ahead of time, passed on to `vars.ask`. */
export interface AnswerFlags {
    /** `--answer <name>=<value>`, repeatable. */
    answer?: string[];
    /** A file of answers. */
    answersFile?: string;
}

/** `repo.add`; the override flags choose where it is written (`--for-everyone` by default). */
export interface RepoAddInput extends OverrideScopeInput {
    url: string;
    /** The short name; default from the URL. */
    name?: string;
    /** The `repository-host` id; default from the URL. */
    provider?: string;
    /** Trusts without asking (`--yes`, `--force`, `--trust`). */
    yes?: boolean;
    dryRun?: boolean;
}

/** The result of `repo.add`. */
export interface RepoAddResult {
    readonly name: string;
    readonly url: string;
    readonly provider: string;
    readonly alreadyTrusted: boolean;
    readonly namespaces: string[];
    readonly recipeCount: number;
    readonly dryRun: boolean;
}

/** `repo.remove`; the override flags choose which file it is removed from (`--for-everyone` by default). */
export interface RepoRemoveInput extends RecipeChangeFlags, OverrideScopeInput {
    repo: string;
    yes?: boolean;
}

/** The result of `repo.remove`. Files it deletes are read from `compiler.state`. */
export interface RepoRemoveResult {
    readonly name: string;
    readonly url: string;
    /** True when it was a repository sous provides, switched off instead of removed. */
    readonly optedOut: boolean;
    readonly subscriptions: string[];
    readonly keptSubscriptions: string[];
    readonly removedRecipes: string[];
    readonly stayed: ReadonlyArray<{ readonly key: string; readonly heldBy: string[] }>;
    /** The built files it deletes. */
    readonly outputs: string[];
    readonly diff: LockDiff;
    readonly linkedPath?: string;
    readonly linkIsGlobal: boolean;
    readonly dryRun: boolean;
    readonly followUps: IntentFollowUp[];
    /** Everything that goes with the repository, one sentence each, when it was not already reported before a question. */
    readonly plan?: string[];
}

/** `repo.trust`; the override flags choose where it is written (`--for-everyone` by default). */
export interface RepoTrustInput extends OverrideScopeInput {
    /** A short name, URL or identity. */
    repo: string;
    /** A URL, when `repo` is a name with none recorded. */
    url?: string;
    yes?: boolean;
    dryRun?: boolean;
}

/** The result of `repo.trust`. */
export interface RepoTrustResult {
    readonly name: string;
    readonly url: string;
    readonly trusted: boolean;
    readonly alreadyTrusted: boolean;
    readonly dryRun: boolean;
}

/**
 * Inputs of every browsing intent. With neither flag, a cached index older than
 * `store.freshnessSeconds`, or one never fetched, is read upstream and cached first, as a build does.
 */
export interface BrowsingFlags {
    /** Reads every index upstream now, whatever its age, and caches it (`--latest`, `--remote`). */
    latest?: boolean;
    /** Only what is installed, never going upstream. */
    installed?: boolean;
}

/** `repo.list`. */
export interface RepoListInput extends BrowsingFlags {
    verbose?: boolean;
}

/** One repository `repo.list` shows. */
export interface RepoListing {
    readonly name: string;
    readonly url: string;
    readonly provider: string;
    readonly enabled: boolean;
    readonly alwaysPull: boolean;
    /** The range its entry sets for every recipe from it; absent for any version. */
    readonly range?: string;
    readonly addedBy?: string;
    readonly addedAt?: string;
    readonly namespaces?: string[];
    readonly recipeCount?: number;
    readonly linkedPath?: string;
    readonly indexSource?: IndexSource;
    readonly lastCheckedAt?: string;
    /** Why its index could not be read. */
    readonly problem?: string;
    /** The recipes this project pins from it, with `--installed`. */
    readonly installed?: ReadonlyArray<{ readonly key: string; readonly version: string }>;
}

/** What `repo.list` returns. */
export interface RepoListResult {
    readonly repos: RepoListing[];
}

/** `repo.search`. */
export interface RepoSearchInput extends BrowsingFlags {
    text: string;
    /** Default 20. */
    limit?: number;
}

/** One search match. */
export interface SearchMatch {
    readonly ref: SousRef;
    /** The stored key. */
    readonly key: string;
    readonly kind: "namespace" | "recipe" | "variable";
    readonly repo: string;
    readonly description?: string;
    /** Higher is a better match. */
    readonly score: number;
    /** Every version a matched recipe publishes, oldest first. */
    readonly versions?: string[];
    /** The newest stable version a matched recipe publishes (the newest prerelease when it has no stable one). */
    readonly latest?: string;
    /** The version this project pins of a matched recipe, from this repository. */
    readonly installed?: string;
    /** What the newest version of a matched recipe recommends, as its index records it. */
    readonly recommends?: readonly RecipeRecommendationListing[];
}

/** One recommendation of a published version, as `recipe show` and `search` list it. */
export interface RecipeRecommendationListing {
    /** The recommended recipe (`namespace/recipe`) or whole namespace (`namespace`); the entry as written when only the manifest was read. */
    readonly key: string;
    /** The entry's ref as the manifest wrote it. */
    readonly declared?: string;
    /** The range a recommended recipe may take. */
    readonly range?: string;
    /** The identity of another repository it lives in; absent for the same repository. */
    readonly repo?: string;
    /** Why, cleaned and shortened for display. */
    readonly reason?: string;
}

/** What `repo.search` returns. */
export interface RepoSearchResult {
    readonly matches: SearchMatch[];
}

/** `repo.gc`. */
export interface RepoGcInput {
    maxBytes?: number;
    dryRun?: boolean;
}

/** Inputs shared by `repo.link`'s and `repo.contribute`'s checkout options. */
export interface CheckoutFlags {
    /** Check out this existing branch. */
    branch?: string;
    /** Create this branch. */
    createBranch?: string;
    /** Create a branch with a generated name. */
    generateBranch?: boolean;
    /** The branch or tag a new branch starts from. */
    from?: string;
}

/** `repo.link`. */
export interface RepoLinkInput extends CheckoutFlags {
    repo: string;
    /** An existing checkout; default: clone one under sous home or the project's repos directory. */
    path?: string;
    /** Records the link machine-wide. */
    global?: boolean;
    yes?: boolean;
    dryRun?: boolean;
    /** Checks out the latest release tag instead of the pinned one. */
    latest?: boolean;
}

/** How a linked checkout compares with its upstream branch, after a fetch. */
export interface UpstreamComparison {
    /** The upstream branch compared with: `origin/main`. */
    readonly upstream: string;
    /** Whether the checkout's HEAD is merged into it; `undefined` when git could not say. */
    readonly merged?: boolean;
    /** How many commits the checkout is behind it; `undefined` when git could not say. */
    readonly behind?: number;
    /** The commit HEAD is detached at, when no branch is checked out. */
    readonly detachedAt?: string;
}

/** The result of `repo.link`. */
export interface RepoLinkResult {
    readonly repo: string;
    readonly path: string;
    readonly origin: LinkOrigin;
    readonly scope: LinkScope;
    readonly cloned: boolean;
    readonly branch?: string;
    readonly trusted: string[];
    readonly dryRun: boolean;
    /** What was done to get the checkout, one sentence each: "Cloned ... into ...". */
    readonly notes?: string[];
    /** The links map the link was recorded in. */
    readonly recordedIn?: string;
    /** The path an earlier link of the same scope pointed at, when this one replaced it. */
    readonly replaced?: string;
    /** How a checkout that was already on disk compares with upstream. */
    readonly upstream?: UpstreamComparison;
    /** Why there is no comparison, when there is none and it is worth saying. */
    readonly upstreamNote?: string;
    /** On a dry run: what would be done, one line each. */
    readonly wouldDo?: string[];
}

/** `repo.unlink`. */
export interface RepoUnlinkInput extends RecipeChangeFlags, AnswerFlags {
    repo: string;
    global?: boolean;
    /** Re-resolves the pins against the published index afterwards. */
    update?: boolean;
    /** Deletes a checkout sous cloned. */
    remove?: boolean;
    yes?: boolean;
}

/** What `repo.unlink` found out about newer published versions, when it looked. */
export interface UnlinkPublishedReport {
    /** False when the index could not be read; `reason` says why. */
    readonly checked: boolean;
    readonly reason?: string;
    /**
     * The pins with a newer version within range. `holder` names the holder a version pinned for
     * one holder alone belongs to, checked against that holder's range; it is missing for the
     * shared version, checked against every other holder's range.
     */
    readonly newer: ReadonlyArray<{ readonly key: string; readonly from: string; readonly to: string; readonly holder?: string }>;
}

/** The result of `repo.unlink`. */
export interface RepoUnlinkResult {
    readonly repo: string;
    readonly path: string;
    readonly scope: LinkScope;
    readonly removedCheckout: boolean;
    readonly diff?: LockDiff;
    readonly dryRun: boolean;
    readonly followUps: IntentFollowUp[];
    /** The links map the link was removed from. */
    readonly recordedIn?: string;
    /** Newer published versions within range, when the pins were not updated. */
    readonly published?: UnlinkPublishedReport;
    /** What became of the checkout, in one sentence. */
    readonly checkoutNote?: string;
    /** On a dry run: what would be done, one line each. */
    readonly wouldDo?: string[];
}

/** `subscription.add`; the override flags choose where it is written (`--for-everyone` by default). */
export interface SubscriptionAddInput extends RecipeChangeFlags, AnswerFlags, RecommendationFlags, OverrideScopeInput {
    /** A recipe or namespace, in any form the command line allows. */
    ref: string;
    /**
     * The recipe whose recommendation this subscription accepts. Set by sous when it subscribes to
     * an accepted recommendation: the subscribe question counts as answered, and an answer given
     * up front that names nothing in this subscription is left for the others.
     */
    recommendedBy?: string;
    prerelease?: boolean;
    alwaysPull?: boolean;
    /** Trusts new repositories without asking (`--yes`, `--force`, `--trust`). */
    yes?: boolean;
    /** Takes the first match of an ambiguous ref. */
    acceptFirst?: boolean;
    /** Installs npm plugins the recipe requires. */
    installPlugins?: boolean;
}

/**
 * The result of `subscription.add`. Its `vars.ask` follow-up holds the questions it asked before
 * writing (`recipe-answers.asking`); `build` runs afterwards through `ctx.run`.
 */
export interface SubscriptionAddResult {
    readonly ref: string;
    /** The key written under `subscriptions`. */
    readonly key: string;
    readonly resolvedFrom?: string;
    readonly resolved: ResolvedRecipe[];
    readonly trusted: string[];
    readonly diff: LockDiff;
    readonly unreadable: string[];
    readonly cycles: string[][];
    /** The version range the subscription is recorded with; absent means any version. */
    readonly range?: string;
    readonly dryRun: boolean;
    readonly followUps: IntentFollowUp[];
    /** On a dry run: every question the recipes ask, from what their index records. */
    readonly questions?: PlannedQuestions;
    /** What happened to the recommendations the new subscription brought; on a dry run, all are pending. */
    readonly recommendations?: RecommendationOutcome;
    /** Answers given up front that named no variable of anything subscribed, so nothing used them. */
    readonly unusedAnswers?: readonly string[];
}

/** One question a recipe would ask, and whether something answers it already. */
export interface PlannedQuestion {
    /** The recipe asking it, `namespace/recipe`. */
    readonly recipe: string;
    readonly definition: VariableDefinition;
    /** The environment name the answer is stored as. */
    readonly storedAs?: string;
    /** The env file the answer is written to. */
    readonly storagePath?: string;
    /** True when an answer is in scope already. */
    readonly answered: boolean;
    /** Where the answer in scope comes from, in words, when there is one. */
    readonly answeredFrom?: string;
    /**
     * Set when this version of the recipe is not asked the question, because another version of the
     * same recipe is and their definitions cannot be combined: the warning saying so.
     */
    readonly unanswerable?: string;
}

/** The questions some recipes would ask, before anything is downloaded. */
export interface PlannedQuestions {
    readonly questions: readonly PlannedQuestion[];
    /** Recipes whose questions are not known: not on this machine, and not recorded by their index. */
    readonly unreadable: readonly string[];
}

/** `subscription.remove`; the override flags choose which file it is removed from (`--for-everyone` by default). */
export interface SubscriptionRemoveInput extends RecipeChangeFlags, OverrideScopeInput {
    ref: string;
    /** Accepted for the same spelling as `subscription add` and `update`; removing asks nothing. */
    yes?: boolean;
}

/** The result of `subscription.remove`. */
export interface SubscriptionRemoveResult {
    readonly key: string;
    readonly diff: LockDiff;
    readonly stayed: ReadonlyArray<{ readonly key: string; readonly heldBy: string[] }>;
    /** True when it was a subscription sous adds itself, switched off instead of removed. */
    readonly optedOut: boolean;
    readonly dryRun: boolean;
    readonly followUps: IntentFollowUp[];
}

/** `subscription.enable` and `subscription.disable`: overwrite `enabled`, keeping every other field. */
export interface SubscriptionToggleInput extends RecipeChangeFlags, OverrideScopeInput {
    ref: string;
}

/** The result of `subscription.enable` and `subscription.disable`. */
export interface SubscriptionToggleResult {
    readonly key: string;
    /** What was asked for: true for `enable`, false for `disable`. */
    readonly enabled: boolean;
    readonly file: string;
    /** Whether `conf.d/510-subscriptions.jsonc` changed (or would, on a dry run). */
    readonly changed: boolean;
    /** Whether the subscription is switched on afterwards, in the merged config. */
    readonly effective: boolean;
    /** Whether `effective` differs from what it was before. */
    readonly effectiveChanged: boolean;
    /**
     * A file applied after `conf.d/510` that also sets `enabled`, and so decides it
     * (`conf.d/520-local.jsonc`).
     */
    readonly decidedBy?: string;
    /**
     * When it ends up switched off: its recipes that are built anyway, because switched-on recipes
     * depend on them, one sentence each.
     */
    readonly stillBuilt?: readonly string[];
    readonly dryRun: boolean;
    readonly followUps: IntentFollowUp[];
}

/** One subscription `subscription.list` shows. */
export interface SubscriptionListing {
    readonly key: string;
    readonly range: string | undefined;
    /** Whether it is switched on on this machine. */
    readonly enabled: boolean;
    readonly addedBy: string | undefined;
    readonly pinned: ReadonlyArray<{ readonly key: string; readonly version: string }>;
    /** A newer version in range, when `--latest` checked. */
    readonly newer?: ReadonlyArray<{ readonly key: string; readonly version: string }>;
    /**
     * The newest version published of each pinned recipe, from the cached index, or upstream with
     * `--latest`; `version` is missing when no index sous has read publishes it.
     */
    readonly latest?: ReadonlyArray<{ readonly key: string; readonly version?: string }>;
    /** The always-pull setting in effect (`recipes.versions`), in words, and where it comes from. */
    readonly alwaysPullInEffect?: { readonly value: string; readonly from: string };
    /** The range in effect, in words, and where it comes from. */
    readonly rangeInEffect?: { readonly value: string; readonly from: string };
}

/** What `subscription.list` returns. */
export interface SubscriptionListResult {
    readonly subscriptions: SubscriptionListing[];
}

/** What an update would change. */
export type RecipeUpdateScope =
    | { kind: "all" }
    | { kind: "repository"; repo: string }
    | { kind: "namespace"; repo: string; namespace: string }
    | { kind: "recipe"; repo: string; key: string };

/** `recipe.plan-update` (internal): plans an update of pinned versions, writing nothing. */
export interface RecipeUpdateInput {
    /** A recipe, namespace or repository; default everything. */
    ref?: string;
    acceptFirst?: boolean;
}

/** An update plan: what the lockfile would become, and everything worth knowing first. */
export interface RecipeUpdatePlan {
    readonly scope: RecipeUpdateScope;
    readonly diff: LockDiff;
    /** What each moved pin of `diff` changes, from the indexes (ADR 0052), in the diff's order. */
    readonly changes?: readonly VersionChanges[];
    /** The lockfile the update would write. */
    readonly lockfile: Lockfile;
    readonly missingRepos: MissingRepo[];
    /** Variables the new versions declare that have no answer yet. */
    readonly newVariables: readonly PlannedQuestion[];
    readonly unreadable: string[];
    /** Newer versions in range left out because this Sous cannot use them, each with the version taken instead. */
    readonly heldBack?: readonly HeldBackVersion[];
    /** Every version the indexes read publish in a form this Sous cannot read. */
    readonly leftOut?: readonly LeftOutVersion[];
    /** Repositories whose index could not be read upstream, each with why, as a full sentence. */
    readonly unreachable: ReadonlyArray<{ readonly repo: string; readonly reason: string }>;
    /** Repositories whose index was read upstream. Absent: not recorded. */
    readonly checked?: readonly string[];
    /** Recipes held by a link, not updated. */
    readonly linked: string[];
    /** Recipes that ship with sous. */
    readonly builtIn: ReadonlyArray<{ readonly key: string; readonly version?: string }>;
    readonly switchedOff: string[];
    readonly failed: ReadonlyArray<{ readonly key: string; readonly reason: string }>;
    readonly cycles: string[][];
    /** Every recommendation still outstanding once the update is applied; `new` marks one a new version adds. */
    readonly recommendations: readonly OutstandingRecommendation[];
}

/** `update` (`sous update`): plans with `recipe.plan-update`, then applies. */
export interface SubscriptionUpdateInput extends RecipeChangeFlags, AnswerFlags, RecommendationFlags {
    ref?: string;
    yes?: boolean;
    acceptFirst?: boolean;
    /**
     * Set by `sous build --update`, which builds itself once the update returns: the update runs no
     * build of its own, and its result records the build as left to that command, not as skipped by
     * `--no-build`.
     */
    buildFollows?: boolean;
}

/** The result of `update`. */
export interface SubscriptionUpdateResult {
    readonly plan: RecipeUpdatePlan;
    readonly applied: boolean;
    readonly nothingToUpdate: boolean;
    readonly trusted: string[];
    readonly dryRun: boolean;
    readonly followUps: IntentFollowUp[];
    /** What happened to the recommendations offered; on a dry run, all are pending. */
    readonly recommendations?: RecommendationOutcome;
}

/** `lock.rebuild`: resolves every subscription again and rewrites the lockfile. */
export interface LockRebuildInput {
    dryRun?: boolean;
}

/** The result of `lock.rebuild`. */
export interface LockRebuildResult {
    readonly diff: LockDiff;
    readonly lockfile: Lockfile;
    readonly missingRepos: MissingRepo[];
    readonly restored: RestoreReport;
    readonly dryRun: boolean;
}

/** The result of `lock.show`. */
export interface LockShowResult {
    readonly path: string;
    readonly lockfile: Lockfile;
    /** Each pinned recipe, with whether it is active here. */
    readonly recipes: ReadonlyArray<{ readonly key: string; readonly entry: LockedRecipe; readonly active: boolean; readonly skipped?: SkippedRecipe }>;
}

/** How much of a namespace the project subscribes to. */
export type NamespaceCoverage = "whole namespace" | "some recipes" | "none";

/** One namespace `namespace.list` shows. */
export interface NamespaceListing {
    readonly repo: string;
    readonly namespace: string;
    readonly description?: string;
    readonly recipeCount: number;
    readonly subscribed: NamespaceCoverage;
    /** `project` for a namespace of the project's own recipes (repository `project`). */
    readonly origin?: "project";
    /** For the project's own recipes: where the namespace came from, each way it was worked out once. */
    readonly namespaceFrom?: readonly NamespaceSource[];
}

/** What `namespace.list` returns. */
export interface NamespaceListResult {
    readonly namespaces: NamespaceListing[];
}

/** One recipe `recipe.list` and `namespace.show` show. */
export interface RecipeListing {
    readonly key: string;
    readonly namespace: string;
    readonly name: string;
    readonly repo: string;
    readonly latest?: string;
    readonly pinned?: string;
    readonly linkedPath?: string;
    readonly subscribed: boolean;
    readonly description?: string;
    /** `project` for one of the project's own recipes (repository `project`), used from its working copy. */
    readonly origin?: "project";
    /** For the project's own recipes: where its namespace came from. */
    readonly namespaceFrom?: NamespaceSource;
    /** For the project's own recipes: its folder, relative to the project root. */
    readonly projectPath?: string;
}

/** What `recipe.list` returns. */
export interface RecipeListResult {
    readonly recipes: RecipeListing[];
}

/** What `namespace.show` shows. */
export interface NamespaceDetail {
    readonly repo: string;
    readonly repoUrl?: string;
    readonly namespace: string;
    readonly description?: string;
    readonly subscribed: NamespaceCoverage;
    /** `project` for a namespace of the project's own recipes. */
    readonly origin?: "project";
    /** For the project's own recipes: where the namespace came from, each way it was worked out once. */
    readonly namespaceFrom?: readonly NamespaceSource[];
    readonly recipes: RecipeListing[];
}

/** How a version relates to the project. */
export type VersionStatus = "latest" | "pinned" | "latest and pinned" | "other";

/** What `recipe.show` shows. */
export interface RecipeDetail {
    readonly key: string;
    readonly namespace: string;
    readonly name: string;
    readonly repo: string;
    readonly repoUrl?: string;
    readonly description?: string;
    readonly path: string;
    readonly latest?: string;
    readonly pinned?: string;
    readonly linkedPath?: string;
    readonly subscribed: boolean;
    /** `project` for one of the project's own recipes, described from its working copy. */
    readonly origin?: "project";
    /** For the project's own recipes: where its namespace came from. */
    readonly namespaceFrom?: NamespaceSource;
    /** For the project's own recipes: its folder, relative to the project root. */
    readonly projectPath?: string;
    /** The version the detail describes. */
    readonly describing?: string;
    readonly versions: ReadonlyArray<{ readonly version: string; readonly status: VersionStatus; readonly prerelease: boolean; readonly releasedAt?: string }>;
    readonly dependencies: ReadonlyArray<{
        readonly key: string;
        readonly declared?: string;
        readonly kind?: DependencyKind;
        readonly resolvedVersion?: string;
        readonly resolvedRange?: string;
        readonly repo?: string;
    }>;
    readonly dependenciesRecorded: boolean;
    /** What the described version recommends: from the index, else from its manifest. */
    readonly recommendations: readonly RecipeRecommendationListing[];
    readonly contents: ReadonlyArray<{ readonly kind: ContentKind; readonly include: string[]; readonly destinations: string[] }>;
    readonly variables: VariableDefinition[];
    readonly manifestRead: boolean;
    /** What subscribing to the described version would install, worked out from the indexes alone. */
    readonly installs?: ReadonlyArray<{ readonly key: string; readonly version: string; readonly kind: DependencyKind; readonly requestedBy: readonly string[] }>;
    /** Repositories subscribing would need that this project does not trust. */
    readonly installsNeed?: readonly MissingRepo[];
    /** Why what subscribing installs could not be worked out. */
    readonly installsProblem?: string;
    /** Every question subscribing would ask. */
    readonly questions?: PlannedQuestions;
}

/** `namespace.show` and `recipe.show`. */
export interface CatalogShowInput extends BrowsingFlags {
    ref: string;
    acceptFirst?: boolean;
}

// =============================================================================================
// Events
// =============================================================================================

/** The payload of `recipes.fetched`: recipes downloaded into the store during config building. */
export interface RecipesFetchedPayload {
    readonly recipes: ReadonlyArray<{ readonly key: string; readonly version: string; readonly dir: string }>;
}

/** The payload of `recipes.locked`: the lockfile was written. */
export interface RecipesLockedPayload {
    readonly path: string;
    readonly diff: LockDiff;
    /** Set when this write created the lockfile: the project had none before. */
    readonly created?: boolean;
}

// =============================================================================================
// Declarations
// =============================================================================================

declare module "@sous-io/sous-plugin-api" {
    interface SousServices {
        /** Trust. */
        "recipes.trust": RecipesTrust;
        /** The active recipes. */
        "recipes.active": RecipesActive;
        /** Which files recipes publish. */
        "recipes.contents": RecipesContents;
        /** The files recipes' copies bring in. */
        "recipes.copies": RecipesCopies;
        /** Resolving versions. */
        "recipes.resolver": RecipesResolver;
        /** The lockfile. */
        "recipes.lock": RecipesLock;
        /** The store. */
        "recipes.store": RecipesStore;
        /** The index cache. */
        "recipes.index-cache": RecipesIndexCache;
        /** Links. */
        "recipes.links": RecipesLinks;
        /** Recipe declarations. */
        "recipes.declarations": RecipesDeclarations;
        /** The facts a repository publishes. */
        "recipes.published": RecipesPublished;
        /** What an update changes. */
        "recipes.changes": RecipesChanges;
        /** Expanding recipe paths and inferring namespaces. */
        "recipes.finder": RecipesFinder;
        /** The version settings in effect for a recipe, and where each came from. */
        "recipes.versions": RecipesVersions;
    }

    interface SousIntents {
        "repo.add": { input: RepoAddInput; result: RepoAddResult };
        "repo.remove": { input: RepoRemoveInput; result: RepoRemoveResult };
        "repo.trust": { input: RepoTrustInput; result: RepoTrustResult };
        "repo.list": { input: RepoListInput; result: RepoListResult };
        "repo.search": { input: RepoSearchInput; result: RepoSearchResult };
        "repo.gc": { input: RepoGcInput; result: StoreGcReport };
        "repo.link": { input: RepoLinkInput; result: RepoLinkResult };
        "repo.unlink": { input: RepoUnlinkInput; result: RepoUnlinkResult };
        "subscription.add": { input: SubscriptionAddInput; result: SubscriptionAddResult };
        "subscription.remove": { input: SubscriptionRemoveInput; result: SubscriptionRemoveResult };
        "subscription.enable": { input: SubscriptionToggleInput; result: SubscriptionToggleResult };
        "subscription.disable": { input: SubscriptionToggleInput; result: SubscriptionToggleResult };
        "subscription.list": { input: BrowsingFlags; result: SubscriptionListResult };
        update: { input: SubscriptionUpdateInput; result: SubscriptionUpdateResult };
        "recipe.plan-update": { input: RecipeUpdateInput; result: RecipeUpdatePlan };
        "lock.rebuild": { input: LockRebuildInput; result: LockRebuildResult };
        "lock.show": { input: Record<string, never>; result: LockShowResult };
        "namespace.list": { input: BrowsingFlags; result: NamespaceListResult };
        "namespace.show": { input: CatalogShowInput; result: NamespaceDetail };
        "recipe.list": { input: BrowsingFlags; result: RecipeListResult };
        "recipe.show": { input: CatalogShowInput; result: RecipeDetail };
    }

    interface SousEvents {
        "recipes.fetched": RecipesFetchedPayload;
        "recipes.locked": RecipesLockedPayload;
    }

    interface SousEntities {
        /** A host of recipe repositories. */
        "repository-host": RepositoryHostEntity;
        /** A recipe active on this machine. */
        "active-recipe": ActiveRecipeEntity;
        /** A kind of content a recipe may publish. */
        "content-kind": ContentKindEntity;
    }

    interface SousConfig {
        repos: Record<string, RepoEntry>;
        subscriptions: Record<string, SubscriptionEntry>;
        declinedRecommendations: string[];
        store: StoreSettings;
        projectRecipes: ProjectRecipesSettings;
    }
}
