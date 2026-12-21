import { writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigError, IntentOutputs, type ItemList, jsonSchema, NonInteractiveError, NotFoundError, ReportEntryStyle, scriptedPrompter, type VariableSet } from "@sous-io/sous-plugin-api";
import type { CompilerPruneResult } from "@sous-io/sous-plugin-compiler/types";
import type { BuildResult, ClearResult, CompileCommandResult } from "../src/types.js";
import { entry, harness, plugin, target } from "./helpers.js";

/** Ported in spirit from src/test/integration/build-service.test.ts: the compiler's half moved to sous-plugin-compiler. */
describe("the build intent", () => {
    /**
     * A plain build prepares, compiles and prunes, through the compiler's intents by name.
     *
     * sous build; // -> compiler.compile {}, compiler.prune { dryRun: false }, ok: true
     */
    it("should prepare, compile and prune", async () => {
        const h = await harness();
        const result = await h.run<BuildResult>("build");

        expect(result).toMatchObject({ ok: true, dryRun: false, watching: false });
        expect(h.world.compileCalls).toEqual([{ reportEnd: false }]);
        expect(h.world.pruneCalls).toEqual([{ dryRun: false }]);
        expect(result.prepared.locked.unchanged).toBe(true);
    });

    /**
     * A plugin an active recipe requires (`recipes.requirements`), or the project's own
     * `requires.plugins`, that is missing stops the build before anything is prepared or compiled;
     * `--skip-plugin-checks` gets past it.
     *
     * recipes.requirements: [{ recipe: "tooling/lint", version: "1.4.0", plugins: { "@acme/sous-plugin-lint": "^2.0.0" } }]
     * sous build  // -> stops: "tooling/lint 1.4.0 requires the Sous plugin @acme/sous-plugin-lint ^2.0.0, ..."
     */
    it("should stop before writing anything when a required plugin is missing", async () => {
        const keys = plugin("test-requirement-keys", (sous) => {
            sous.entities.add("config-key", { id: "recipes", schema: jsonSchema({}) });
            sous.entities.add("config-key", { id: "requires", schema: jsonSchema({}) });
        });
        const lint = { recipe: "tooling/lint", version: "1.4.0", file: "tooling/lint/sous.recipe.yaml", plugins: { "@acme/sous-plugin-lint": "^2.0.0" } };
        const h = await harness({ world: (world) => void (world.config = { recipes: { requirements: [lint] } }), extra: [keys] });

        await expect(h.run("build")).rejects.toThrow("tooling/lint 1.4.0 requires the Sous plugin @acme/sous-plugin-lint ^2.0.0, which is not installed in this project.");
        expect(h.world.resolveCalls).toEqual([]);
        expect(h.world.compileCalls).toEqual([]);

        const skipped = await h.engine.submit({ intent: "build", input: {} }, { reporter: h.reporter, globals: { "skip-plugin-checks": true } });

        expect(skipped.toPlain()).toMatchObject({ ok: true });

        const project = await harness({ world: (world) => void (world.config = { requires: { plugins: { "@acme/sous-plugin-x": "^1.0.0" } } }), extra: [keys] });

        await expect(project.run("build")).rejects.toThrow("This project requires the Sous plugin @acme/sous-plugin-x ^1.0.0, via test-config, which is not installed in this project.");
    });

    /**
     * When build.prepare locks a new subscription, the build refreshes the config before it
     * compiles, so the compile sees the recipes the lockfile now pins (ctx.refreshConfig()).
     *
     * subscriptions: { acme: {} }, lockfile empty; sous build; // -> compiled with the new config
     */
    it("should compile with a refreshed config when preparing changed the lockfile", async () => {
        const seen: number[] = [];
        const h = await harness({
            world: (world) => {
                world.config = { subscriptions: { acme: {} } };
                world.published = { "acme/jira": { repo: "acme", namespace: "acme", version: "1.0.0" } };
            },
            extra: [plugin("test-watcher", (sous) => sous.on("compiler.compile.before", (_event, ctx) => void seen.push(ctx.config.buildNumber)))],
        });
        const before = h.engine.config.buildNumber;
        const result = await h.run<BuildResult>("build");

        expect(result.prepared.locked.added).toEqual([{ key: "acme/jira", to: "1.0.0" }]);
        expect(seen).toHaveLength(1);
        expect(seen[0]).toBeGreaterThan(before);
        expect(h.reporter.messages.map((entry) => entry.message).join("\n")).not.toContain("compiled from the next build on");
    });

    /**
     * A compile error fails the build and skips the prune; the next build can succeed.
     *
     * sous build; // -> ok: false, no prune
     */
    it("should return ok false on a compile error and let the next build succeed", async () => {
        const h = await harness();
        let ok = false;

        h.world.compileResult = () => ({ ok, outputs: [], problems: [{ level: "error", message: "bad include" }], durationMs: 1 });

        const failed = await h.engine.submit({ intent: "build", input: { dryRun: true } }, { reporter: h.reporter });

        expect(failed.exitCode).toBe(1);
        expect(failed.toPlain()).toMatchObject({ ok: false, watching: false });
        // The Command Variables open the output as a report (standard error), not after "Done." in the result.
        expect(failed.toArray().map((output) => output.title)).toEqual([undefined]);
        const [variables] = h.reporter.styled(ReportEntryStyle.CommandVariables);
        expect((variables!.message as VariableSet).toObject()).toMatchObject({ "Dry Run": true });
        expect(h.reporter.messages.indexOf(variables!)).toBe(0);
        expect(h.reporter.styled(ReportEntryStyle.OperationSummary).map((entry) => entry.message)).toEqual(["Files: 0 would be written, 0 unchanged."]);
        expect((await h.run<BuildResult>("build")).ok).toBe(false);
        expect(h.world.pruneCalls).toEqual([]);

        ok = true;
        expect((await h.run<BuildResult>("build")).ok).toBe(true);
        expect(h.world.pruneCalls).toHaveLength(1);
    });

    /**
     * --no-compile only prunes; --no-prune only compiles.
     *
     * sous build --no-compile; // -> no compile call
     */
    it("should skip the compile or the prune step when asked", async () => {
        const h = await harness();

        await h.run("build", { noCompile: true });
        expect(h.world.compileCalls).toEqual([]);
        expect(h.world.pruneCalls).toHaveLength(1);

        await h.run("build", { noPrune: true });
        expect(h.world.compileCalls).toHaveLength(1);
        expect(h.world.pruneCalls).toHaveLength(1);
    });

    /**
     * A dry run passes dryRun on, writes no lockfile and restores nothing, but checks upstream as
     * the real build would (the index cache keeps what it reads in memory during a dry run).
     *
     * sous build --dry-run; // -> compile { dryRun: true }, prune { dryRun: true }, one upstream check
     */
    it("should write nothing on a dry run", async () => {
        const h = await harness({
            world: (world) => {
                world.config = { subscriptions: { acme: {} } };
                world.published = { "acme/jira": { repo: "acme", namespace: "acme", version: "1.0.0" } };
            },
        });
        const result = await h.run<BuildResult>("build", { dryRun: true });

        expect(result.dryRun).toBe(true);
        expect(h.world.compileCalls).toEqual([{ dryRun: true, reportEnd: false }]);
        expect(h.world.pruneCalls).toEqual([{ dryRun: true }]);
        expect(h.world.lockWrites).toEqual([expect.objectContaining({ dryRun: true })]);
        expect(h.world.restoreCalls).toEqual([]);
        expect(h.world.indexCalls).toBe(1);
    });

    /**
     * --rebuild removes everything written before, then compiles every output.
     *
     * sous build --rebuild; // -> prune { all: true }, compile { rebuild: true }, prune { dryRun: false }
     */
    it("should start from a clean slate on --rebuild", async () => {
        const h = await harness();

        await h.run("build", { rebuild: true, strict: true });
        expect(h.world.pruneCalls).toEqual([{ all: true }, { dryRun: false }]);
        expect(h.world.compileCalls).toEqual([{ strict: true, rebuild: true, reportEnd: false }]);
    });

    /**
     * A partial rebuild (watch mode) prepares nothing and compiles only what the files reach.
     *
     * build { changedFiles: ["/p/AGENTS.md"] }; // -> compile { changedFiles }, no build.prepared
     */
    it("should prepare nothing on a partial rebuild", async () => {
        const h = await harness();
        const result = await h.run<BuildResult>("build", { changedFiles: ["/p/AGENTS.md"] });

        expect(h.world.compileCalls).toEqual([{ changedFiles: ["/p/AGENTS.md"], reportEnd: false }]);
        expect(h.world.resolveCalls).toEqual([]);
        expect(result.prepared.seeded).toEqual([]);
    });

    /**
     * One line per skipped recipe, saying why, and how many of its outputs were pruned.
     *
     * $ sous build
     * Skipped tool-usage/automated-browser-tasks: its subscription is switched off (conf.d/610-mac.jsonc).
     * Pruned 2 outputs it had written.
     */
    it("should report each skipped recipe and the outputs pruned for it", async () => {
        const h = await harness({
            world: (world) => {
                world.skipped = [
                    { key: "tool-usage/automated-browser-tasks", reason: "subscription-disabled", setBy: "conf.d/610-mac.jsonc", message: "" },
                    { key: "acme/other", reason: "untrusted", message: "Its repository is not trusted." },
                ];
                world.state.files = [entry("/p/a.md", "tool-usage/automated-browser-tasks"), entry("/p/b.md", "tool-usage/automated-browser-tasks"), entry("/p/c.md")];
                world.pruneResult = () => ({ removed: ["/p/a.md", "/p/b.md", "/p/c.md"], dirsRemoved: [], dryRun: false });
            },
        });

        await h.run("build");

        const notes = h.reporter.at("notice");

        expect(notes).toContain("Skipped tool-usage/automated-browser-tasks: its subscription is switched off (conf.d/610-mac.jsonc).");
        expect(notes).toContain("Pruned 2 outputs it had written.");
        expect(notes).toContain("Skipped acme/other: its repository is not trusted.");
    });

    /**
     * A switched-off recipe that switched-on recipes depend on is still built; the build says so
     * in one line (#204 bug 24).
     *
     * $ sous build
     * acme/base is switched off but still built: acme/gadget and acme/widget depend on it.
     */
    it("should say when a switched-off recipe is still built", async () => {
        const message = "acme/base is switched off but still built: acme/gadget and acme/widget depend on it.";
        const h = await harness({
            world: (world) => {
                world.stillBuilt = [{ key: "acme/base", subscription: "acme/base", neededBy: ["acme/gadget", "acme/widget"], message }];
            },
        });

        await h.run("build");

        expect(h.reporter.at("notice")).toContain(message);
    });

    /**
     * Linked repositories are announced on every full build; required variables with no answer
     * are warned about.
     *
     * sous build; // -> warning "One repository is LINKED...", warning "1 required recipe variable..."
     */
    it("should announce linked repositories and unanswered variables", async () => {
        const h = await harness({
            world: (world) => {
                world.links = { acme: { repo: "acme", path: "/src/acme", origin: "existing", linkedAt: "", scope: "project" } as never };
                world.unanswered = [{ definition: { name: "jiraKey" }, recipe: { namespace: "acme", name: "jira" } } as never];
            },
        });

        await h.run("build");

        const warnings = h.reporter.at("warning").join("\n");

        expect(warnings).toContain("acme -> /src/acme");
        expect(warnings).toContain("jiraKey (asked by acme/jira)");
    });

    /**
     * A variable one version of a recipe defines and another version of it is asked instead is
     * warned about with the warning recipe-answers built, and the build carries on.
     *
     * sous build; // -> warning "The variable tone of support/base 2.0.0 cannot be answered alongside support/base 1.0.0, ..."
     */
    it("should warn about a variable a version of a recipe gets no answer for", async () => {
        const warning = "The variable tone of support/base 2.0.0 cannot be answered alongside support/base 1.0.0, so it is not asked and gets no answer.";
        const h = await harness({
            world: (world) => {
                world.unanswerable = [{ definition: { name: "tone" }, recipe: { namespace: "support", name: "base", version: "2.0.0" }, unanswerable: warning } as never];
            },
        });

        await h.run("build");

        expect(h.reporter.at("warning")).toContain(warning);
    });

    /**
     * A target with generateRuntimeContext gets the runtime context file written through
     * compiler.writer before anything compiles, with `${var}` in its settings substituted.
     *
     * runtimeContext: { outputPath: "${sousDir}/runtime/ctx.md", ... }; // -> written at <sousDir>/runtime/ctx.md
     */
    it("should write the runtime context file when a target asks for it", async () => {
        const h = await harness({
            world: (world) => {
                world.branch = "PT-9";
                world.config = {
                    compilation: { targets: [target({ entryPoint: "/p/AGENTS.md", generateRuntimeContext: true })] },
                    runtimeContext: { gitRoot: "${projectRoot}", outputPath: "${sousDir}/runtime/ctx.md", taskFileRoot: "${projectRoot}/tasks" },
                };
            },
        });
        const result = await h.run<BuildResult>("build");

        expect(result.runtimeContext?.file).toBe(path.join(h.project.sousDir, "runtime", "ctx.md"));
        expect(h.world.writes[0]?.content).toContain("Current git branch: `PT-9`");
        expect(h.world.writes[0]?.content).toContain("does not,\nyet, have a task file");
        expect(h.world.commits).toBe(1);
    });

    /**
     * A target asking for the runtime context with no runtimeContext set is warned about; a git
     * failure says "unknown".
     *
     * sous build; // -> warning "...the config sets no runtimeContext..."
     */
    it("should warn when the runtime context cannot be written as asked", async () => {
        const without = await harness({
            world: (world) => {
                world.config = { compilation: { targets: [target({ entryPoint: "/p/A.md", generateRuntimeContext: true })] } };
            },
        });

        await without.run("build");
        expect(without.reporter.at("warning").join("\n")).toContain("the config sets no runtimeContext");

        const noBranch = await harness({
            world: (world) => {
                world.branch = undefined;
                world.config = {
                    compilation: { targets: [target({ entryPoint: "/p/A.md", generateRuntimeContext: true })] },
                    runtimeContext: { gitRoot: "/r", outputPath: "/r/ctx.md", taskFileRoot: "/r" },
                };
            },
        });

        await noBranch.run("build");
        expect(noBranch.reporter.at("warning").join("\n")).toContain('says "unknown"');
    });

    /**
     * When git refuses to say the branch, the warning gives git's first error line (#204 bug 49).
     *
     * sous build; // -> warning '... says "unknown". Git said: fatal: detected dubious ownership ...'
     */
    it("should give git's reason when it cannot read the branch", async () => {
        const h = await harness({
            world: (world) => {
                world.branch = undefined;
                world.gitError = "fatal: detected dubious ownership in repository at '/r'\nTo add an exception for this directory, call:";
                world.config = {
                    compilation: { targets: [target({ entryPoint: "/p/A.md", generateRuntimeContext: true })] },
                    runtimeContext: { gitRoot: "/r", outputPath: "/r/ctx.md", taskFileRoot: "/r" },
                };
            },
        });

        await h.run("build");

        const warnings = h.reporter.at("warning").join("\n");

        expect(warnings).toContain(`says "unknown". Git said: fatal: detected dubious ownership in repository at '/r'`);
        expect(warnings).not.toContain("To add an exception");
    });

    /**
     * --watch refuses to start when another live process holds the PID file.
     *
     * sous build --watch; // -> "A watcher is already running for project '<name>' (PID 1)..."
     */
    it("should refuse to watch when a watcher is already running", async () => {
        const h = await harness({ plugin: { isProcessAlive: () => true } });

        writeFileSync(path.join(h.project.sousDir, "sous.pid"), "1");
        await expect(h.run("build", { watch: true })).rejects.toThrow(/A watcher is already running for project '.*' \(PID 1\)/u);
        expect(h.world.compileCalls).toEqual([]);
    });
});

