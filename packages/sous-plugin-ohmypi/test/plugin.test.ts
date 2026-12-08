import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createEngine } from "@sous-io/sous-lib-core";
import { BufferedReporter, definePlugin, IntentOutputs, jsonSchema, type PluginDefinition } from "@sous-io/sous-plugin-api";
import type { HostProcesses } from "@sous-io/sous-plugin-host/types";
import harnessesPlugin from "@sous-io/sous-plugin-harnesses";
import ohMyPiPlugin from "../src/index.js";
import packageJson from "../package.json" with { type: "json" };

const dirs: string[] = [];

function tmp(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sous-ohmypi-"));

    dirs.push(dir);

    return dir;
}

/** Every interactive run, by command and arguments. */
const launched: Array<{ command: string; args: readonly string[]; cwd: string | undefined }> = [];

afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
    launched.splice(0);
});

/** A stand-in for `host.processes` that records interactive runs and starts nothing. */
const processes: HostProcesses = {
    run: () => {
        throw new Error("not used");
    },
    runSync: () => {
        throw new Error("not used");
    },
    runInteractive: async (command, args, options = {}) => {
        launched.push({ command, args, cwd: options.cwd });

        return { exitCode: 0, signal: null, durationMs: 0 };
    },
    which: async () => undefined,
};

const stubs: PluginDefinition[] = [
    definePlugin({
        name: "@sous-io/sous-plugin-host",
        version: packageJson.version,
        register: (sous) => sous.services.add("host.processes", () => processes, { lifetime: "singleton" }),
    }),
    definePlugin({
        name: "@sous-io/sous-plugin-build",
        version: packageJson.version,
        register: (sous) => sous.intents.add({ intent: "build", handle: () => IntentOutputs.of({ ok: true }) as never }),
    }),
    // The kinds sous-plugin-skills and sous-plugin-memories own.
    definePlugin({
        name: "@sous-io/sous-plugin-skills",
        version: packageJson.version,
        register: (sous) => sous.entities.define("skill-target", jsonSchema({ type: "object", required: ["id", "directory"] })),
    }),
    definePlugin({
        name: "@sous-io/sous-plugin-memories",
        version: packageJson.version,
        register: (sous) => sous.entities.define("memory-target", jsonSchema({ type: "object", required: ["id", "outputPath"] })),
    }),
    // sous.migrations, which sous-plugin-harnesses adds to; nothing is kept.
    definePlugin({
        name: "@sous-io/sous-plugin-migrations",
        version: packageJson.version,
        register: (sous) => sous.extensions.add("migrations", () => ({ add: () => undefined })),
    }),
];

/** A stand-in for the editor plugin: only its config key, which is what this plugin looks for. */
const editorStub = definePlugin({
    name: "@sous-io/sous-plugin-editor",
    version: packageJson.version,
    register: (sous) => sous.entities.add("config-key", { id: "editor", schema: jsonSchema({ type: "object" }) }),
});

/**
 * A stand-in for another tool's plugin: a contributor with the real plugin's contributor id that
 * adds a skill target. Its name sorts after `ohmypi/targets`, so without the declared order it
 * would run later.
 */
function skillTool(contributorId: string, directory: string): PluginDefinition {
    return definePlugin({
        name: `test-${contributorId.split("/")[0]}`,
        version: "1.0.0",
        register: (sous) =>
            sous.config.contribute({
                id: contributorId,
                contribute: (config) => config.addEntity("skill-target", { id: contributorId, directory }),
            }),
    });
}

function config(values: Record<string, unknown>): PluginDefinition {
    return definePlugin({
        name: "test-config",
        version: "1.0.0",
        register: (sous) => sous.config.contribute({ id: "test-config", applyOrder: 89900, contribute: (c) => c.root().merge(values as never) }),
    });
}

async function engineFor(root: string, values: Record<string, unknown> = {}, extra: PluginDefinition[] = []) {
    const engine = createEngine({
        builtIns: [...stubs, ...extra, harnessesPlugin, ohMyPiPlugin, config(values)],
        reporter: new BufferedReporter(),
        project: { root, sousDir: path.join(root, ".sous"), configPath: undefined, confDir: path.join(root, ".sous", "conf.d") },
    });

    return { engine, config: await engine.buildConfig() };
}

/** The config that turns Oh My Pi on, with this plugin's options. */
const on = (options: Record<string, unknown> = {}) => ({ tools: { ohmypi: { enabled: true } }, plugins: { options: { "@sous-io/sous-plugin-ohmypi": options } } });

