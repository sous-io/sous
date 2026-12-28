import type { Environment, ProjectInfo } from "./context.js";
import type { IntentDefinition } from "./intents.js";
import type { EntityReader } from "./entities.js";
import type { JsonObject, JsonValue, Patch, PatchSet, PathInput } from "./json.js";
import type { DocumentNode } from "./node.js";
import type { ConfigKeyType, EntityKind, EntityType } from "./registry.js";
import type { Reporter } from "./reporter.js";
import type { ServiceReader } from "./services.js";

/** Reading a built config. Values are plain JSON, frozen. */
export interface ConfigReader {
    /** The value at a path, or `undefined`. */
    get<K extends string>(path: K): ConfigKeyType<K> | undefined;
    get<T = JsonValue>(path: PathInput): T | undefined;
    /** Whether a value exists at a path. */
    has(path: PathInput): boolean;
    /** The whole config. */
    value(): Readonly<JsonObject>;
}

/** One primitive change to a value, and who made it. */
export interface ConfigLayer {
    /** The contributor that made it. */
    readonly contributor: string;
    /** The plugin the contributor belongs to. */
    readonly plugin: string;
    readonly patch: Patch;
    /** The patch sets around it, outermost first, after the contributor's own: `["removeWhere"]`. */
    readonly helpers: readonly string[];
    /** The contributor's declared apply order. */
    readonly applyOrder: number;
    /** Its apply order once `before` and `after` are met; it may pass 99999. */
    readonly actualApplyOrder: number;
    /**
     * The config build the change was made in: `""` for the build with no harness, else the
     * harness's id (`"codex"`). See {@link BuiltConfig.harnesses}.
     */
    readonly build: string;
}

/** One contributor's part in a build. */
export interface Contribution {
    readonly contributor: string;
    readonly plugin: string;
    /** The config build it ran in: `""` for the build with no harness, else the harness's id. */
    readonly build: string;
    readonly stage: number;
    /** Its declared apply order, 0 to 99999 (default 2000). */
    readonly applyOrder: number;
    /**
     * Its apply order once `before` and `after` are met: the declared one, or moved to one past
     * (or one less than) a contributor it must apply after (or before). It may pass 99999.
     */
    readonly actualApplyOrder: number;
    /** Its latest patch set. */
    readonly patches: PatchSet;
    /** How many times it ran in this build. */
    readonly runs: number;
}

/** A config the engine built: the values, and the entities and services that belong to it. */
export interface BuiltConfig extends ConfigReader {
    /** Counts builds in this process, "what if" builds included. */
    readonly buildNumber: number;
    /** True for a "what if" build, which never replaces the real config. */
    readonly whatIf: boolean;
    /** Passes the build took, over every stage, counting only passes in which something ran. */
    readonly passes: number;
    /** A hash of the values and the entities (ids, sources and data), to tell configs apart. */
    readonly hash: string;
    /** The entities of this build. */
    readonly entities: EntityReader;
    /** The services of this build: `config` services belong to it. */
    readonly services: ServiceReader;
    /** Every change to a path, or anything inside it or around it, in the order it was applied. */
    layers(path: PathInput): ConfigLayer[];
    /** Every contributor's part, in the order their patches apply: earlier stages first, then by actual apply order and id. */
    contributions(): Contribution[];
    /**
     * The harness this config was built for: `""` for the config every intent reads (the build
     * with no harness, merged with what belongs to each harness), else the harness's id.
     */
    readonly harness: string;
    /** The ids of every harness that had its own config build, sorted. Empty when no harness is registered. */
    readonly harnesses: readonly string[];
    /**
     * One harness's full config, as its own build made it, for code that acts for that harness;
     * `undefined` when no build was made for it. `forHarness("")` gives the build with no harness,
     * before the merge.
     *
     * ```ts
     * const codex = ctx.config.forHarness("codex");
     * const comments = codex?.get<boolean>("compilation.includeSourceComments");
     * ```
     */
    forHarness(id: string): BuiltConfig | undefined;
    /**
     * The top-level keys this build left out of the config because no `config-key` entity names
     * them, each with who set it. The config every intent reads lists those of every build of the
     * run, once. Empty when the config held no unknown top-level key.
     */
    readonly ignoredKeys: readonly IgnoredConfigKey[];
    /**
     * Who set the value at a path in this build: the file the last contributor to change it applies
     * (from the project root when it is inside it, `.sous/conf.d/610-mac.jsonc`), else that
     * contributor's id; `undefined` when nobody set it.
     *
     * ```ts
     * ctx.config.setBy("requires.plugins");   // -> ".sous/sous.config.yaml"
     * ```
     */
    setBy(path: PathInput): string | undefined;
}