describe("the build intent and retired recipes", () => {
    const retired = {
        key: "acme/widget",
        repo: "recipes",
        version: "0.1.2",
        requestedBy: ["project"],
        subscription: "acme/widget",
        replacements: [
            { key: "acme/gadget", ref: "recipes:acme/gadget", repo: "recipes", identity: "github.com/acme/recipes" },
            { key: "tools/widget", ref: "https://github.com/other/recipes/tools/widget", identity: "github.com/other/recipes" },
        ],
    };

    /** Stand-ins for `subscription.add` and `subscription.remove` that record what they were asked. */
    function subscriptions(calls: Array<{ intent: string; input: unknown }>) {
        return plugin("test-subscriptions", (sous) => {
            for (const intent of ["subscription.add", "subscription.remove"]) {
                sous.intents.add({
                    intent,
                    internal: true,
                    handle: async (input) => {
                        calls.push({ intent, input });

                        return IntentOutputs.of({});
                    },
                });
            }
        });
    }

    /**
     * With no terminal, a build never asks: it warns that the recipe was retired, names each
     * replacement (saying which repository the project has not added), and names the commands
     * that swap the subscription (#81, #178).
     */
    it("should warn and name the swap commands when it cannot ask", async () => {
        const calls: Array<{ intent: string; input: unknown }> = [];
        const h = await harness({ world: (world) => void (world.retired = [retired]), extra: [subscriptions(calls)] });

        await h.run<BuildResult>("build");

        const warnings = h.reporter.at("warning").join("\n");

        expect(warnings).toContain("The repository 'recipes' retired 'acme/widget'. This project still builds it at the pinned version, and it gets no more updates:");
        expect(warnings).toContain("Pinned version: 0.1.2");
        expect(warnings).toContain("Replacement: recipes:acme/gadget");
        expect(warnings).toContain("Replacement: https://github.com/other/recipes/tools/widget, in a repository this project has not added");
        expect(warnings).toContain("To swap it, run 'sous subscription remove acme/widget', then 'sous subscribe' with each replacement you want.");
        expect(calls).toEqual([]);
    });

    /**
     * In a terminal, each replacement is offered in turn; a yes subscribes to it (asking about a
     * repository the project has not added, which `subscription.add` does), and once one is added
     * the old subscription may be removed.
     *
     * answers: gadget yes, other no, remove yes
     * // -> subscription.add recipes:acme/gadget, subscription.remove acme/widget
     */
    it("should offer each replacement in a terminal, then the removal", async () => {
        const calls: Array<{ intent: string; input: unknown }> = [];
        const h = await harness({ world: (world) => void (world.retired = [retired]), extra: [subscriptions(calls)] });
        const prompter = scriptedPrompter([true, false, true]);

        await h.engine.submit({ intent: "build", input: {} }, { reporter: h.reporter, prompter });

        expect(prompter.asked).toEqual([
            "Subscribe to 'recipes:acme/gadget' in place of 'acme/widget'?",
            "Subscribe to 'https://github.com/other/recipes/tools/widget' in place of 'acme/widget'?",
            "Remove the subscription to 'acme/widget'?",
        ]);
        expect(calls).toEqual([
            { intent: "subscription.add", input: { ref: "recipes:acme/gadget", noBuild: true, yes: true } },
            { intent: "subscription.remove", input: { ref: "acme/widget", noBuild: true } },
        ]);
        expect(h.reporter.at("warning").join("\n")).not.toContain("To swap it");
    });

    /** Declining every replacement changes nothing, and the removal is not offered. */
    it("should change nothing when every replacement is declined", async () => {
        const calls: Array<{ intent: string; input: unknown }> = [];
        const h = await harness({ world: (world) => void (world.retired = [retired]), extra: [subscriptions(calls)] });
        const prompter = scriptedPrompter([false, false]);

        await h.engine.submit({ intent: "build", input: {} }, { reporter: h.reporter, prompter });

        expect(prompter.asked).toHaveLength(2);
        expect(calls).toEqual([]);
    });

    /**
     * A replacement under the same name (the recipe moved to another repository) takes the old
     * subscription's place when added, so removing the old one is not offered.
     */
    it("should not offer the removal when a same-named replacement took its place", async () => {
        const calls: Array<{ intent: string; input: unknown }> = [];
        const moved = { ...retired, replacements: [{ key: "acme/widget", ref: "https://github.com/other/recipes/acme/widget", identity: "github.com/other/recipes" }] };
        const h = await harness({ world: (world) => void (world.retired = [moved]), extra: [subscriptions(calls)] });
        const prompter = scriptedPrompter([true]);

        await h.engine.submit({ intent: "build", input: {} }, { reporter: h.reporter, prompter });

        expect(prompter.asked).toEqual(["Subscribe to 'https://github.com/other/recipes/acme/widget' in place of 'acme/widget'?"]);
        expect(calls).toEqual([{ intent: "subscription.add", input: { ref: "https://github.com/other/recipes/acme/widget", noBuild: true } }]);
    });

    /** A dry run never asks, even in a terminal. */
    it("should not ask on a dry run", async () => {
        const calls: Array<{ intent: string; input: unknown }> = [];
        const h = await harness({ world: (world) => void (world.retired = [retired]), extra: [subscriptions(calls)] });
        const prompter = scriptedPrompter([]);

        await h.engine.submit({ intent: "build", input: { dryRun: true } }, { reporter: h.reporter, prompter });

        expect(prompter.asked).toEqual([]);
        expect(h.reporter.at("warning").join("\n")).toContain("To swap it");
    });
});