describe("turning Oh My Pi on", () => {
    /**
     * Oh My Pi should be off by default: a tool entity, and nothing else.
     *
     * {} -> no harness, no targets, no launch config
     */
    it("should add nothing but the tool entity while it is off", async () => {
        const { config: built } = await engineFor(tmp(), {}, [editorStub]);

        expect(built.entities.get("tool", "ohmypi")).toEqual({ id: "ohmypi", name: "Oh My Pi", enabledByDefault: false });
        expect(built.entities.get("harness", "ohmypi")).toBeUndefined();
        expect(built.entities.get("skill-target", "ohmypi")).toBeUndefined();
        expect(built.entities.get("memory-target", "ohmypi")).toBeUndefined();
        expect(built.harnesses).toEqual([]);
        expect(built.get("launch")).toEqual({});
        expect(built.get("editor.edits")).toBeUndefined();
    });

    /**
     * With tools.ohmypi.enabled: true, Oh My Pi should be on with this plugin's harness, the
     * default command `omp` and its launch config.
     *
     * { tools: { ohmypi: { enabled: true } } }
     * // -> tools.ohmypi.command "omp"; launch.ohmypi { tool: "ohmypi" }
     */
    it("should add the harness and the launch defaults when it is on", async () => {
        const { config: built } = await engineFor(tmp(), on());

        expect(built.entities.describe("harness").map((r) => [r.id, r.plugin])).toEqual([["ohmypi", "@sous-io/sous-plugin-ohmypi"]]);
        expect(built.harnesses).toEqual(["ohmypi"]);
        expect(built.get("tools.ohmypi")).toEqual({ enabled: true, command: "omp" });
        expect(built.get("launch.ohmypi")).toEqual({ tool: "ohmypi" });
    });
});

describe("the memories file", () => {
    /**
     * The memory target should write `.agents/rules/SOUS-MEMORIES.md`, with the frontmatter
     * `alwaysApply: true` so Oh My Pi reads it into every session.
     */
    it("should be .agents/rules/SOUS-MEMORIES.md with alwaysApply frontmatter", async () => {
        const { config: built } = await engineFor(tmp(), on());

        expect(built.entities.get("memory-target", "ohmypi")).toEqual({
            id: "ohmypi",
            harness: "ohmypi",
            outputPath: "${projectRoot}/.agents/rules/SOUS-MEMORIES.md",
            backupExisting: true,
            frontmatter: { alwaysApply: true, description: "This project's standing instructions for agents, compiled by sous." },
        });
    });

    /**
     * The rules folder should be kept out of git with a folder line, because Oh My Pi lists rule
     * folders with .gitignore applied and a file line would hide the file from it.
     *
     * editor.edits -> [{ file: ".gitignore", ensureLine: { line: "/.agents/rules/" } }]
     */
    it("should declare the .gitignore folder line when the editor is loaded", async () => {
        const { config: built } = await engineFor(tmp(), on(), [editorStub]);

        expect(built.get("editor.edits")).toEqual([{ file: ".gitignore", ensureLine: { line: "/.agents/rules/" } }]);
    });

    /**
     * The `memories: false` option should add no memory target and no .gitignore line, and keep
     * the harness.
     */
    it("should write no memories file and no .gitignore line when memories is false", async () => {
        const { config: built } = await engineFor(tmp(), on({ memories: false }), [editorStub]);

        expect(built.entities.get("memory-target", "ohmypi")).toBeUndefined();
        expect(built.get("editor.edits")).toBeUndefined();
        expect(built.entities.get("harness", "ohmypi")).toBeDefined();
    });
});

describe("the skills folder", () => {
    /**
     * With no other skill target, Oh My Pi should get its own `.agents/skills`.
     */
    it("should add .agents/skills when no other tool writes skills", async () => {
        const { config: built } = await engineFor(tmp(), on());

        expect(built.entities.get("skill-target", "ohmypi")).toMatchObject({ harness: "ohmypi", directory: ".agents/skills" });
    });

    /**
     * With Claude Code's `.claude/skills` or Codex's `.agents/skills`, which Oh My Pi reads, it
     * should add none, even though those contributors' ids sort after its own.
     *
     * claude-code/targets adds .claude/skills -> no ohmypi skill target
     */
    it("should add none when Claude Code or Codex writes skills where Oh My Pi reads them", async () => {
        for (const extra of [skillTool("claude-code/targets", ".claude/skills"), skillTool("codex/targets", ".agents/skills")]) {
            const { config: built } = await engineFor(tmp(), on(), [extra]);

            expect(built.entities.get("skill-target", "ohmypi")).toBeUndefined();
        }
    });

    /**
     * A skill target in a folder Oh My Pi does not read should not stop it from getting its own.
     *
     * claude-code/targets adds tools/skills -> ohmypi skill target .agents/skills
     */
    it("should add .agents/skills when the other skill targets are folders Oh My Pi does not read", async () => {
        const { config: built } = await engineFor(tmp(), on(), [skillTool("claude-code/targets", "tools/skills")]);

        expect(built.entities.get("skill-target", "ohmypi")?.directory).toBe(".agents/skills");
    });

    /**
     * A skill target added by a contributor this one does not name should still be seen: the
     * builder runs this contributor again when the list it read changes.
     *
     * zz-late/targets adds .omp/skills -> no ohmypi skill target
     */
    it("should see a skill target a contributor it does not name adds", async () => {
        const { config: built } = await engineFor(tmp(), on(), [skillTool("zz-late/targets", ".omp/skills")]);

        expect(built.entities.get("skill-target", "ohmypi")).toBeUndefined();
    });
});

describe("launch", () => {
    /**
     * `sous launch ohmypi` should run `omp` in the project root when the project names no command.
     */
    it("should run omp in the project root", async () => {
        const root = tmp();
        const { engine } = await engineFor(root, on());

        await engine.submit({ intent: "launch", input: { tool: ["ohmypi"], noBuild: true } });

        expect(launched).toEqual([{ command: "omp", args: [], cwd: root }]);
    });
});
