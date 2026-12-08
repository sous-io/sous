/**
 * Writing overrides from the command line, through the real CLI: each command's default scope,
 * the four override flags, the entry sous adds to `$SOUS_HOME/global.config.jsonc`, the override
 * lockfile for a subscription only an override holds, `vars ask` storing a local answer in the
 * env override and reading it back, the sentence a project with no name gets, and `sous doctor`
 * removing an entry a renamed project left behind.
 *
 * `HOME` and `SOUS_HOME` are inside the test's temporary directory, and the recipes come from a
 * local fixture repository, so nothing here reaches the user's home directory or the network.
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseDocument } from "@sous-io/sous-lib-documents";
import { makeTmpDir, type TmpDir } from "../utils/tmp.js";
import { buildFixtureRepo, gitIn, writeFixtureFile } from "../utils/fixture-repo.js";
import { binPath } from "../utils/sous-bin.js";

/** Per-test budget: each one boots the real CLI several times. */
const CLI_TIMEOUT = 120_000;

let tmp: TmpDir;
let home: string;
let sousHome: string;
let repo: string;
let project: string;

/** Runs `sous <args...>` through the real bin, from `cwd`, with no terminal. */
function sous(cwd: string, ...args: string[]): { status: number | null; stdout: string; stderr: string } {
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home, SOUS_HOME: sousHome };

    delete env.SOUS_CONFIG;
    delete env.SOUS_DIR;
    delete env.SOUS_CONFD;
    delete env.CI;

    const result = spawnSync(process.execPath, [binPath, ...args], { cwd, encoding: "utf8", env, input: "" });

    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Runs `sous` in the project and expects it to succeed; returns everything it printed, one space between words. */
function sousOk(...args: string[]): string {
    const result = sous(project, ...args);

    expect(result.status, `${args.join(" ")}\n${result.stdout}${result.stderr}`).toBe(0);

    return `${result.stdout}${result.stderr}`.replace(/\s+/g, " ");
}

/** A JSONC file as data, or `undefined` when it does not exist. */
function readJsonc(file: string): Record<string, any> | undefined {
    return fs.existsSync(file) ? (parseDocument(fs.readFileSync(file, "utf8"), "jsonc").value() as Record<string, any>) : undefined;
}

/** The override folder of a scope, inside `$SOUS_HOME/overrides`. */
function overrideFolder(...parts: string[]): string {
    return path.join(sousHome, "overrides", ...parts);
}

/** The entries of one list in global.config.jsonc. */
function globalEntries(list: "configOverrides" | "envOverrides"): Array<Record<string, unknown>> {
    return (readJsonc(path.join(sousHome, "global.config.jsonc"))?.[list] as Array<Record<string, unknown>> | undefined) ?? [];
}

beforeAll(async () => {
    tmp = makeTmpDir("sous-override-writes-");
    home = fs.realpathSync(tmp.path);
    sousHome = path.join(home, ".sous");
    repo = path.join(home, "fixtures");
    project = path.join(home, "work", "app");

    await buildFixtureRepo(repo, "fixtures", [
        {
            namespace: "workflow",
            name: "notes",
            version: "1.0.0",
            variables: [
                { name: "notesDir", type: "string", prompt: "Where do notes go?", description: "The folder notes are written to.", example: "docs/notes", scope: "shared" },
                { name: "editor", type: "string", prompt: "Which editor?", description: "The editor this machine opens notes in.", example: "vim", scope: "local" },
            ],
            files: { "skills/notes/SKILL.md": "# notes\n" },
        },
        { namespace: "workflow", name: "extra", version: "1.0.0", files: { "skills/extra/SKILL.md": "# extra\n" } },
    ]);
    fs.mkdirSync(project, { recursive: true });
    gitIn(project, "init", "--quiet");
    writeFixtureFile(
        path.join(project, ".sous", "sous.config.jsonc"),
        ['{', '  "name": "App",', '  "repos": { "the-pantry": { "enabled": false } },', '  "subscriptions": { "core": { "enabled": false } }', "}", ""].join("\n"),
    );
}, CLI_TIMEOUT);

afterAll(() => {
    tmp.cleanup();
});