describe("the build intent with --latest and --update", () => {
    /** A stand-in for `update` that records what it was asked and returns `result` with one sentence shown. */
    function updater(calls: unknown[], result: Record<string, unknown> = {}) {
        return plugin("test-update", (sous) => {
            sous.intents.add({
                intent: "update",
                internal: true,
                handle: async (input) => {
                    calls.push(input);

                    return IntentOutputs.of({ applied: false, nothingToUpdate: true, trusted: [], dryRun: false, followUps: [], ...result }, { summary: "Nothing to update." }) as never;
                },
            });
        });
    }

    /**
     * --latest has preparing read every index upstream, whatever its age.
     *
     * sous build --latest; // -> recipes.index-cache getAll({ latest: true })
     */
    it("should read every index upstream before building with --latest", async () => {
        const h = await harness({
            world: (world) => {
                world.lockfile = { formatVersion: 1, repos: {}, recipes: { "acme/jira": { version: "1.0.0", repo: "acme", requestedBy: ["project"] } } } as never;
                world.indexes = { indexes: [{ repo: "acme", source: "network" } as never], failed: [] };
            },
        });

        await h.run<BuildResult>("build", { latest: true });

        expect(h.world.indexOptions).toEqual([{ latest: true }]);
    });

    /**
     * --update runs the update intent first, passing on its flags and --dry-run and telling it the
     * build follows, then builds once; the update's outputs come before the build's data, which
     * carries the update's result. --latest is not repeated: the update has just read upstream.
     *
     * sous build --update --yes --answer a=1 --latest
     * // -> update { buildFollows: true, yes: true, answer: ["a=1"] }, one compile, getAll({})
     */
    it("should run the update first, then build once", async () => {
        const calls: unknown[] = [];
        const h = await harness({
            world: (world) => {
                world.lockfile = { formatVersion: 1, repos: {}, recipes: { "acme/jira": { version: "1.0.0", repo: "acme", requestedBy: ["project"] } } } as never;
                world.indexes = { indexes: [{ repo: "acme", source: "network" } as never], failed: [] };
            },
            extra: [updater(calls)],
        });
        const outputs = await h.engine.submit({ intent: "build", input: { update: true, yes: true, answer: ["a=1"], latest: true } }, { reporter: h.reporter });
        const result = outputs.toPlain() as unknown as BuildResult;

        expect(calls).toEqual([{ buildFollows: true, yes: true, answer: ["a=1"] }]);
        expect(h.world.compileCalls).toHaveLength(1);
        expect(h.world.indexOptions).toEqual([{}]);
        expect(outputs.toArray().map((output) => output.summary)).toEqual(["Nothing to update.", undefined]);
        expect(result.ok).toBe(true);
        expect(result.update).toMatchObject({ nothingToUpdate: true });
        expect(h.reporter.styled(ReportEntryStyle.OperationStart).map((entry) => entry.message)).toContain("Building the project");
    });

    /**
     * --dry-run applies to both: the update is a dry run, and so is the build after it.
     *
     * sous build --update --dry-run; // -> update { dryRun: true, buildFollows: true }, compile { dryRun: true }
     */
    it("should pass a dry run on to the update and build as a dry run", async () => {
        const calls: unknown[] = [];
        const h = await harness({ extra: [updater(calls, { dryRun: true })] });

        await h.run<BuildResult>("build", { update: true, dryRun: true });

        expect(calls).toEqual([{ buildFollows: true, dryRun: true }]);
        expect(h.world.compileCalls).toEqual([{ dryRun: true, reportEnd: false }]);
        expect(h.world.lockWrites.every((write) => write.dryRun)).toBe(true);
    });

    /**
     * An update's flag without --update is an error naming the flag and --update, and nothing runs.
     *
     * sous build --yes; // -> "'--yes' answers the questions an update asks, so it needs '--update'."
     */
    it("should refuse an update's flag without --update", async () => {
        const h = await harness();

        await expect(h.run("build", { yes: true })).rejects.toThrow("'--yes' answers the questions an update asks, so it needs '--update'.");
        await expect(h.run("build", { acceptRecommendations: true, answer: ["a=1"] })).rejects.toThrow(
            "'--answer', '--accept-recommendations' answer the questions an update asks, so they need '--update'.",
        );
        expect(h.world.compileCalls).toEqual([]);
    });
});

