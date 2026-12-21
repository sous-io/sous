/**
 * Stand-ins for the plugins sous-plugin-build runs by name (compiler, recipes, recipe-answers, git,
 * host, variables), each backed by a plain {@link World} a test changes, so the build's own
 * orchestration is what is tested.
 */

import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createEngine, type Engine } from "@sous-io/sous-lib-core";
import {
    IntentOutputs,
    BufferedReporter,
    definePlugin,
    jsonSchema,
    type PluginDefinition,
    type Prompter,
    type ProjectInfo,
    type Sous,
    type VariableEntry,
} from "@sous-io/sous-plugin-api";
import type {
    CompilationTarget,
    CompileInput,
    CompileResult,
    CompilerPruneInput,
    CompilerPruneResult,
    StateFile,
    StateFileEntry,
    WrittenFile,
    WriteOptions,
} from "@sous-io/sous-plugin-compiler/types";
import type { Memory } from "@sous-io/sous-plugin-memories/types";
import type { DefinedVariable } from "@sous-io/sous-plugin-recipe-answers/types";
import type {
    ActiveRecipeEntity,
    CachedIndex,
    HeldBackVersion,
    IndexReadFailure,
    LockDiff,
    RecipesLock,
    ResolvedLink,
    ResolvedRecipe,
    ResolveOptions,
    RestoreReport,
    RetiredRecipe,
    SkippedRecipe,
    StillBuiltRecipe,
    VersionChangeRequest,
} from "@sous-io/sous-plugin-recipes/types";
import { RecipesVersionsService, versionSettingsInputOf } from "@sous-io/sous-plugin-recipes";
import { createBuildPlugin, type BuildPluginOptions } from "../src/index.js";
import packageJson from "../package.json" with { type: "json" };

type Lockfile = ReturnType<RecipesLock["read"]>;

/** Everything the stand-ins read and record. */
export interface World {
    config: Record<string, unknown>;
    // compiler
    compileCalls: CompileInput[];
    pruneCalls: CompilerPruneInput[];
    compileResult: (input: CompileInput) => CompileResult;
    pruneResult: (input: CompilerPruneInput) => CompilerPruneResult;
    state: StateFile;
    statePath: string;
    writes: Array<{ file: string; content: string; options: WriteOptions }>;
    commits: number;
    aliases: Record<string, string[]>;
    // recipes
    lockfile: Lockfile;
    lockWrites: Array<{ lockfile: Lockfile; dryRun: boolean }>;
    resolveCalls: ResolveOptions[];
    /**
     * The newest version of each key, its holders (`["project"]` when left out) and the newest
     * version pinned for each holder alone; a resolve keeps what `keep` and `keepPins` name.
     */
    published: Record<string, { repo: string; version: string; namespace: string; requestedBy?: string[]; pins?: Record<string, string> }>;
    /** The keys every resolve reports as unreadable: their manifests could not be read. */
    unreadable: string[];
    /** What every resolve reports it held back, because this Sous cannot use a newer version. */
    heldBack?: HeldBackVersion[];
    /** An error every resolve throws instead of resolving. */
    resolveError?: unknown;
    restoreCalls: Array<{ keys?: readonly string[] }>;
    restoreReport: RestoreReport;
    /** What `recipes.lock` says its repositories retired. */
    retired: RetiredRecipe[];
    /** The summary `recipes.changes` gives each update, keyed `<key> <from> <to>`; none when left out. */
    changeSummaries: Record<string, VariableEntry[]>;
    /** The hash of each repository's cached index, which `withIndexHashes` fills in. */
    indexHashes: Record<string, string>;
    indexes: { indexes: CachedIndex[]; failed: IndexReadFailure[] };
    indexCalls: number;
    /** The options of each `getAll` call, in order. */
    indexOptions: Array<{ latest?: boolean }>;
    /** Repositories whose stale fallback was already reported. */
    staleNoticed: Set<string>;
    active: ActiveRecipeEntity[];
    skipped: SkippedRecipe[];
    stillBuilt: StillBuiltRecipe[];
    links: Record<string, ResolvedLink>;
    // memories
    memories: Memory[];
    // recipe-answers
    unanswered: DefinedVariable[];
    unanswerable: DefinedVariable[];
    // git
    branch: string | undefined;
    /** What git prints on standard error when asked for the branch and it cannot tell. */
    gitError?: string;
}

