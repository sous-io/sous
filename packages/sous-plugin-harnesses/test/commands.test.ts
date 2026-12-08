import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { definePlugin } from "@sous-io/sous-plugin-api";
import { moveDisabledInFile } from "../src/migrations.js";
import { pluginNamed } from "../src/commands/plugin-commands.js";
import type { LaunchConfigListResult, SettingChangeResult, ToolListResult } from "../src/types.js";
import { makeEngine, makeTmpDir, overrideFolder, projectConfig, toolsLayer } from "./stand-ins.js";

const tmps: Array<{ cleanup(): void }> = [];

function tmp() {
    const dir = makeTmpDir();

    tmps.push(dir);

    return dir;
}

afterEach(() => {
    for (const dir of tmps.splice(0)) dir.cleanup();
});

/** A plugin that knows a tool, as Claude Code's and Codex's plugins do, adding its launch config while it is on. */
function knownTool(id: string, name: string, enabledByDefault: boolean) {
    return definePlugin({
        name: `plugin-${id}`,
        version: "1.0.0",
        register(sous) {
            sous.entities.add("tool", { id, name, enabledByDefault });
            sous.config.contribute({
                id: `${id}/defaults`,
                contribute(config) {
                    if (config.atPath(["tools", id, "enabled"]).get() ?? enabledByDefault) {
                        config.atPath(["tools", id, "command"]).set(id);
                        config.atPath(["launch", id, "tool"]).set(id);
                    }
                },
            });
        },
    });
}

/** An engine for a project in a new directory, applying its `540-tools.jsonc` like conf.d does. */
async function project(extra: Parameters<typeof makeEngine>[1] = []) {
    const dir = tmp();
    const confDir = path.join(dir.path, ".sous", "conf.d");
    const made = await makeEngine(dir.path, [toolsLayer(confDir), ...extra]);

    return { ...made, dir: dir.path, file: path.join(confDir, "540-tools.jsonc") };
}

const written = (file: string) => JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;

describe("tool.enable and tool.disable", () => {
    /**
     * tool.enable should write `tools.<id>.enabled: true` to the managed file, rebuild the config
     * so the tool is on for the rest of the run, and build.
     *
     * sous tool enable codex
     * // .sous/conf.d/540-tools.jsonc: { "tools": { "codex": { "enabled": true } } }
     */
    it("should write enabled to the managed file, rebuild the config and build", async () => {
        const { engine, file, builds } = await project([knownTool("codex", "Codex", false)]);
        const result = (await engine.submit({ intent: "tool.enable", input: { tool: "codex", forEveryone: true } })).toPlain() as unknown as SettingChangeResult;

        expect(written(file)).toEqual({ tools: { codex: { enabled: true } } });
        expect(result).toMatchObject({ changed: true, dryRun: false, built: true, path: "tools.codex.enabled" });
        expect(builds.count).toBe(1);
        expect(engine.config.get("launch.codex")).toEqual({ tool: "codex" });
    });

    /**
     * A dry run should write nothing and build nothing.
     *
     * sous tool disable claude-code --dry-run   // -> Would change .sous/conf.d/540-tools.jsonc: ...
     */
    it("should write nothing on a dry run", async () => {
        const { engine, file, builds } = await project([knownTool("claude-code", "Claude Code", true)]);
        const outputs = await engine.submit({ intent: "tool.disable", input: { tool: "claude-code", dryRun: true, forEveryone: true } });

        expect(fs.existsSync(file)).toBe(false);
        expect(builds.count).toBe(0);
        expect(outputs.first()?.summary).toBe("Would change .sous/conf.d/540-tools.jsonc: Claude Code turned off (tools.claude-code.enabled set to false).");
    });

    /**
     * A file applied after the managed file that sets the same value still decides it, so the
     * command should warn naming that file.
     */
    it("should warn when a later file still decides the value", async () => {
        const later = definePlugin({
            name: "later",
            version: "1.0.0",
            register: (sous) => sous.config.contribute({ id: "later", applyOrder: 99000, contribute: (config) => config.atPath(["tools", "codex", "enabled"]).set(false) }),
        });
        const { engine, reporter } = await project([knownTool("codex", "Codex", false), later]);

        await engine.submit({ intent: "tool.enable", input: { tool: "codex", noBuild: true, forEveryone: true } });

        expect(reporter.at("warning").join("\n")).toContain("later also sets tools.codex.enabled and is applied after .sous/conf.d/540-tools.jsonc, so its value still wins.");
    });
});

