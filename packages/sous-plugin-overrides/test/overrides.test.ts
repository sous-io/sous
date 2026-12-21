/**
 * Config overrides in a real engine: entries in `$SOUS_HOME/global.config.jsonc` matched by
 * folder (with and without worktrees) and by name, applied after every project layer, with
 * reserved keys ignored, and `sous override list`.
 */

import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigError } from "@sous-io/sous-plugin-api";
import { isOverrideContributor, overrideContributorId } from "../src/names.js";
import type { OverrideListResult } from "../src/types.js";
import { makeEngine, makeMachine, type TestMachine } from "./helpers.js";

let machine: TestMachine;

beforeEach(() => {
    machine = makeMachine();
});

afterEach(() => {
    machine.cleanup();
});

/** Builds a project's config and returns the built config with its reporter. */
async function build(project: ReturnType<TestMachine["project"]>) {
    const { engine, reporter } = makeEngine(project, machine.env);
    const config = await engine.buildConfig();

    return { engine, reporter, config, value: config.value() as Record<string, any> };
}

describe("config overrides", () => {
    /**
     * An override that applies everywhere wins over the project's own conf.d files, whatever
     * their numbers, and arrays append after the project's items.
     *
     * global: { configOverrides: [{ load: "~/.sous/overrides/everywhere/conf.d/*", applyTo: { type: "path", target: "**" } }] }
     * project conf.d/9999-late.json: { colors: { accent: "red" } }
     * override 540-tools.jsonc: { colors: { accent: "blue" } }
     * // -> colors.accent === "blue"
     */
    it("should apply after every project layer", async () => {
        const project = machine.project("work/app", {
            "sous.config.json": JSON.stringify({ order: ["main"] }),
            "conf.d/9999-late.json": JSON.stringify({ colors: { accent: "red" }, order: ["late"] }),
        });
        const file = machine.write(path.join(machine.sousHome, "overrides/everywhere/conf.d/540-tools.jsonc"), '{ "colors": { "accent": "blue" }, "order": ["override"] }');

        machine.writeGlobal({ configOverrides: [{ load: "~/.sous/overrides/everywhere/conf.d/*", applyTo: { type: "path", target: "**" } }] });

        const { config, value } = await build(project);

        expect(value.colors.accent).toBe("blue");
        expect(value.order).toEqual(["main", "late", "override"]);
        expect(config.layers("colors.accent").at(-1)?.contributor).toBe(overrideContributorId(file));
        expect(isOverrideContributor(config.layers("colors.accent").at(-1)!.contributor)).toBe(true);
    });

    /**
     * Entries apply in the order they are listed, and within one entry its files apply in conf.d
     * order, so the last file of the last entry wins.
     */
    it("should apply entries in listed order and files in conf.d order", async () => {
        const project = machine.project("work/app", { "sous.config.json": "{}" });

        machine.write(path.join(machine.root, "o/a/10-a.json"), '{ "order": ["a10"] }');
        machine.write(path.join(machine.root, "o/a/2-a.json"), '{ "order": ["a2"] }');
        machine.write(path.join(machine.root, "o/b.json"), '{ "order": ["b"] }');
        machine.writeGlobal({
            configOverrides: [
                { load: path.join(machine.root, "o/b.json"), applyTo: { type: "path", target: "**" } },
                { load: path.join(machine.root, "o/a"), applyTo: { type: "path", target: "**" } },
            ],
        });

        expect((await build(project)).value.order).toEqual(["b", "a2", "a10"]);
    });

    /**
     * A name target matches the `name` the project's own files give it; a different name does not.
     *
     * sous.config.json: { name: "Sous" }
     * applyTo: { type: "name", target: "So*" }    // applies
     * applyTo: { type: "name", target: "Other" }  // does not
     */
    it("should match a project by its name", async () => {
        const project = machine.project("work/app", { "sous.config.json": JSON.stringify({ name: "Sous" }) });

        machine.write(path.join(machine.root, "o/sous.json"), '{ "colors": { "for": "sous" } }');
        machine.write(path.join(machine.root, "o/other.json"), '{ "colors": { "other": true } }');
        machine.writeGlobal({
            configOverrides: [
                { load: path.join(machine.root, "o/sous.json"), applyTo: { type: "name", target: "So*" } },
                { load: path.join(machine.root, "o/other.json"), applyTo: { type: "name", target: "Other" } },
            ],
        });

        expect((await build(project)).value.colors).toEqual({ for: "sous" });
    });

    /**
     * A path target naming the main checkout matches its linked worktrees too, unless
     * `includeWorktrees` is false.
     */
    it("should match a worktree through its main checkout unless worktrees are left out", async () => {
        machine.project("code/sous");
        const worktree = machine.worktree("code/sous", "trees/feature", { "sous.config.json": "{}" });

        machine.write(path.join(machine.root, "o/all.json"), '{ "colors": { "all": true } }');
        machine.write(path.join(machine.root, "o/main-only.json"), '{ "colors": { "mainOnly": true } }');
        machine.writeGlobal({
            configOverrides: [
                { load: path.join(machine.root, "o/all.json"), applyTo: { type: "path", target: path.join(machine.root, "code/sous") } },
                { load: path.join(machine.root, "o/main-only.json"), applyTo: { type: "path", target: path.join(machine.root, "code/sous"), includeWorktrees: false } },
            ],
        });

        const { engine, value } = await build(worktree);

        expect(value.colors).toEqual({ all: true });

        const listed = (await engine.submit({ intent: "override.list", input: { all: true } })).toPlain() as unknown as OverrideListResult;

        expect(listed.overrides.map((entry) => [entry.applies, entry.reasons])).toEqual([
            [true, [`Matched through the main checkout ${path.join(machine.root, "code/sous")}.`]],
            [false, [`The project folder ${worktree.root} does not match ${path.join(machine.root, "code/sous")}, and the entry leaves out worktrees.`]],
        ]);
    });

    /**
     * `~` in a path target is the home directory, and a target ending in `/**` matches the folder
     * itself too.
     */
    it("should expand ~ in a path target", async () => {
        const project = machine.project("home/work", { "sous.config.json": "{}" });

        machine.write(path.join(machine.root, "o/work.json"), '{ "colors": { "work": true } }');
        machine.writeGlobal({ configOverrides: [{ load: path.join(machine.root, "o/work.json"), applyTo: [{ type: "path", target: "~/elsewhere" }, { type: "path", target: "~/work/**" }] }] });

        expect((await build(project)).value.colors).toEqual({ work: true });
    });

    /**
     * An override file cannot set a reserved key (`name`, or turning the overrides plugin off):
     * the value is ignored and a warning names the file, the key and why. The warning starts with
     * its sentence, not with the id of the contributor that applied the file.
     */
    it("should ignore reserved keys with a warning", async () => {
        const project = machine.project("work/app", { "sous.config.json": JSON.stringify({ name: "Mine" }) });
        const file = machine.write(
            path.join(machine.sousHome, "overrides/everywhere/conf.d/540-x.jsonc"),
            JSON.stringify({ name: "Theirs", colors: { kept: true }, plugins: { "@sous-io/sous-plugin-overrides": { enabled: false } } }),
        );

        machine.writeGlobal({ configOverrides: [{ load: path.dirname(file), applyTo: { type: "path", target: "**" } }] });

        const { value, reporter } = await build(project);
        const warnings = reporter.at("warning").join("\n");

        expect(value.name).toBe("Mine");
        expect(value.colors).toEqual({ kept: true });
        expect(value.plugins?.["@sous-io/sous-plugin-overrides"]?.enabled).toBeUndefined();
        expect(warnings).toContain(
            "The override file ~/.sous/overrides/everywhere/conf.d/540-x.jsonc sets name, which an override cannot set, because overrides are matched against the name the project's own files give it. The value was ignored.",
        );
        expect(warnings).toContain("sets plugins.@sous-io/sous-plugin-overrides.enabled");
        expect(reporter.at("warning").every((warning) => warning.startsWith("The override file "))).toBe(true);
    });

    /** A reserved key set by a code file is put back, with the same warning. */
    it("should put back a reserved key a code file changes", async () => {
        const project = machine.project("work/app", { "sous.config.json": JSON.stringify({ name: "Mine" }) });
        const file = machine.write(
            path.join(machine.root, "o/override.mjs"),
            'export default function configure(config) { config.atPath("name").set("Theirs"); config.atPath("colors.code").set(true); }\n',
        );

        machine.writeGlobal({ configOverrides: [{ load: file, applyTo: { type: "path", target: "**" } }] });

        const { value, reporter } = await build(project);

        expect(value.name).toBe("Mine");
        expect(value.colors).toEqual({ code: true });
        expect(reporter.at("warning").join("\n")).toContain("sets name, which an override cannot set");
    });

    /**
     * An entry with a target `type` this Sous does not know (one a newer Sous added) is left out
     * alone: the entries after it keep their places and still apply, and what was left out is
     * recorded in `formats.ignored`, which warns about it after the command.
     *
     * configOverrides: [{ type: "branch" }, { type: "path", target: "**" }]
     * // -> overrides.config: [{ index: 1, ... }]; formats.ignored: the entry configOverrides[0]
     */
    it("should leave out an entry with an unknown target type, and keep the rest", async () => {
        const project = machine.project("work/app", { "sous.config.json": "{}" });
        const global = machine.writeGlobal({
            configOverrides: [
                { load: "x.json", applyTo: { type: "branch", target: "main" } },
                { load: "y.json", applyTo: { type: "path", target: "**" } },
            ],
        });
        const { engine } = makeEngine(project, machine.env);

        await engine.buildConfig();

        expect(engine.config.get<{ config: unknown[] }>("overrides")?.config).toEqual([{ kind: "config", index: 1, load: "y.json", applyTo: [{ type: "path", target: "**" }] }]);
        expect(engine.config.services.get("formats.ignored").all()).toMatchObject([{ file: global, kind: "entry", path: "configOverrides[0]" }]);
    });

    /** The entries are in the config under `overrides`, with the file they came from. */
    it("should add the entries to the config", async () => {
        const project = machine.project("work/app", { "sous.config.json": "{}" });
        const global = machine.writeGlobal({ envOverrides: [{ load: "~/.sous/x.env", applyTo: { type: "name", target: "app" }, managedBy: "sous" }] });

        const { value } = await build(project);

        expect(value.overrides).toEqual({
            source: global,
            config: [],
            env: [{ kind: "env", index: 0, load: "~/.sous/x.env", applyTo: [{ type: "name", target: "app" }], managedBy: "sous" }],
        });
    });
});

describe("sous override list", () => {
    /**
     * Without `all`, only the entries that apply are listed, each with why it matched and the
     * files it loads; with `all`, every entry.
     */
    it("should list the overrides that apply, and every one with all", async () => {
        const project = machine.project("work/app", { "sous.config.json": JSON.stringify({ name: "App" }) });
        const file = machine.write(path.join(machine.root, "o/app.json"), "{}");

        machine.writeGlobal({
            configOverrides: [
                { load: file, applyTo: { type: "name", target: "App" } },
                { load: file, applyTo: { type: "name", target: "Other" } },
            ],
        });

        const { engine } = makeEngine(project, machine.env);

        await engine.buildConfig();

        const applying = (await engine.submit({ intent: "override.list", input: {} })).toPlain() as unknown as OverrideListResult;

        expect(applying.overrides).toEqual([{ kind: "config", index: 0, load: file, applies: true, reasons: ["Matched the project name App."], files: [file] }]);

        const all = (await engine.submit({ intent: "override.list", input: { all: true } })).toPlain() as unknown as OverrideListResult;

        expect(all.overrides.map((entry) => entry.reasons)).toEqual([["Matched the project name App."], ["The project name App does not match Other."]]);
    });
});