/** A fresh world for a project root. */
export function newWorld(root: string): World {
    return {
        config: {},
        compileCalls: [],
        pruneCalls: [],
        compileResult: () => ({ ok: true, outputs: [], problems: [], durationMs: 1 }),
        pruneResult: (input) => ({ removed: [], dirsRemoved: [], dryRun: input.dryRun === true }),
        state: { lastBuild: "", resolvedVars: {}, dirs: [], files: [] },
        statePath: path.join(root, ".sous", ".state.json"),
        writes: [],
        commits: 0,
        aliases: {},
        lockfile: { formatVersion: 1, repos: {}, recipes: {} } as unknown as Lockfile,
        lockWrites: [],
        resolveCalls: [],
        published: {},
        unreadable: [],
        restoreCalls: [],
        restoreReport: { restored: [], alreadyPresent: [], failed: [] },
        retired: [],
        changeSummaries: {},
        indexHashes: {},
        indexes: { indexes: [], failed: [] },
        indexCalls: 0,
        indexOptions: [],
        staleNoticed: new Set(),
        active: [],
        skipped: [],
        stillBuilt: [],
        links: {},
        memories: [],
        unanswered: [],
        unanswerable: [],
        branch: "main",
    };
}

/** A temporary project with a `.sous/` directory. */
export function tempProject(): ProjectInfo {
    const root = mkdtempSync(path.join(tmpdir(), "sous-build-"));
    const sousDir = path.join(root, ".sous");

    mkdirSync(sousDir, { recursive: true });

    return { root, sousDir, configPath: path.join(sousDir, "sous.config.jsonc"), confDir: path.join(sousDir, "conf.d") };
}

export function plugin(name: string, register: (sous: Sous) => void): PluginDefinition {
    return definePlugin({ name, version: packageJson.version, register });
}

const anything = jsonSchema({});

/** The diff between two lockfiles, by version. */
export function diffLocks(before: Lockfile, after: Lockfile): LockDiff {
    const added = Object.keys(after.recipes)
        .filter((key) => !before.recipes[key])
        .map((key) => ({ key, to: after.recipes[key]!.version }));
    const removed = Object.keys(before.recipes)
        .filter((key) => !after.recipes[key])
        .map((key) => ({ key, from: before.recipes[key]!.version }));
    const updated = Object.keys(after.recipes)
        .filter((key) => before.recipes[key] && before.recipes[key]!.version !== after.recipes[key]!.version)
        .map((key) => ({ key, from: before.recipes[key]!.version, to: after.recipes[key]!.version }));

    return { added, removed, updated, changed: [], reposAdded: [], reposRemoved: [], unchanged: added.length + removed.length + updated.length === 0 };
}

