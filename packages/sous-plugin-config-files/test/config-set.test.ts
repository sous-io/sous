/**
 * The `config.set` intent, through a real engine: one value written surgically, and the config
 * rebuilt after it.
 */

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { definePlugin, type PluginDefinition } from "@sous-io/sous-plugin-api";
import type { OverrideWriteScope } from "@sous-io/sous-lib-override-flags";
import type { Overrides } from "@sous-io/sous-plugin-overrides/types";
import { configFilesPlugin } from "../src/index.js";
import { parseCliValue, resolveSetTarget } from "../src/set.js";
import { makeEngine, makeProject, type TestProject } from "./helpers.js";

let project: TestProject;

beforeEach(() => {
    project = makeProject();
});

afterEach(() => {
    project.cleanup();
});

async function engineFor() {
    const { engine } = makeEngine(project.info(), [configFilesPlugin]);

    await engine.buildConfig();

    return engine;
}

describe("config.set", () => {
    /**
     * Sets one value in sous.config.jsonc, keeping the comments, and rebuilds the config.
     *
     * sous config set compilation.includeSourceComments false
     */
    it("should set one value surgically and rebuild the config", async () => {
        const file = project.write("sous.config.jsonc", '// my config\n{\n    "name": "x", // the name\n    "compilation": {}\n}\n');
        const engine = await engineFor();

        const result = (await engine.handle.submit({ intent: "config.set", input: { path: "compilation.includeSourceComments", value: "false" } })).toPlain();

        expect(result).toEqual({ file, path: "compilation.includeSourceComments", previous: undefined, value: false, changed: true, dryRun: false });

        const text = fs.readFileSync(file, "utf8");

        expect(text).toContain("// my config");
        expect(text).toContain("// the name");

        // The engine rebuilds the config before the next chain; build it now to look.
        expect((await engine.buildConfig()).get("compilation.includeSourceComments")).toBe(false);
    });

    /** A quoted key path reaches keys with dots and slashes in them. */
    it("should take a quoted key path and a conf.d file", async () => {
        project.write("sous.config.json", "{}");
        const engine = await engineFor();

        const result = (
            await engine.handle.submit({
                intent: "config.set",
                input: { path: 'subscriptions."workflow/x".enabled', value: "false", file: "610-mac.jsonc" },
            })
        ).toPlain();

        expect(result).toMatchObject({ file: path.join(project.confDir, "610-mac.jsonc"), changed: true });
        expect(JSON.parse(fs.readFileSync(path.join(project.confDir, "610-mac.jsonc"), "utf8"))).toEqual({
            subscriptions: { "workflow/x": { enabled: false } },
        });
    });

    /** --unset removes the key; removing a missing key changes nothing. */
    it("should remove a key with unset", async () => {
        const file = project.write("sous.config.json", '{ "name": "x", "version": 1 }\n');
        const engine = await engineFor();

        expect((await engine.handle.submit({ intent: "config.set", input: { path: "name", unset: true } })).toPlain()).toMatchObject({ previous: "x", value: undefined, changed: true });
        expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ version: 1 });
        expect((await engine.handle.submit({ intent: "config.set", input: { path: "name", unset: true } })).toPlain()).toMatchObject({ changed: false });
    });

    /** A dry run writes nothing. */
    it("should write nothing on a dry run", async () => {
        const file = project.write("sous.config.yaml", "name: x\n");
        const engine = await engineFor();

        const outputs = await engine.handle.submit({ intent: "config.set", input: { path: "name", value: "y", dryRun: true } });
        const result = outputs.toPlain();

        expect(outputs.last()?.summary).toBe(`Would change ${file}: name set to "y".`);
        expect(result).toMatchObject({ previous: "x", value: "y", changed: true, dryRun: true });
        expect(fs.readFileSync(file, "utf8")).toBe("name: x\n");
    });

    /** A YAML file is edited as YAML. */
    it("should edit a YAML file", async () => {
        const file = project.write("sous.config.yaml", "# top\nname: x\n");
        const engine = await engineFor();

        await engine.handle.submit({ intent: "config.set", input: { path: "name", value: "y" } });

        expect(fs.readFileSync(file, "utf8")).toBe("# top\nname: y\n");
    });

    /** A project with no main config gets sous.config.jsonc. */
    it("should create sous.config.jsonc when there is no main config", async () => {
        const engine = await engineFor();

        const result = (await engine.handle.submit({ intent: "config.set", input: { path: "name", value: "new" } })).toPlain();

        expect(result).toMatchObject({ file: path.join(project.sousDir, "sous.config.jsonc"), changed: true });
        expect((await engine.buildConfig()).get("name")).toBe("new");
    });

    /** A JavaScript main config cannot be edited; the error says to pass --file. */
    it("should refuse to edit a JavaScript config", async () => {
        project.write("sous.config.js", "export default {};");
        const engine = await engineFor();

        await expect(engine.handle.submit({ intent: "config.set", input: { path: "name", value: "y" } })).rejects.toMatchObject({
            details: [expect.stringMatching(/main config sous\.config\.js is code.*--file 600-settings\.jsonc/)],
        });
    });

    /** A value or --unset is required, and the path must parse. */
    it("should reject a missing value and a bad path", async () => {
        project.write("sous.config.json", "{}");
        const engine = await engineFor();

        await expect(engine.handle.submit({ intent: "config.set", input: { path: "name" } })).rejects.toThrow(/not valid/);
        await expect(engine.handle.submit({ intent: "config.set", input: { path: "a..b", value: "1" } })).rejects.toThrow(/not valid/);
    });

    /** The CLI command is `config set <path> <value>`. */
    it("should declare its CLI command", async () => {
        const engine = await engineFor();
        const definition = engine.handle.intents.get("config.set")!.definition;

        expect(definition.cli).toMatchObject({ command: ["config", "set"], positional: ["path", "value"] });
        expect(definition.changesConfig).toBe(true);
    });
});

