import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { projectEnvironment } from "@sous-io/sous-plugin-config-files";
import { makeMachine, type TestMachine } from "../test/helpers.js";
import { readEnvOverrides } from "./env.js";
import type { ReservedOverrideKeyEntity } from "./types.js";

const RESERVED: ReservedOverrideKeyEntity[] = [{ id: "env:SOUS_HOME", kind: "env", key: "SOUS_HOME", reason: "SOUS_HOME decides where the overrides are listed" }];

let machine: TestMachine;

beforeEach(() => {
    machine = makeMachine();
});

afterEach(() => {
    machine.cleanup();
});

describe("readEnvOverrides()", () => {
    /**
     * The order, first writer wins: the shell, then `.sous/.env.local`, then the override files,
     * then `.sous/.env`.
     *
     * shell: A=shell; .env.local: A, B=local; override: A, B, C=override; .env: A, B, C, D=shared
     * // -> A=shell, B=local, C=override, D=shared
     */
    it("should place the override values between .env.local and .env", () => {
        const project = machine.project("work/app", {
            ".env.local": "A=local\nB=local\n",
            ".env": "A=shared\nB=shared\nC=shared\nD=shared\n",
        });
        const file = machine.write(path.join(machine.sousHome, "overrides/everywhere/.env"), "A=override\nB=override\nC=override\n");

        machine.writeGlobal({ envOverrides: [{ load: file, applyTo: { type: "path", target: "**" } }] });

        const shell = { ...machine.env, A: "shell" };
        const overrides = readEnvOverrides({ project, env: shell, reserved: RESERVED });
        const env = projectEnvironment(project, shell, overrides.values);

        expect(overrides.files).toEqual([file]);
        expect([env.A, env.B, env.C, env.D]).toEqual(["shell", "local", "override", "shared"]);
    });

    /** Between override entries, a later entry wins over an earlier one, as in config. */
    it("should let a later entry win over an earlier one", () => {
        const project = machine.project("work/app");
        const first = machine.write(path.join(machine.root, "o/first.env"), "A=first\nB=first\n");
        const second = machine.write(path.join(machine.root, "o/second.env"), "A=second\n");

        machine.writeGlobal({
            envOverrides: [
                { load: first, applyTo: { type: "path", target: "**" } },
                { load: second, applyTo: { type: "path", target: "**" } },
            ],
        });

        expect(readEnvOverrides({ project, env: machine.env, reserved: RESERVED }).values).toEqual({ A: "second", B: "first" });
    });

    /** A reserved name is dropped, with a warning naming the file, the name and why. */
    it("should ignore a reserved key with a warning", () => {
        const project = machine.project("work/app");
        const file = machine.write(path.join(machine.sousHome, "overrides/everywhere/.env"), "SOUS_HOME=/elsewhere\nKEPT=1\n");

        machine.writeGlobal({ envOverrides: [{ load: file, applyTo: { type: "path", target: "**" } }] });

        const read = readEnvOverrides({ project, env: machine.env, reserved: RESERVED });

        expect(read.values).toEqual({ KEPT: "1" });
        expect(read.warnings).toEqual([
            "The override file ~/.sous/overrides/everywhere/.env sets SOUS_HOME, which an override cannot set, because SOUS_HOME decides where the overrides are listed. The line was ignored.",
        ]);
    });

    /** A name target matches the `name` the project's config files write as plain text. */
    it("should match a name written in the project's files", () => {
        const project = machine.project("work/app", { "sous.config.json": '{ "name": "First" }', "conf.d/610-name.jsonc": '{ "name": "Sous" }' });
        const file = machine.write(path.join(machine.root, "o/sous.env"), "A=1\n");

        machine.writeGlobal({ envOverrides: [{ load: file, applyTo: { type: "name", target: "Sous" } }] });

        expect(readEnvOverrides({ project, env: machine.env, reserved: RESERVED }).values).toEqual({ A: "1" });
    });

    /**
     * A name sous cannot read before the config is built (an expression, or a code config that
     * mentions `name`) skips name entries with a warning; path entries still apply.
     */
    it("should skip name entries with a warning when the name cannot be read", () => {
        const project = machine.project("work/app", { "sous.config.json": '{ "name": { "$expr": "\'Sous\'" } }' });
        const byName = machine.write(path.join(machine.root, "o/name.env"), "A=1\n");
        const byPath = machine.write(path.join(machine.root, "o/path.env"), "B=2\n");

        machine.writeGlobal({
            envOverrides: [
                { load: byName, applyTo: { type: "name", target: "Sous" } },
                { load: byPath, applyTo: { type: "path", target: "**" } },
            ],
        });

        const read = readEnvOverrides({ project, env: machine.env, reserved: RESERVED });

        expect(read.values).toEqual({ B: "2" });
        expect(read.warnings).toEqual([
            `The env override ${byName} was not applied: the project's name in ${project.configPath} is not plain text, so env overrides cannot read it before the config is built.`,
        ]);
    });

    /** `SOUS_HOME` may come from the project's own env files, which say where the global file is. */
    it("should find the global file through SOUS_HOME set in the project's env files", () => {
        const elsewhere = path.join(machine.root, "other-home");
        const project = machine.project("work/app", { ".env.local": `SOUS_HOME=${elsewhere}\n` });
        const file = machine.write(path.join(machine.root, "o/a.env"), "A=1\n");

        machine.write(path.join(elsewhere, "global.config.jsonc"), JSON.stringify({ envOverrides: [{ load: file, applyTo: { type: "path", target: "**" } }] }));

        expect(readEnvOverrides({ project, env: { HOME: machine.home }, reserved: RESERVED }).values).toEqual({ A: "1" });
    });

    /** Outside a project, or with no global file, there is nothing to read. */
    it("should give nothing outside a project or without a global file", () => {
        expect(readEnvOverrides({ project: undefined, env: machine.env, reserved: RESERVED }).values).toEqual({});
        expect(readEnvOverrides({ project: machine.project("work/app"), env: machine.env, reserved: RESERVED }).values).toEqual({});
    });
});