/** A top-level config key no `config-key` entity names; the build left it out of the config. */
export interface IgnoredConfigKey {
    /** The key as the config held it: `"mystery"`. */
    readonly key: string;
    /** The file or contributor that set it (`.sous/conf.d/610-mac.jsonc`), when that is known. */
    readonly setBy: string | undefined;
}

/** The harness a config build is for, as contributors and config expressions read it (`harness.id`). */
export interface BuildHarness {
    /** The harness's id (`"codex"`); `""` in the build with no harness, never `undefined`. */
    readonly id: string;
}

/** Watching more than a contributor reads: a path, or an entity kind. */
export type Monitor = PathInput | { entities: string };

/** Who is running, as the builder tells a contributor. */
export interface ContributorInfo {
    readonly id: string;
    readonly plugin: string;
    /** The stage it runs in, after any shift. */
    readonly stage: number;
    /** The pass of the current stage, from 1. */
    readonly pass: number;
    /** How many times it has run in this build, this run included. */
    readonly run: number;
}

/**
 * What a contributor is given. It shows the config made from every other
 * contributor's latest patches, without this contributor's own; every read is recorded, and every
 * change becomes this run's patch set. It also reports like a reporter (`config.warn(...)`,
 * `config.log(...)`), through the engine's reporter, with the contributor named in each message
 * (contributors never print).
 */
export interface ConfigBuilder extends Reporter {
    /** The root, to merge a whole config file: `config.root().merge(data)`. Reading it monitors everything. */
    root(): DocumentNode;
    /** A node at a path. */
    atPath(path: PathInput): DocumentNode;
    /** Every entity of a kind. Recorded as a read of the list. */
    entities<K extends EntityKind>(kind: K): EntityType<K>[];
    /** One entity. Recorded as a read of that entity alone. */
    entity<K extends EntityKind>(kind: K, id: string): EntityType<K> | undefined;
    /**
     * Adds an entity the config creates. It is part of this run's patch, so a re-run replaces it.
     * Its methods must not use `this` (see `sous.entities.add`).
     */
    addEntity<K extends EntityKind>(kind: K, entry: EntityType<K>): void;
    /** This contributor's patch set from its previous run, if it ran before. */
    previousPatches(): PatchSet | undefined;
    /** Applies raw patches, as written in a patch file. */
    apply(patches: Patch | PatchSet | readonly Patch[]): void;
    /** This plugin's own options from `plugins.options`. Recorded as a read. */
    options<T = JsonObject>(): T | undefined;
    /**
     * Who set the value at a path, as this contributor sees the config: the file the last contributor
     * to change it applies (from the project root when it is inside it, `.sous/sous.config.yaml`),
     * else that contributor's id; `undefined` when nobody set it. Recorded as a read of the path.
     *
     * ```ts
     * config.setBy("requires.sous");   // -> ".sous/sous.config.yaml"
     * ```
     */
    setBy(path: PathInput): string | undefined;
    /** Who is running. */
    readonly contributor: ContributorInfo;
    readonly project: ProjectInfo | undefined;
    readonly env: Environment;
    /**
     * What the front end is about to run, when it said (`BuildOptions.plan`); `undefined` when
     * nothing is known, as for a library caller or a command only a plugin loaded later adds.
     */
    readonly plan: RunPlan | undefined;
    /**
     * The harness this build is for. The engine builds the config once with no harness
     * (`id: ""`), then once more for each registered harness; it never changes within a build,
     * so reading it is not recorded.
     */
    readonly harness: BuildHarness;
}