describe("parseCliValue() and resolveSetTarget()", () => {
    /** JSON when it is JSON, else text. */
    it("should read a value as JSON when it is valid JSON", () => {
        expect(parseCliValue("false")).toBe(false);
        expect(parseCliValue("12")).toBe(12);
        expect(parseCliValue('{"a": [1]}')).toEqual({ a: [1] });
        expect(parseCliValue("hello")).toBe("hello");
        expect(parseCliValue('"quoted"')).toBe("quoted");
    });

    /** Bare names are conf.d files or main config names; `~` is the home directory; other paths are from the project root. */
    it("should find the file to write", () => {
        const info = project.info();

        expect(resolveSetTarget(info, undefined)).toBe(path.join(project.sousDir, "sous.config.jsonc"));
        expect(resolveSetTarget(info, "610-mac.jsonc")).toBe(path.join(project.confDir, "610-mac.jsonc"));
        expect(resolveSetTarget(info, "sous.config.yaml")).toBe(path.join(project.sousDir, "sous.config.yaml"));
        expect(resolveSetTarget(info, "configs/x.json")).toBe(path.join(project.root, "configs/x.json"));
        expect(resolveSetTarget(info, "/abs/x.json")).toBe("/abs/x.json");
        expect(resolveSetTarget(info, "~/x.json", "/home/me")).toBe(path.join("/home/me", "x.json"));
    });
});

/**
 * Stands in for sous-plugin-overrides: each scope writes to `<root>/overrides/<scope>`, and each
 * entry added is recorded in `listed`.
 */
function overridesStandIn(root: string, listed: string[]): PluginDefinition {
    const writeTarget = (scope: OverrideWriteScope) => {
        const folder = path.join(root, "overrides", scope);

        return {
            scope,
            folder,
            confDir: path.join(folder, "conf.d"),
            envFile: path.join(folder, ".env"),
            applyTo: { type: "path", target: "**" },
            ...(scope === "me" ? { notice: "This project has no name, so the override applies to /work and its worktrees." } : {}),
            ensureEntry: async (kind: string) => {
                listed.push(`${scope}:${kind}`);

                return true;
            },
        };
    };

    return definePlugin({
        name: "@sous-io/sous-plugin-overrides",
        version: "1.0.0",
        register: (sous) => sous.services.add("overrides", () => ({ writeTarget }) as unknown as Overrides, { lifetime: "singleton" }),
    });
}

describe("config.set with an override flag", () => {
    /**
     * With --for-me the value goes to 100-config.jsonc in the override folder's conf.d, the
     * folder is listed, the project's files stay as they were, and the target's notice is shown.
     *
     * sous config set compilation.includeSourceComments true --for-me
     * // <overrides>/me/conf.d/100-config.jsonc: { "compilation": { "includeSourceComments": true } }
     */
    it("should write to the override folder the flag names", async () => {
        const main = project.write("sous.config.json", "{}\n");
        const listed: string[] = [];
        const { engine, reporter } = makeEngine(project.info(), [configFilesPlugin], { extra: [overridesStandIn(project.root, listed)] });

        await engine.buildConfig();

        const result = (await engine.handle.submit({ intent: "config.set", input: { path: "compilation.includeSourceComments", value: "true", forMe: true } })).toPlain() as { file: string };
        const file = path.join(project.root, "overrides/me/conf.d/100-config.jsonc");

        expect(result.file).toBe(file);
        expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ compilation: { includeSourceComments: true } });
        expect(fs.readFileSync(main, "utf8")).toBe("{}\n");
        expect(listed).toEqual(["me:config"]);
        expect(reporter.at("notice").join("\n")).toContain("This project has no name");
    });

    /**
     * --file names a file in the override's conf.d; a path is refused, and so are two flags.
     *
     * sous config set a.b 1 --for-me-everywhere --file 600-mine.jsonc   // <overrides>/me-everywhere/conf.d/600-mine.jsonc
     * sous config set a.b 1 --for-me --file ./x.jsonc                   // Error
     */
    it("should read --file as a file name in the override folder", async () => {
        project.write("sous.config.json", "{}\n");
        const listed: string[] = [];
        const { engine } = makeEngine(project.info(), [configFilesPlugin], { extra: [overridesStandIn(project.root, listed)] });

        await engine.buildConfig();
        await engine.handle.submit({ intent: "config.set", input: { path: "compilation.x", value: "1", forMeEverywhere: true, file: "600-mine.jsonc", dryRun: true } });
        expect(fs.existsSync(path.join(project.root, "overrides/me-everywhere/conf.d/600-mine.jsonc"))).toBe(false);
        expect(listed).toEqual([]);

        await engine.handle.submit({ intent: "config.set", input: { path: "compilation.x", value: "1", forMeEverywhere: true, file: "600-mine.jsonc" } });
        expect(fs.existsSync(path.join(project.root, "overrides/me-everywhere/conf.d/600-mine.jsonc"))).toBe(true);

        await expect(engine.handle.submit({ intent: "config.set", input: { path: "compilation.x", value: "1", forMe: true, file: "./x.jsonc" } })).rejects.toThrow('The input to "config.set" is not valid.');
        await expect(engine.handle.submit({ intent: "config.set", input: { path: "compilation.x", value: "1", forMe: true, forEveryone: true } })).rejects.toThrow('The input to "config.set" is not valid.');
    });
});
