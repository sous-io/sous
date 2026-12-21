/**
 * A machine and a project on disk for the overrides tests: a temporary `$SOUS_HOME`, a project
 * (optionally a linked git worktree of a main checkout, laid out the way git lays it out), and an
 * engine with the real plugins the overrides plugin uses.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createEngine, DEFAULT_BUDGETS, type Engine } from "@sous-io/sous-lib-core";
import { BufferedReporter, definePlugin, type Environment, jsonSchema, type PluginDefinition, type ProjectInfo } from "@sous-io/sous-plugin-api";
import { confdPlugin } from "@sous-io/sous-plugin-confd";
import { doctorPlugin } from "@sous-io/sous-plugin-doctor";
import { configFilesPlugin } from "@sous-io/sous-plugin-config-files";
import { expressionsPlugin } from "@sous-io/sous-plugin-expressions";
import { createIgnoredRecord } from "@sous-io/sous-plugin-formats";
import { gitPlugin } from "@sous-io/sous-plugin-git";
import { hostPlugin } from "@sous-io/sous-plugin-host";
import { liquidPlugin } from "@sous-io/sous-plugin-liquid";
import { variablesPlugin } from "@sous-io/sous-plugin-variables";
import { overridesPlugin } from "../src/index.js";

/** A temporary machine: a home directory, `$SOUS_HOME` inside it, and room for projects. */
export interface TestMachine {
    /** The temporary directory everything is in. */
    readonly root: string;
    /** The home directory (`HOME`). */
    readonly home: string;
    /** `$SOUS_HOME`. */
    readonly sousHome: string;
    /** The environment a run starts with. */
    readonly env: Environment;
    /** Writes a file, creating its folders. Returns its path. */
    write(file: string, text: string): string;
    /** Writes `$SOUS_HOME/global.config.jsonc`. */
    writeGlobal(value: unknown): string;
    /** Makes a project (a git checkout) at a folder inside the machine. */
    project(relative: string, files?: Readonly<Record<string, string>>): ProjectInfo;
    /** Makes a linked worktree of the checkout at `main`, at `relative`, holding a project. */
    worktree(main: string, relative: string, files?: Readonly<Record<string, string>>): ProjectInfo;
    cleanup(): void;
}

/** Stands in for the formats plugin's `formats.ignored`, the record of what reading files left out. */
const ignoredRecordPlugin = definePlugin({
    name: "test-formats-ignored",
    register(sous) {
        const record = createIgnoredRecord();

        sous.services.add("formats.ignored", () => record, { lifetime: "singleton" });
    },
});

/** Makes a machine in a temporary directory. */
export function makeMachine(): TestMachine {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sous-overrides-")));
    const home = path.join(root, "home");
    const sousHome = path.join(home, ".sous");
    const write = (file: string, text: string): string => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text, "utf8");

        return file;
    };
    const projectAt = (folder: string, files: Readonly<Record<string, string>>): ProjectInfo => {
        const sousDir = path.join(folder, ".sous");

        fs.mkdirSync(sousDir, { recursive: true });

        for (const [name, text] of Object.entries(files)) {
            write(path.join(sousDir, name), text);
        }

        const main = ["sous.config.js", "sous.config.jsonc", "sous.config.json"].find((name) => fs.existsSync(path.join(sousDir, name)));

        return { root: folder, sousDir, configPath: main === undefined ? undefined : path.join(sousDir, main), confDir: path.join(sousDir, "conf.d") };
    };

    fs.mkdirSync(sousHome, { recursive: true });

    return {
        root,
        home,
        sousHome,
        env: { HOME: home, SOUS_HOME: sousHome },
        write,
        writeGlobal: (value) => write(path.join(sousHome, "global.config.jsonc"), `// Machine-wide sous settings.\n${JSON.stringify(value, null, 4)}\n`),
        project(relative, files = {}) {
            const folder = path.join(root, relative);

            fs.mkdirSync(path.join(folder, ".git"), { recursive: true });

            return projectAt(folder, files);
        },
        worktree(main, relative, files = {}) {
            const name = path.basename(relative);
            const gitDir = path.join(root, main, ".git", "worktrees", name);
            const folder = path.join(root, relative);

            write(path.join(gitDir, "commondir"), "../..\n");
            write(path.join(folder, ".git"), `gitdir: ${gitDir}\n`);

            return projectAt(folder, files);
        },
        cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
    };
}

/** A plugin owning the given top-level keys, with schemas that accept anything. */
export function keysPlugin(...keys: string[]): PluginDefinition {
    return definePlugin({
        name: "test-keys",
        version: "1.0.0",
        register(sous) {
            for (const id of keys) {
                sous.entities.add("config-key", { id, schema: jsonSchema({}) });
            }
        },
    });
}

/** An engine with the real plugins the overrides plugin works with, and a buffered reporter. */
export function makeEngine(project: ProjectInfo | undefined, env: Environment): { engine: Engine; reporter: BufferedReporter } {
    const reporter = new BufferedReporter();
    const engine = createEngine({
        project,
        env,
        reporter,
        // Busy test machines run slow; a budget warning would land among the warnings asserted on.
        budgets: Object.fromEntries(Object.keys(DEFAULT_BUDGETS).map((category) => [category, false])),
        builtIns: [hostPlugin, ignoredRecordPlugin, gitPlugin, doctorPlugin, variablesPlugin, liquidPlugin, expressionsPlugin, configFilesPlugin, confdPlugin, overridesPlugin, keysPlugin("tools", "colors", "order")],
    });

    return { engine, reporter };
}
