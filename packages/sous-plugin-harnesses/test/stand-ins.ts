/**
 * Stand-ins for the plugins sous-plugin-harnesses depends on: `host.processes` (real child processes, so
 * a test can run a small script as the "tool"), the `build` intent, `sous.migrations`, and
 * `confd.managed` (writing real files in the project's `conf.d`). No real tool is ever run.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createEngine, type Engine } from "@sous-io/sous-lib-core";
import { parseDocument } from "@sous-io/sous-lib-documents";
import { BufferedReporter, definePlugin, IntentOutputs, type JsonObject, type PluginDefinition, type ProjectInfo } from "@sous-io/sous-plugin-api";
import type { ConfdManaged } from "@sous-io/sous-plugin-confd/types";
import type { MigrationDefinition } from "@sous-io/sous-plugin-migrations/types";
import type { OverrideWriteScope } from "@sous-io/sous-lib-override-flags";
import type { Overrides, OverrideWriteTarget } from "@sous-io/sous-plugin-overrides/types";
import { expandHome } from "@sous-io/sous-plugin-host";
import type { HostPackage, HostProcesses, HostSousHome, ProcessResult } from "@sous-io/sous-plugin-host/types";
import harnessesPlugin from "../src/index.js";
import packageJson from "../package.json" with { type: "json" };

/** A temporary directory, removed by `cleanup()`. */
export function makeTmpDir(prefix = "sous-harnesses-"): { path: string; cleanup(): void } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));

    return { path: dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/** A project rooted at `root`. */
export function projectAt(root: string): ProjectInfo {
    return { root, sousDir: path.join(root, ".sous"), configPath: path.join(root, ".sous", "sous.config.yaml"), confDir: path.join(root, ".sous", "conf.d") };
}

/** Writes a node script and returns its path. The script gets `argv` and `stdin`. */
export function script(dir: string, name: string, body: string): string {
    const file = path.join(dir, name);

    fs.writeFileSync(file, body, "utf8");

    return file;
}

/** What a stand-in `host.processes` was asked to run. */
export interface ProcessCall {
    kind: "run" | "interactive";
    command: string;
    args: readonly string[];
    cwd?: string;
    input?: string;
}

/** `host.processes`, running real child processes and recording each call. */
export function processesStandIn(calls: ProcessCall[]): HostProcesses {
    const start = (command: string, args: readonly string[], options: { cwd?: string; input?: string; timeoutMs?: number; stdio: "pipe" | "inherit" }) =>
        new Promise<ProcessResult>((resolve, reject) => {
            const began = Date.now();
            const child = spawn(command, [...args], { cwd: options.cwd, stdio: options.stdio === "inherit" ? ["ignore", "ignore", "ignore"] : "pipe" });
            let stdout = "";
            let stderr = "";
            let timedOut = false;
            const timer = options.timeoutMs === undefined ? undefined : setTimeout(() => { timedOut = true; child.kill(); }, options.timeoutMs);

            child.stdout?.on("data", (chunk) => (stdout += chunk));
            child.stderr?.on("data", (chunk) => (stderr += chunk));
            child.on("error", reject);
            child.on("close", (exitCode, signal) => {
                clearTimeout(timer);
                resolve({ command, args, exitCode, signal, stdout, stderr, durationMs: Date.now() - began, timedOut });
            });
            child.stdin?.end(options.input ?? "");
        });

    return {
        async run(command, args, options = {}) {
            calls.push({ kind: "run", command, args, ...(options.cwd ? { cwd: options.cwd } : {}), ...(options.input === undefined ? {} : { input: options.input }) });

            return start(command, args, { stdio: "pipe", ...(options.cwd ? { cwd: options.cwd } : {}), ...(options.input === undefined ? {} : { input: options.input }), ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }) });
        },
        runSync: () => {
            throw new Error("not used");
        },
        async runInteractive(command, args, options = {}) {
            calls.push({ kind: "interactive", command, args, ...(options.cwd ? { cwd: options.cwd } : {}) });
            const result = await start(command, args, { stdio: "inherit", ...(options.cwd ? { cwd: options.cwd } : {}) });

            return { exitCode: result.exitCode, signal: result.signal, durationMs: result.durationMs };
        },
        which: async () => undefined,
    };
}