describe("tool.add-arg, tool.remove-arg and tool.set", () => {
    /**
     * add-arg should append to `tools.<id>.args` in the managed file, and remove-arg should take the
     * same run of arguments out again, removing the key once it is empty.
     *
     * sous tool add-arg claude-code -- --model opus
     * sous tool remove-arg claude-code -- --model opus
     */
    it("should add and remove a run of arguments", async () => {
        const { engine, file } = await project([knownTool("claude-code", "Claude Code", true)]);

        await engine.submit({ intent: "tool.add-arg", input: { tool: "claude-code", args: ["--model", "opus"], forEveryone: true } });
        expect(written(file)).toEqual({ tools: { "claude-code": { args: ["--model", "opus"] } } });

        await engine.submit({ intent: "tool.remove-arg", input: { tool: "claude-code", args: ["--model", "opus"], forEveryone: true } });
        expect(written(file)).toEqual({ tools: { "claude-code": {} } });
    });

    it("should refuse to remove arguments sous did not write", async () => {
        const { engine } = await project([knownTool("claude-code", "Claude Code", true)]);

        await expect(engine.submit({ intent: "tool.remove-arg", input: { tool: "claude-code", args: ["--x"] } })).rejects.toThrow(
            "The arguments --x are not among those sous wrote to tools.claude-code.args, so nothing was removed.",
        );
    });

    /**
     * tool.set should write the command and prompt file of a tool, a new one included, warning that
     * no plugin knows it.
     *
     * sous tool set aider --command aider
     */
    it("should set a command, for a tool no plugin knows too", async () => {
        const { engine, file } = await project();

        await engine.submit({ intent: "tool.set", input: { tool: "aider", command: "aider", promptFile: "AIDER.md", forEveryone: true } });

        expect(written(file)).toEqual({ tools: { aider: { command: "aider", promptFile: "AIDER.md" } } });
        expect(engine.config.get("launch.aider")).toEqual({ tool: "aider" });
    });
});

describe("where the tool and plugin commands write", () => {
    /**
     * The tool commands write an override for this project by default (--for-me): the same file
     * name in the override folder, leaving the project's committed file alone, and the notice the
     * target carries is shown.
     *
     * sous tool enable codex
     * // <override folder for me>/conf.d/540-tools.jsonc: { "tools": { "codex": { "enabled": true } } }
     */
    it("should write a tool setting to the override for this project by default", async () => {
        const { engine, file, dir, reporter } = await project([knownTool("codex", "Codex", false)]);

        await engine.submit({ intent: "tool.enable", input: { tool: "codex", noBuild: true } });

        expect(fs.existsSync(file)).toBe(false);
        expect(written(path.join(overrideFolder(dir, "me"), "conf.d", "540-tools.jsonc"))).toEqual({ tools: { codex: { enabled: true } } });
        expect(reporter.at("notice").join("\n")).toContain("The override for me applies here.");
    });

    /**
     * Each override flag picks its own folder, and plugin.enable|disable take them too.
     *
     * sous tool add-arg codex --for-me-everywhere -- --fast
     * sous plugin disable extra --for-this-checkout
     */
    it("should write to the folder each override flag names", async () => {
        const { engine, dir } = await project([knownTool("codex", "Codex", false)]);

        await engine.submit({ intent: "tool.add-arg", input: { tool: "codex", args: ["--fast"], forMeEverywhere: true } });
        await engine.submit({ intent: "plugin.disable", input: { name: "extra", noBuild: true, forThisCheckout: true } });

        expect(written(path.join(overrideFolder(dir, "me-everywhere"), "conf.d", "540-tools.jsonc"))).toEqual({ tools: { codex: { args: ["--fast"] } } });
        expect(written(path.join(overrideFolder(dir, "this-checkout"), "conf.d", "540-tools.jsonc"))).toEqual({ plugins: { extra: { enabled: false } } });
    });

    /**
     * The override flags are mutually exclusive.
     *
     * sous tool set codex --command x --for-me --for-everyone
     * // Error: ... --for-everyone and --for-me cannot be used together ...
     */
    it("should refuse two override flags at once", async () => {
        const { engine } = await project([knownTool("codex", "Codex", false)]);

        await expect(engine.submit({ intent: "tool.set", input: { tool: "codex", command: "x", forMe: true, forEveryone: true } })).rejects.toThrow('The input to "tool.set" is not valid.');
    });
});

describe("tool.list", () => {
    /**
     * tool.list should show every tool a plugin knows or the config names, whether it is on, and
     * which file set that ("its default" when nothing did).
     */
    it("should list every tool with its state and who set it", async () => {
        const { engine } = await project([knownTool("claude-code", "Claude Code", true), knownTool("codex", "Codex", false), projectConfig({ tools: { aider: { command: "aider", enabled: false } } }, "project-file")]);
        const result = (await engine.submit({ intent: "tool.list", input: {} })).toPlain() as unknown as ToolListResult;

        expect(result.tools).toEqual([
            { id: "aider", name: "aider", enabled: false, setBy: "project-file" },
            { id: "claude-code", name: "Claude Code", enabled: true },
            { id: "codex", name: "Codex", enabled: false },
        ]);
    });
});