/**
 * A contributor: anything that adds to the config.
 *
 * ```ts
 * sous.config.contribute({
 *     id: "diagrams",
 *     after: ["@sous-io/sous-plugin-skills"],
 *
 *     contribute(config) {
 *         if (config.atPath("diagrams.enabled").valueOr(true)) {
 *             config.atPath("compilation.targets").appendValue({ id: "diagrams" });
 *         }
 *     },
 * });
 * ```
 */
export interface ContributorDefinition {
    /** Unique in the engine: `diagrams`, `confd/610-mac.jsonc`, `claude-code/defaults`. */
    id: string;
    /**
     * The file it reads, for a contributor that applies one config file. Messages about a value it
     * set name this file instead of the id: `/work/app/.sous/sous.config.js`.
     */
    source?: string;
    /** Its config stage; stages run lowest first. Default `0`, shifted for plugins loaded during a stage. */
    stage?: number;
    /**
     * Where its patch applies within its stage: a whole number from 0 to 99999, default `2000`. Higher
     * numbers apply later, so when two contributors set one key, the one with the higher number
     * applies after the other and wins; equal numbers apply in id order. The user's files use
     * 89900 and up, so they apply after every plugin's contributor. `before` and `after` win over
     * the number: a contributor that must apply after another is moved to one past it (see
     * `Contribution.actualApplyOrder`). Any other number is refused when the contributor is added.
     */
    applyOrder?: number;
    /**
     * Plugins, contributor ids or wildcards this one runs and applies before. `"*"` means every
     * contributor that does not itself declare `before: ["*"]`. Default: its plugin's `before`.
     */
    before?: readonly string[];
    /**
     * Plugins, contributor ids or wildcards this one runs and applies after. `"*"` means every
     * contributor that does not itself declare `after: ["*"]`. Default: its plugin's `after`.
     */
    after?: readonly string[];
    /** More to watch than it reads; a change to any re-runs it. */
    monitors?: readonly Monitor[];
    /** Builds this contributor's patch. Must give the same result for the same input. */
    contribute(config: ConfigBuilder): void | Promise<void>;
}

/** Options for building a config. */
export interface BuildOptions {
    /** More contributors for this build only ("what if" builds). */
    extraContributors?: readonly ContributorDefinition[];
    /**
     * `reportBudgets` (`boolean = true`): `false` keeps the build's over-budget warning from being
     * printed. A front end passes it for a command that only prints text (help, version, completion),
     * where the warning is noise above the answer. The build is still timed (`--timings`).
     */
    reportBudgets?: boolean;
    /**
     * What the front end is about to run, when it read its command line before the config was built.
     * The engine keeps it for every later build in the same run, and contributors read it as
     * `config.plan`.
     */
    plan?: RunPlan;
}

/**
 * What a front end is about to run, read from its command line before the config was built.
 *
 * ```ts
 * { intent: buildDefinition }   // `sous build`
 * { intent: undefined }         // `sous --help`, `sous --version`: no intent runs
 * ```
 */
export interface RunPlan {
    /** The intent it will submit, or `undefined` when it runs none (help, the version). */
    readonly intent: IntentDefinition | undefined;
    /**
     * True when the command line asks for a dry run (`--dry-run`), so a contributor that would write
     * something while the config is built (a download into the store) writes nothing instead.
     */
    readonly dryRun?: boolean;
    /**
     * The values of the front end's global arguments the command line gave (`--debug`,
     * `--skip-sous-version-checks`, plugin-added ones), so the config build can honor them before
     * any chain starts. Absent when the front end read none.
     */
    readonly globals?: Readonly<Record<string, unknown>>;
    /**
     * The intent's input as the command line gave it, by input name, before defaults are applied
     * (`sous build --update` gives `{ update: true }`), so the config build can honor what the
     * command will do. Absent when the front end read none.
     */
    readonly input?: Readonly<Record<string, unknown>>;
}