describe("the compile intent", () => {
    /**
     * compile compiles every target, without preparing or pruning.
     *
     * sous compile --strict; // -> compiler.compile { strict: true, reportEnd: false }; no prune, no resolve
     */
    it("should compile without preparing or pruning", async () => {
        const h = await harness({
            world: (world) => {
                world.config = { subscriptions: { acme: {} }, compilation: { targets: [target({ entryPoint: "/p/A.md" })] } };
                world.published = { "acme/jira": { repo: "acme", namespace: "acme", version: "1.0.0" } };
            },
        });
        const result = await h.run<CompileCommandResult>("compile", { strict: true });

        expect(result.ok).toBe(true);
        expect(h.world.compileCalls).toEqual([{ strict: true, reportEnd: false }]);
        expect(h.world.pruneCalls).toEqual([]);
        expect(h.world.resolveCalls).toEqual([]);
    });

    /**
     * With no compilation targets, compile fails as before the refactor.
     *
     * sous compile; // -> ConfigError "No compilation config found in <config>."
     */
    it("should fail when there is nothing to compile", async () => {
        const h = await harness();

        await expect(h.run("compile")).rejects.toThrow(ConfigError);
        await expect(h.run("compile")).rejects.toThrow(/No compilation config found in .*sous\.config\.jsonc/u);
    });
});