/** The stand-in plugins. */
export function standIns(world: World): PluginDefinition[] {
    const variables = plugin("@sous-io/sous-plugin-variables", (sous) => {
        sous.entities.add("config-key", { id: "_vars", schema: anything });
        sous.services.add("variables.resolver", (config, ctx) => {
            const scope = (): Record<string, string> => ({
                projectRoot: ctx.project?.root ?? "",
                sousDir: ctx.project?.sousDir ?? "",
                ...((config.get("_vars") as Record<string, string> | undefined) ?? {}),
            });
            const substitute = (text: string, values: Readonly<Record<string, string>>) =>
                text.replace(/\$\{(\w+)\}/gu, (whole, name: string) => values[name] ?? whole);

            return {
                substitute,
                substituteStrict: (text: string, values: Readonly<Record<string, string>>) => substitute(text, values),
                normalizePath: (value: string) => path.normalize(value),
                scope: () => scope(),
            } as never;
        });
    });

    const host = plugin("@sous-io/sous-plugin-host", (sous) => {
        sous.services.add(
            "host.globs",
            () =>
                ({
                    isMatch: (file: string, pattern: string | readonly string[]) =>
                        [pattern].flat().some((one) => path.matchesGlob(file, one)),
                    hasGlob: (text: string) => /[*?[{]/u.test(text),
                    staticBase: (pattern: string) => {
                        const parts = pattern.split("/");
                        const index = parts.findIndex((part) => /[*?[{]/u.test(part));

                        return index === -1 ? path.dirname(pattern) : parts.slice(0, index).join("/") || "/";
                    },
                    toPosix: (value: string) => value.split(path.sep).join("/"),
                }) as never,
            { lifetime: "singleton" },
        );
    });

    const git = plugin("@sous-io/sous-plugin-git", (sous) => {
        sous.services.add(
            "git.runner",
            () =>
                ({
                    currentBranch: async () => world.branch,
                    run: async (args: readonly string[]) => ({ args, exitCode: world.branch === undefined ? 128 : 0, stdout: world.branch ?? "", stderr: world.gitError ?? "", durationMs: 0 }),
                }) as never,
            { lifetime: "singleton" },
        );
    });

    const compiler = plugin("@sous-io/sous-plugin-compiler", (sous) => {
        sous.entities.add("config-key", { id: "compilation", schema: anything });
        sous.entities.add("config-key", { id: "_aliases", schema: anything });
        sous.services.add("compiler.state", () => ({
            path: () => world.statePath,
            read: () => world.state,
            entries: () => world.state.files,
            filesFrom: (filter: { recipe?: string }) => world.state.files.filter((entry) => entry.origin?.recipe === filter.recipe),
            isTracked: (file: string) => world.state.files.some((entry) => entry.dest === file),
        }));
        sous.services.add("compiler.writer", () => ({
            write: async (file: string, content: string, options: WriteOptions): Promise<WrittenFile> => {
                world.writes.push({ file, content, options });

                return { file, action: options.dryRun ? "would-create" : "created", bytes: content.length };
            },
            remove: async () => ({ removed: [], dirsRemoved: [] }),
            commit: async () => {
                world.commits += 1;
            },
        }));
        sous.services.add("compiler.aliases", () => ({
            all: () => world.aliases,
            get: (name: string) => world.aliases[name],
            split: (value: string) => {
                const alias = Object.keys(world.aliases).find((name) => value.startsWith(`${name}/`));

                return alias ? { alias, rest: value.slice(alias.length + 1) } : undefined;
            },
        }));
        sous.intents.add({
            intent: "compiler.compile",
            internal: true,
            handle: async (input) => {
                world.compileCalls.push(input);

                return IntentOutputs.of(world.compileResult(input));
            },
        });
        sous.intents.add({
            intent: "compiler.prune",
            internal: true,
            handle: async (input) => {
                world.pruneCalls.push(input);

                return IntentOutputs.of(world.pruneResult(input));
            },
        });
    });

    const recipes = plugin("@sous-io/sous-plugin-recipes", (sous) => {
        for (const id of ["repos", "subscriptions", "versions", "store"]) {
            sous.entities.add("config-key", { id, schema: anything });
        }

        const resolve = async (options: ResolveOptions = {}) => {
            // The run's switches (`checks`) are the chain's whole ctx; tests look at whether one was passed.
            const { checks, ...recorded } = options;

            world.resolveCalls.push({ ...recorded, ...(checks === undefined ? {} : { checks: "passed" as never }) });

            if (world.resolveError !== undefined) {
                throw world.resolveError;
            }

            const resolved = Object.entries(world.published).map(([key, published]) => ({
                key,
                namespace: published.namespace,
                name: key.split("/")[1]!,
                repo: published.repo,
                version: options.keep?.[key] ?? published.version,
                requestedBy: published.requestedBy ?? ["project"],
                ...(published.pins === undefined
                    ? {}
                    : { pins: Object.entries(published.pins).map(([holder, version]) => ({ holder, version: options.keepPins?.[key]?.[holder] ?? version })) }),
            })) as unknown as ResolvedRecipe[];

            return { resolved, missingRepos: [], unreadable: [...world.unreadable], cycles: [], ...(world.heldBack === undefined ? {} : { heldBack: world.heldBack }) };
        };

        sous.services.add("recipes.changes", () => ({
            between: (request: VersionChangeRequest) => ({ key: request.key, repo: "r", from: request.from, to: request.to, summary: world.changeSummaries[`${request.key} ${request.from} ${request.to}`] ?? [] }),
            ofDiff: () => [],
        }));
        sous.services.add("recipes.lock", () => ({
            path: () => "/lock",
            overridePath: () => "/override-lock",
            inPlace: () => true,
            read: () => world.lockfile,
            write: async (lockfile: Lockfile, options: { dryRun?: boolean } = {}) => {
                const diff = diffLocks(world.lockfile, lockfile);

                world.lockWrites.push({ lockfile, dryRun: options.dryRun === true });

                if (!options.dryRun) {
                    world.lockfile = lockfile;
                }

                return diff;
            },
            diff: diffLocks,
            exists: () => true,
            retired: () => world.retired,
            migratedVersion: () => world.lockfile.migratedVersion,
            setMigratedVersion: async (version: string) => {
                world.lockfile = { ...world.lockfile, migratedVersion: version };
            },
            fromResolved: (resolved: readonly ResolvedRecipe[], previous?: Lockfile) =>
                ({
                    formatVersion: 1,
                    repos: previous?.repos ?? {},
                    recipes: Object.fromEntries(
                        resolved.map((recipe) => [recipe.key, { repo: recipe.repo, version: recipe.version, hash: "h", requestedBy: ["project"], kind: "subscribes" }]),
                    ),
                }) as unknown as Lockfile,
            withIndexHashes: (lockfile: Lockfile) => {
                const missing = Object.keys(lockfile.repos).filter((name) => lockfile.repos[name]!.indexHash === undefined && world.indexHashes[name] !== undefined);

                if (missing.length === 0) {
                    return lockfile;
                }

                const repos = Object.fromEntries(
                    Object.entries(lockfile.repos).map(([name, entry]) => [name, missing.includes(name) ? { ...entry, indexHash: world.indexHashes[name] } : entry]),
                );

                return { ...lockfile, repos } as Lockfile;
            },
            restore: async (options: { keys?: readonly string[] } = {}) => {
                world.restoreCalls.push(options);

                return world.restoreReport;
            },
            get: (key: string) => world.lockfile.recipes[key],
            held: (lockfile: Lockfile, except: Iterable<string> = []) => {
                const skipped = new Set(except);

                return { keep: Object.fromEntries(Object.entries(lockfile.recipes).filter(([key]) => !skipped.has(key)).map(([key, entry]) => [key, entry.version])), keepPins: {} };
            },
        }));
        // The real service, over the stand-in config and lockfile.
        sous.services.add("recipes.versions", (config) => new RecipesVersionsService(() => versionSettingsInputOf(config), () => world.lockfile), { lifetime: "config" });
        sous.services.add("recipes.resolver", () => ({
            resolve: async () => resolve(),
            resolveSubscriptions: resolve,
            subscriptionRequest: () => {
                throw new Error("not used");
            },
            reachable: () => [],
        }));
        sous.services.add("recipes.active", () => ({
            list: () => world.active,
            get: (key: string) => world.active.find((recipe) => recipe.id === key),
            skipped: () => world.skipped,
            switchedOffButBuilt: () => world.stillBuilt,
            contents: () => [],
            variables: () => [],
        }));
        sous.services.add("recipes.index-cache", () => ({
            getAll: async (options?: { latest?: boolean }) => {
                world.indexCalls += 1;
                world.indexOptions.push(options ?? {});

                return world.indexes;
            },
            firstStaleNotice: (repo: string) => {
                if (world.staleNoticed.has(repo)) {
                    return false;
                }

                world.staleNoticed.add(repo);

                return true;
            },
        }) as never);
        sous.services.add("recipes.links", () => ({ all: () => world.links }) as never);
    });

    const answers = plugin("@sous-io/sous-plugin-recipe-answers", (sous) => {
        sous.services.add("recipe-answers.answers", () => ({
            get: () => ({ merged: {}, byRecipe: {}, unanswered: world.unanswered, unanswerable: world.unanswerable, emptyAnswers: [], secrets: new Set<string>() }),
            forRecipe: () => ({}),
        }));
    });

    const memories = plugin("@sous-io/sous-plugin-memories", (sous) => {
        sous.services.add("memories.selection", () => ({
            selected: () => world.memories,
            forTarget: () => world.memories,
            excluded: () => [],
        }));
    });

    const config = plugin("test-config", (sous) => {
        sous.config.contribute({
            id: "test-config",
            contribute(builder) {
                for (const [key, value] of Object.entries(world.config)) {
                    builder.atPath(key).setValue(value);
                }
            },
        });
    });

    return [host, variables, git, compiler, recipes, answers, memories, config];
}

/** An engine with sous-plugin-build and the stand-ins, its config built. */
export interface Harness {
    engine: Engine;
    world: World;
    project: ProjectInfo;
    reporter: BufferedReporter;
    run<T = unknown>(intent: string, input?: Record<string, unknown>, options?: { prompter?: Prompter }): Promise<T>;
}

/** Starts a harness. */
export async function harness(
    options: { world?: (world: World) => void; plugin?: BuildPluginOptions; project?: ProjectInfo; extra?: PluginDefinition[]; env?: Record<string, string> } = {},
): Promise<Harness> {
    const project = options.project ?? tempProject();
    const world = newWorld(project.root);

    options.world?.(world);

    const reporter = new BufferedReporter();
    const engine = createEngine({
        project,
        ...(options.env === undefined ? {} : { env: options.env }),
        builtIns: [...standIns(world), createBuildPlugin(options.plugin), ...(options.extra ?? [])],
        reporter: new BufferedReporter(),
    });

    await engine.buildConfig();

    return {
        engine,
        world,
        project,
        reporter,
        run: <T>(intent: string, input: Record<string, unknown> = {}, runOptions: { prompter?: Prompter } = {}) =>
            engine.submit({ intent, input }, { reporter, ...(runOptions.prompter ? { prompter: runOptions.prompter } : {}) }).then((outputs) => outputs.toPlain() as T),
    };
}

/** A state file entry. */
export function entry(dest: string, recipe?: string): StateFileEntry {
    return {
        dest,
        srcHash: "s",
        destHash: "d",
        size: 1,
        builtAt: "2026-10-29T00:00:00.000Z",
        ...(recipe ? { origin: { recipe } } : {}),
    };
}

/** A compilation target with one output. */
export function target(fields: Partial<CompilationTarget>): CompilationTarget {
    return { outputs: [{ destinationFile: "/out/AGENTS.md" }], ...fields };
}

/** A locked recipe. */
export function locked(version: string, repo = "acme") {
    return { repo, version, hash: "h", requestedBy: ["project"], kind: "subscribes" };
}