describe("writing overrides from the command line", () => {
    /**
     * `repo add` and `subscription add` write the project's committed config by default; with
     * `--for-me` they write the override for this project, list its folder once in
     * global.config.jsonc, and pin what only the override holds in the override lockfile.
     *
     * sous repo add <repo> --name fixtures --trust --for-me
     * sous subscription add workflow/extra --yes --no-build --for-me
     */
    it(
        "should trust a repository and subscribe for me, pinning in the override lockfile",
        () => {
            sousOk("repo", "add", repo, "--name", "fixtures", "--trust", "--for-me");
            sousOk("subscription", "add", "workflow/extra", "--yes", "--no-build", "--for-me");

            expect(fs.existsSync(path.join(project, ".sous", "conf.d", "500-repos.jsonc"))).toBe(false);
            expect(fs.existsSync(path.join(project, ".sous", "conf.d", "510-subscriptions.jsonc"))).toBe(false);
            expect(readJsonc(overrideFolder("projects", "App", "conf.d", "500-repos.jsonc"))?.repos.fixtures.url).toBeDefined();
            expect(Object.keys(readJsonc(overrideFolder("projects", "App", "conf.d", "510-subscriptions.jsonc"))?.subscriptions ?? {})).toEqual(["workflow/extra"]);
            expect(globalEntries("configOverrides")).toEqual([{ load: "~/.sous/overrides/projects/App/conf.d/*", applyTo: { type: "name", target: "App" }, managedBy: "sous" }]);

            const projectLock = JSON.parse(fs.readFileSync(path.join(project, ".sous", "sous.lock.json"), "utf8")) as { recipes: Record<string, unknown> };
            const overrideLocks = fs.readdirSync(overrideFolder("locks"));

            expect(Object.keys(projectLock.recipes)).not.toContain("workflow/extra");
            expect(overrideLocks).toHaveLength(1);
            expect(fs.readFileSync(overrideFolder("locks", overrideLocks[0]!), "utf8")).toContain("workflow/extra");
        },
        CLI_TIMEOUT * 2,
    );

    /**
     * `subscription disable`, `set` and `config set` write where the flag says.
     *
     * sous subscription disable workflow/extra --for-me --no-build
     * sous set always-pull workflow/extra on --for-me --no-build
     * sous config set compilation.includeSourceComments false --for-me-everywhere
     */
    it(
        "should switch, set and config set in the override the flag names",
        () => {
            sousOk("set", "always-pull", "workflow/extra", "on", "--for-me", "--no-build", "--yes");
            sousOk("subscription", "disable", "workflow/extra", "--for-me", "--no-build");
            sousOk("config", "set", "compilation.includeSourceComments", "false", "--for-me-everywhere");

            expect(readJsonc(overrideFolder("projects", "App", "conf.d", "510-subscriptions.jsonc"))?.subscriptions["workflow/extra"]).toMatchObject({ alwaysPull: true, enabled: false });
            expect(readJsonc(overrideFolder("everywhere", "conf.d", "100-config.jsonc"))).toEqual({ compilation: { includeSourceComments: false } });
            expect(globalEntries("configOverrides").map((entry) => entry.load)).toEqual(["~/.sous/overrides/projects/App/conf.d/*", "~/.sous/overrides/everywhere/conf.d/*"]);
            expect(JSON.parse(sous(project, "config", "get", "compilation.includeSourceComments", "--json").stdout).value).toBe(false);
        },
        CLI_TIMEOUT * 2,
    );

    /**
     * `tool` commands default to `--for-me`; `plugin` commands to `--for-everyone`, and take
     * `--for-this-checkout`. Two override flags at once are refused.
     *
     * sous tool enable codex --no-build                       // -> the override for this project
     * sous plugin disable codex --for-this-checkout --no-build
     * sous tool set codex --command x --for-me --for-everyone // -> Error
     */
    it(
        "should write tool settings for me by default, and refuse two override flags",
        () => {
            sousOk("tool", "enable", "codex", "--no-build");
            sousOk("plugin", "disable", "codex", "--for-this-checkout", "--no-build");

            const checkout = path.join(sousHome, "overrides", "paths", ...project.split(path.sep).filter((part) => part !== ""));

            expect(readJsonc(overrideFolder("projects", "App", "conf.d", "540-tools.jsonc"))).toEqual({ tools: { codex: { enabled: true } } });
            expect(readJsonc(path.join(checkout, "conf.d", "540-tools.jsonc"))).toEqual({ plugins: { "@sous-io/sous-plugin-codex": { enabled: false } } });
            expect(globalEntries("configOverrides").at(-1)).toEqual({
                load: `~/.sous/overrides/paths/${project.split(path.sep).filter((part) => part !== "").join("/")}/conf.d/*`,
                applyTo: { type: "path", target: "~/work/app", includeWorktrees: false },
                managedBy: "sous",
            });
            expect(fs.existsSync(path.join(project, ".sous", "conf.d", "540-tools.jsonc"))).toBe(false);

            const both = sous(project, "tool", "set", "codex", "--command", "x", "--for-me", "--for-everyone");

            expect(both.status).not.toBe(0);
            expect(both.stderr.replace(/\s+/g, " ")).toContain("--for-everyone and --for-me cannot be used together");
        },
        CLI_TIMEOUT * 2,
    );

    /**
     * `vars ask` stores a shared answer in .sous/.env and a local one in the env override for
     * this project; the next command reads the local one back from there. `--for-this-checkout`
     * still writes .sous/.env.local.
     *
     * sous subscription add workflow/notes --yes --no-build --answer notesDir=docs/notes --answer editor=vim
     * sous vars show editor   // -> from an env override file
     */
    it(
        "should store a local answer in the env override and read it back",
        () => {
            sousOk("subscription", "add", "workflow/notes", "--yes", "--no-build", "--answer", "notesDir=docs/notes", "--answer", "editor=vim");

            expect(fs.readFileSync(path.join(project, ".sous", ".env"), "utf8")).toContain("docs/notes");
            expect(fs.readFileSync(overrideFolder("projects", "App", ".env"), "utf8")).toContain("vim");
            expect(globalEntries("envOverrides")).toEqual([{ load: "~/.sous/overrides/projects/App/.env", applyTo: { type: "name", target: "App" }, managedBy: "sous" }]);

            const shown = JSON.parse(sous(project, "vars", "show", "editor", "--json").stdout) as { value?: string; source?: { file: string } };

            expect(shown.source?.file).toBe("override");

            sousOk("vars", "ask", "editor", "--answer", "editor=nano", "--for-this-checkout");
            expect(fs.readFileSync(path.join(project, ".sous", ".env.local"), "utf8")).toContain("nano");
        },
        CLI_TIMEOUT * 2,
    );

    /**
     * A project with no name, in a linked worktree, writes `--for-me` for its main checkout and
     * every worktree of it, and says so.
     *
     * sous config set compilation.includeSourceComments true --for-me
     * // -> This project has no name, so the override applies to <main checkout> and its worktrees.
     */
    it(
        "should fall back to the main checkout for a project with no name, and say so",
        () => {
            const main = path.join(home, "src", "plain");

            fs.mkdirSync(main, { recursive: true });
            gitIn(main, "init", "--quiet");
            writeFixtureFile(path.join(main, ".sous", "sous.config.jsonc"), '{ "repos": { "the-pantry": { "enabled": false } }, "subscriptions": { "core": { "enabled": false } } }\n');
            gitIn(main, "add", "-A");
            gitIn(main, "-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "--quiet", "-m", "init");

            const tree = path.join(home, "trees", "feature");

            gitIn(main, "worktree", "add", "--quiet", tree);

            const result = sous(tree, "config", "set", "compilation.includeSourceComments", "true", "--for-me");

            expect(result.status, result.stderr).toBe(0);
            expect(result.stderr.replace(/\s+/g, " ")).toContain(`This project has no name, so the override applies to ${main} and its worktrees.`);
            expect(globalEntries("configOverrides").at(-1)).toMatchObject({ applyTo: { type: "path", target: "~/src/plain", includeWorktrees: true }, managedBy: "sous" });
        },
        CLI_TIMEOUT,
    );

    /**
     * Renaming the project leaves the entries for its old name matching nothing: `sous doctor`
     * reports them, and `--yes` removes them.
     *
     * (rename App to Shop) sous doctor --yes   // -> the projects/App entries are gone
     */
    it(
        "should remove entries a renamed project left behind with sous doctor --yes",
        () => {
            const config = path.join(project, ".sous", "sous.config.jsonc");

            fs.writeFileSync(config, fs.readFileSync(config, "utf8").replace('"name": "App"', '"name": "Shop"'));

            const found = sous(project, "doctor", "--dry-run");

            expect(`${found.stdout}${found.stderr}`.replace(/\s+/g, " ")).toContain("override entries sous wrote that match no project");

            sous(project, "doctor", "--yes");

            const loads = [...globalEntries("configOverrides"), ...globalEntries("envOverrides")].map((entry) => entry.load);

            expect(loads.some((load) => String(load).includes("/projects/App/"))).toBe(false);
            expect(loads).toContain("~/.sous/overrides/everywhere/conf.d/*");
        },
        CLI_TIMEOUT,
    );
});