describe("the prune intent", () => {
    /**
     * prune is the build path with compiling switched off: it prepares, then prunes.
     *
     * sous prune --dry-run; // -> compiler.prune { dryRun: true }, no compile
     */
    it("should prepare and prune without compiling", async () => {
        const h = await harness({
            world: (world) => {
                world.pruneResult = (input) => ({ removed: ["/p/old.md"], dirsRemoved: [], dryRun: input.dryRun === true });
            },
        });
        const result = await h.run<CompilerPruneResult>("prune", { dryRun: true });

        expect(result).toEqual({ removed: ["/p/old.md"], dirsRemoved: [], dryRun: true });
        expect(h.world.compileCalls).toEqual([]);
    });
});

describe("the clear intent", () => {
    const withState = (h: Awaited<ReturnType<typeof harness>>) => {
        writeFileSync(h.world.statePath, "{}");
        h.world.state.files = [entry("/p/a.md"), entry("/p/b.md")];
        h.world.state.dirs = ["/p/dir"];
    };

    /**
     * With no state file there is nothing to clear, and the error says how to recover.
     *
     * sous clear; // -> "No state file found at <path>. Run 'sous build' first, then 'sous clear' to recover."
     */
    it("should fail when there is no state file", async () => {
        const h = await harness();

        await expect(h.run("clear", { force: true })).rejects.toThrow(NotFoundError);
        await expect(h.run("clear", { force: true })).rejects.toThrow(/Run 'sous build' first, then 'sous clear' to recover\./u);
    });

    /**
     * Without --force it asks, naming the counts and the project; a "no" removes nothing.
     *
     * sous clear; // "Delete 2 file(s) and 1 director(ies) for '<project>'?" -> no -> "Aborted."
     */
    it("should ask first and stop when the answer is no", async () => {
        const h = await harness();

        withState(h);

        const prompter = scriptedPrompter([false]);
        const outputs = await h.engine.submit({ intent: "clear", input: {} }, { reporter: h.reporter, prompter });
        const result = outputs.toPlain() as unknown as ClearResult;

        expect(prompter.asked).toEqual([`Delete 2 file(s) and 1 director(ies) for '${path.basename(h.project.root)}'?`]);
        expect(result.confirmed).toBe(false);
        expect(h.world.pruneCalls).toEqual([]);
        expect(outputs.toArray().map((output) => output.summary)).toEqual(["Aborted."]);
    });

    /**
     * The removed files are the result: a list of the files, a list of the directories, then the
     * summary sentence holding the data.
     *
     * sous clear --force; // -> "Files removed", "Directories removed", "Removed 2 files and 1 directory."
     */
    it("should return the removed files as lists, not as progress", async () => {
        const h = await harness();

        withState(h);
        h.world.pruneResult = () => ({ removed: ["/p/a.md", "/p/b.md"], dirsRemoved: ["/p/dir"], dryRun: false });

        const outputs = await h.engine.submit({ intent: "clear", input: { force: true } }, { reporter: h.reporter });
        const all = outputs.toArray();

        expect((all[0]?.result as ItemList).items).toEqual(["/p/a.md", "/p/b.md"]);
        expect((all[0]?.result as ItemList).title).toBe("Files removed");
        expect((all[1]?.result as ItemList).items).toEqual(["/p/dir"]);
        expect(all[2]?.summary).toBe("Removed 2 files and 1 directory.");
    });

    /**
     * --force removes everything through compiler.prune with `all`, asking nothing; with no way
     * to ask, the error names --force.
     *
     * sous clear --force; // -> compiler.prune { all: true }
     */
    it("should clear without asking when forced, and name --force when it cannot ask", async () => {
        const h = await harness();

        withState(h);
        await expect(h.run("clear")).rejects.toThrow(NonInteractiveError);
        await expect(h.run("clear")).rejects.toThrow(/--force/u);

        h.world.pruneResult = () => ({ removed: ["/p/a.md", "/p/b.md"], dirsRemoved: ["/p/dir"], dryRun: false });

        const result = await h.run<ClearResult>("clear", { force: true });

        expect(result).toEqual({ removed: ["/p/a.md", "/p/b.md"], dirsRemoved: ["/p/dir"], dryRun: false, confirmed: true });
        expect(h.world.pruneCalls).toEqual([{ all: true, report: false }]);
    });
});