/**
 * Stands in for sous-plugin-host: `host.processes`, plus the two services sous-plugin-variables reads for its
 * auto-variables, so a test can load the real sous-plugin-variables.
 */
export function hostStandIn(calls: ProcessCall[]): PluginDefinition {
    return definePlugin({
        name: "@sous-io/sous-plugin-host",
        version: packageJson.version,
        register(sous) {
            const pkg: HostPackage = {
                identity: () => ({ name: "@sous-io/sous", version: "9.8.7", root: "/opt/sous", realRoot: "/opt/sous", bin: undefined }),
            };
            const home: HostSousHome = {
                paths: () => ({
                    root: "/home/me/.sous",
                    store: "/home/me/.sous/cache",
                    indexCache: "/home/me/.sous/cache/_indexes",
                    tagCache: "/home/me/.sous/cache/_tags",
                    repos: "/home/me/.sous/repos",
                    links: "/home/me/.sous/sous.links.json",
                    readStrategies: "/home/me/.sous/cache/read-strategies.json",
                }),
                resolve: (...segments) => ["/home/me/.sous", ...segments].join("/"),
                home: () => "/home/me",
                expandHome: (value) => expandHome(value, "/home/me"),
            };

            sous.services.add("host.processes", () => processesStandIn(calls), { lifetime: "singleton" });
            sous.services.add("host.package", () => pkg, { lifetime: "singleton" });
            sous.services.add("host.sous-home", () => home, { lifetime: "singleton" });
        },
    });
}

/** Stands in for sous-plugin-build: a `build` intent that records its runs. */
export function buildStandIn(builds: { count: number; ok?: boolean }): PluginDefinition {
    return definePlugin({
        name: "@sous-io/sous-plugin-build",
        version: packageJson.version,
        register(sous) {
            sous.intents.add({
                intent: "build",
                handle: () => {
                    builds.count++;

                    return IntentOutputs.of({ ok: builds.ok ?? true, dryRun: false, watching: false, prepared: {} }) as never;
                },
            });
        },
    });
}

/** Stands in for sous-plugin-migrations: `sous.migrations.add` keeps what it is given. */
export function migrationsStandIn(added: MigrationDefinition[] = []): PluginDefinition {
    return definePlugin({
        name: "@sous-io/sous-plugin-migrations",
        version: packageJson.version,
        register: (sous) => sous.extensions.add("migrations", () => ({ add: (migration) => void added.push(migration) })),
    });
}

/**
 * `confd.managed` over the real `conf.d` directory of a project: edits a file through a document,
 * creating it as `{}` when missing, and writes it unless it is a dry run.
 */
export function managedStandIn(confDir: string): ConfdManaged {
    const pathOf = (name: string) => path.join(confDir, name);
    const textOf = (name: string) => (fs.existsSync(pathOf(name)) ? fs.readFileSync(pathOf(name), "utf8") : undefined);
    const managed: ConfdManaged = {
        path: pathOf,
        header: () => "",
        async read(name) {
            const text = textOf(name);

            return text === undefined ? undefined : (parseDocument(text, "jsonc").value() as JsonObject);
        },
        async edit(name, edit, options = {}) {
            const before = textOf(name);
            const document = parseDocument(before ?? "{}\n", "jsonc");

            edit(document.root());

            const text = document.toString();
            const changed = text !== (before ?? "{}\n");

            if (changed && options.dryRun !== true) {
                fs.mkdirSync(confDir, { recursive: true });
                fs.writeFileSync(pathOf(name), text);
            }

            return { file: pathOf(name), created: before === undefined && changed, changed, patches: { name, patches: [] }, text };
        },
        set: (name, key, value, options) => managed.edit(name, (root) => root.atPath(key).set(value), options),
        delete: (name, key, options) => managed.edit(name, (root) => root.atPath(key).delete(), options),
        in: (directory) => managedStandIn(directory),
    };

    return managed;
}