describe("plugin.enable and plugin.disable", () => {
    /**
     * pluginNamed should take a plugin's full name, or its short name when one loaded plugin has it,
     * or keep a name no loaded plugin has.
     */
    it("should read a plugin's full or short name", () => {
        const plugins = [{ name: "@sous-io/sous-plugin-codex" }, { name: "sous-plugin-diagrams" }];

        expect(pluginNamed("codex", plugins)).toEqual({ name: "@sous-io/sous-plugin-codex", loaded: true });
        expect(pluginNamed("@sous-io/plugin-codex", plugins)).toEqual({ name: "@sous-io/sous-plugin-codex", loaded: true });
        expect(pluginNamed("sous-plugin-diagrams", plugins)).toEqual({ name: "sous-plugin-diagrams", loaded: true });
        expect(pluginNamed("sous-plugin-later", plugins)).toEqual({ name: "sous-plugin-later", loaded: false });
    });

    /**
     * plugin.disable should write `plugins."<name>".enabled: false` under the plugin's full name.
     *
     * sous plugin disable extra
     * // { "plugins": { "sous-plugin-extra": { "enabled": false } } }
     */
    it("should write enabled under the plugin's full name", async () => {
        const extra = definePlugin({ name: "sous-plugin-extra", version: "1.0.0", register: () => undefined });
        const { engine, file } = await project([extra]);

        await engine.submit({ intent: "plugin.disable", input: { name: "extra", noBuild: true } });

        expect(written(file)).toEqual({ plugins: { "sous-plugin-extra": { enabled: false } } });
        expect(engine.pluginInfo().find((plugin) => plugin.name === "sous-plugin-extra")?.active).toBe(false);
    });
});

describe("launch-config commands", () => {
    /**
     * set should create a launch config, add-arg should add to it, and list should show it beside
     * the tools' own.
     *
     * sous launch-config set review --tool claude-code
     * sous launch-config add-arg review -- --model opus
     */
    it("should create, change and list launch configs", async () => {
        const { engine, file } = await project([knownTool("claude-code", "Claude Code", true)]);

        await engine.submit({ intent: "launch-config.set", input: { name: "review", tool: "claude-code" } });
        await engine.submit({ intent: "launch-config.add-arg", input: { name: "review", args: ["--model", "opus"] } });

        expect(written(file)).toEqual({ launch: { review: { tool: "claude-code", args: ["--model", "opus"] } } });

        const list = (await engine.submit({ intent: "launch-config.list", input: {} })).toPlain() as unknown as LaunchConfigListResult;

        expect(list.launchConfigs.map((entry) => entry.name)).toEqual(["claude-code", "review"]);
    });

    it("should need --tool for a new launch config", async () => {
        const { engine } = await project();

        await expect(engine.submit({ intent: "launch-config.set", input: { name: "review", command: "x" } })).rejects.toMatchObject({
            details: ["tool: 'review' is a new launch config, so it needs --tool."],
        });
    });

    /**
     * remove should delete a launch config the project wrote, and refuse a tool's own while the
     * tool is on.
     */
    it("should remove a project's launch config but keep a tool's own", async () => {
        const { engine, file } = await project([knownTool("claude-code", "Claude Code", true)]);

        await engine.submit({ intent: "launch-config.set", input: { name: "review", tool: "claude-code" } });
        await engine.submit({ intent: "launch-config.remove", input: { name: "review" } });

        expect(written(file)).toEqual({ launch: {} });
        await expect(engine.submit({ intent: "launch-config.remove", input: { name: "claude-code" } })).rejects.toThrow(
            "The launch config 'claude-code' belongs to Claude Code, so it stays while Claude Code is on.",
        );
    });
});

describe("moveDisabledInFile()", () => {
    /**
     * The migration should turn `plugins.disabled` into `plugins."<name>".enabled: false` in the
     * same file, keeping comments, and use a plugin's current name for its old one.
     *
     * // before: { "plugins": { "disabled": ["@sous-io/plugin-codex"] } }
     * // after:  { "plugins": { "@sous-io/sous-plugin-codex": { "enabled": false } } }
     */
    it("should move plugins.disabled to enabled: false, keeping comments", () => {
        const file = path.join(tmp().path, "sous.config.jsonc");

        fs.writeFileSync(file, '{\n    // mine\n    "plugins": { "disabled": ["@sous-io/plugin-codex", "sous-plugin-x"] }\n}\n');

        const result = moveDisabledInFile(file, [{ name: "@sous-io/sous-plugin-codex" }]);
        const text = fs.readFileSync(file, "utf8");

        expect(result).toEqual({ file, result: "moved", plugins: ["@sous-io/sous-plugin-codex", "sous-plugin-x"] });
        expect(text).toContain("// mine");
        expect(text).not.toContain("disabled");
        expect(text).toMatch(/"@sous-io\/sous-plugin-codex": \{\s*"enabled": false\s*\}/);
        expect(text).toMatch(/"sous-plugin-x": \{\s*"enabled": false\s*\}/);
    });

    it("should report a code file that seems to set plugins.disabled", () => {
        const file = path.join(tmp().path, "sous.config.ts");

        fs.writeFileSync(file, "export default { plugins: { disabled: ['x'] } };\n");

        expect(moveDisabledInFile(file, [])).toEqual({ file, result: "report" });
    });
});