describe("the intents' CLI declarations", () => {
    /**
     * Every flag of the old commands survives: build -w, compile -w, clear -f/--yes.
     *
     * engine.handle.intents.get("clear").definition.cli.flags.force; // -> { short: "f", aliases: ["yes"] }
     */
    it("should keep the old commands' short flags and aliases", async () => {
        const h = await harness();
        const intents = h.engine.handle.intents;

        expect(intents.get("build")?.definition.cli?.flags?.watch).toEqual({ short: "w" });
        expect(intents.get("compile")?.definition.cli?.flags?.watch).toEqual({ short: "w" });
        expect(intents.get("clear")?.definition.cli?.flags?.force).toEqual({ short: "f", aliases: ["yes"] });
        expect(intents.get("build.prepare")?.definition.internal).toBe(true);
        expect(intents.get("build.watch")?.definition.background).toBe(true);
    });
});

/** Ported from src/test/integration/memories-warning.test.ts: the check moved from the old build service. */
describe("the unincluded-memory warning", () => {
    const memory = { recipe: "communication/tone", name: "tone.md", path: "/does/not/exist/tone.md" };

    /**
     * A full build whose compile read no memory file warns once, naming the file.
     *
     * compile read nothing -> "1 memory ... is not included in any output"
     */
    it("should warn after a full build when no output includes a memory", async () => {
        const h = await harness({
            world: (world) => {
                world.memories = [memory];
                world.compileResult = () => ({ ok: true, outputs: [], problems: [], included: [], durationMs: 1 });
            },
        });

        await h.run("build");

        const text = h.reporter.at("warning").join("\n");

        expect(text).toContain("1 memory published by your subscribed recipes is not included in any output");
        expect(text).toContain("communication/tone: memories/tone.md");
    });

    /**
     * A memory the compile read is silent, and so is a partial build or a failed compile.
     *
     * compile read tone.md -> no warning
     */
    it("should stay silent when the memory was included, the build was partial, or the compile failed", async () => {
        const included = await harness({
            world: (world) => {
                world.memories = [memory];
                world.compileResult = () => ({ ok: true, outputs: [], problems: [], included: [memory.path], durationMs: 1 });
            },
        });
        const partial = await harness({
            world: (world) => {
                world.memories = [memory];
                world.compileResult = () => ({ ok: true, outputs: [], problems: [], included: [], durationMs: 1 });
            },
        });
        const failed = await harness({
            world: (world) => {
                world.memories = [memory];
                world.compileResult = () => ({ ok: false, outputs: [], problems: [], included: [], durationMs: 1 });
            },
        });

        await included.run("build");
        await partial.run("build", { changedFiles: ["a.md"] });
        await failed.run("build");

        for (const h of [included, partial, failed]) {
            expect(h.reporter.at("warning").join("\n")).not.toContain("not included in any output");
        }
    });
});