/** Stands in for sous-plugin-confd: `confd.managed` over the project's `conf.d`, which no file in this package reads back. */
export function confdStandIn(confDir: string): PluginDefinition {
    return definePlugin({
        name: "@sous-io/sous-plugin-confd",
        version: packageJson.version,
        register: (sous) => sous.services.add("confd.managed", () => managedStandIn(confDir), { lifetime: "singleton" }),
    });
}

/** The folder the overrides stand-in writes a scope to, inside the project's directory. */
export function overrideFolder(root: string, scope: OverrideWriteScope): string {
    return path.join(root, ".test-overrides", scope);
}

/**
 * Stands in for sous-plugin-overrides: each scope writes to its own folder inside the project's
 * directory, through the same managed-file stand-in, and says so in a notice.
 */
export function overridesStandIn(root: string): PluginDefinition {
    const writeTarget = (scope: OverrideWriteScope): OverrideWriteTarget => {
        const folder = overrideFolder(root, scope);

        return {
            scope,
            folder,
            confDir: path.join(folder, "conf.d"),
            envFile: path.join(folder, ".env"),
            applyTo: { type: "path", target: "**" },
            notice: `The override for ${scope} applies here.`,
            managed: managedStandIn(path.join(folder, "conf.d")),
            ensureEntry: async () => false,
        };
    };

    return definePlugin({
        name: "@sous-io/sous-plugin-overrides",
        version: packageJson.version,
        register: (sous) => sous.services.add("overrides", () => ({ writeTarget }) as unknown as Overrides, { lifetime: "singleton" }),
    });
}

/** Sets the `tools` config, as a config file would. */
export function toolsConfig(tools: Record<string, unknown>): PluginDefinition {
    return projectConfig({ tools });
}

/** Merges values into the config as the project's own file would: after every plugin's contributor. */
export function projectConfig(values: Record<string, unknown>, name = "test-project-config"): PluginDefinition {
    return definePlugin({
        name,
        version: "1.0.0",
        register(sous) {
            sous.config.contribute({ id: name, applyOrder: 89900, contribute: (config) => config.root().merge(values as never) });
        },
    });
}

/**
 * Applies the managed file `conf.d/540-tools.jsonc` as the confd plugin would, re-reading it on
 * every build, so a test sees what the commands wrote.
 */
export function toolsLayer(confDir: string): PluginDefinition {
    return definePlugin({
        name: "test-tools-layer",
        version: "1.0.0",
        register(sous) {
            sous.config.contribute({
                id: "confd/540-tools.jsonc",
                applyOrder: 90540,
                monitors: [],
                contribute(config) {
                    const file = path.join(confDir, "540-tools.jsonc");

                    if (fs.existsSync(file)) {
                        config.root().merge(parseDocument(fs.readFileSync(file, "utf8"), "jsonc").value());
                    }
                },
            });
        },
    });
}

/** An engine with sous-plugin-harnesses, its stand-ins and any extra plugins. */
export async function makeEngine(root: string, extra: PluginDefinition[] = [], builds: { count: number; ok?: boolean } = { count: 0 }): Promise<{ engine: Engine; reporter: BufferedReporter; calls: ProcessCall[]; builds: { count: number } }> {
    const reporter = new BufferedReporter();
    const calls: ProcessCall[] = [];
    const engine = createEngine({
        builtIns: [hostStandIn(calls), buildStandIn(builds), migrationsStandIn(), confdStandIn(path.join(root, ".sous", "conf.d")), overridesStandIn(root), harnessesPlugin, ...extra],
        reporter,
        project: projectAt(root),
    });

    await engine.buildConfig();

    return { engine, reporter, calls, builds };
}
