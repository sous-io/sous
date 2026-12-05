/**
 * The generated `scripts/init-new-worktree.mjs` and the hooks that call it, run for real: a git
 * repository built in a temporary directory, real `git worktree add`, checkout and merge, and the
 * real hooks. The build command is a stand-in that writes the agent file and counts its runs, so
 * nothing outside the temporary directory is read or written.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_HOOKS, hookFile } from "../src/hooks.js";
import { DEFAULT_AGENT_FILES, DEFAULT_COPY, worktreeScript } from "../src/worktree-script.js";

let tmp: string;
let main: string;
let env: NodeJS.ProcessEnv;

/** Runs git in a directory, failing the test when it fails. */
function git(cwd: string, ...args: string[]): string {
    const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });

    if (result.status !== 0) {
        throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
    }

    return `${result.stdout}${result.stderr}`;
}

/** How many times the stand-in build ran in a checkout. */
function builds(checkout: string): number {
    const file = path.join(checkout, "builds.log");

    return fs.existsSync(file) ? fs.readFileSync(file, "utf8").length : 0;
}

beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sous-worktree-script-")));
    main = path.join(tmp, "main");
    // A home of its own, so no global git config or hooks folder of the machine applies.
    env = {
        PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ""}`,
        HOME: path.join(tmp, "home"),
        SOUS_HOME: path.join(tmp, "sous-home"),
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "test",
        GIT_AUTHOR_EMAIL: "test@example.test",
        GIT_COMMITTER_NAME: "test",
        GIT_COMMITTER_EMAIL: "test@example.test",
    };
    fs.mkdirSync(env.HOME!, { recursive: true });
    fs.mkdirSync(main, { recursive: true });

    // The stand-in build writes the agent file and adds one character to builds.log.
    const build = ["node", "-e", "const fs=require('fs');fs.mkdirSync('.claude/rules',{recursive:true});fs.writeFileSync('.claude/rules/SOUS-MEMORIES.md','x');fs.appendFileSync('builds.log','b')"];
    const write = (file: string, text: string, mode = 0o644) => {
        fs.mkdirSync(path.dirname(path.join(main, file)), { recursive: true });
        fs.writeFileSync(path.join(main, file), text, { mode });
    };

    write("scripts/init-new-worktree.mjs", worktreeScript({ manager: null, build, copy: DEFAULT_COPY, agentFiles: DEFAULT_AGENT_FILES, hooksFolder: ".githooks" }), 0o755);

    for (const hook of DEFAULT_HOOKS) {
        write(`.githooks/${hook}`, hookFile(hook), 0o755);
    }

    write(".gitignore", "/.claude/\n/.sous/.env.local\nbuilds.log\n");
    write(".sous/sous.config.jsonc", "{}\n");
    write(".sous/.env.local", "LOGIN=me\n");

    git(main, "init", "-q", "-b", "main");
    git(main, "config", "core.hooksPath", ".githooks");
    git(main, "add", "-A");
    git(main, "commit", "-qm", "first");
});

afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
});

describe("the worktree script, run by git's hooks", () => {
    /**
     * `git worktree add` should leave the new worktree with the gitignored files copied from the
     * main checkout and the agent files built.
     */
    it("should set up a new worktree", () => {
        const worktree = path.join(tmp, "feature");

        git(main, "worktree", "add", "-q", worktree, "-b", "feature");

        expect(fs.readFileSync(path.join(worktree, ".sous/.env.local"), "utf8")).toBe("LOGIN=me\n");
        expect(fs.existsSync(path.join(worktree, ".claude/rules/SOUS-MEMORIES.md"))).toBe(true);
        expect(builds(worktree)).toBe(1);
    });

    /**
     * A file the worktree already has is never overwritten, and the main checkout is never copied
     * into.
     */
    it("should never overwrite a file, nor copy into the main checkout", () => {
        const worktree = path.join(tmp, "feature");

        git(main, "worktree", "add", "-q", worktree, "-b", "feature");
        fs.writeFileSync(path.join(worktree, ".sous/.env.local"), "LOGIN=other\n");
        fs.rmSync(path.join(main, ".sous/.env.local"));

        spawnSync(process.execPath, ["scripts/init-new-worktree.mjs"], { cwd: worktree, env });
        spawnSync(process.execPath, ["scripts/init-new-worktree.mjs"], { cwd: main, env });

        expect(fs.readFileSync(path.join(worktree, ".sous/.env.local"), "utf8")).toBe("LOGIN=other\n");
        expect(fs.existsSync(path.join(main, ".sous/.env.local"))).toBe(false);
    });

    /**
     * A branch checkout or a merge that changes nothing the build reads should not build again; one
     * that changes `.sous/` should.
     */
    it("should build again only when the build's inputs changed", () => {
        const worktree = path.join(tmp, "feature");

        git(main, "worktree", "add", "-q", worktree, "-b", "feature");
        git(worktree, "checkout", "-q", "-b", "other");
        fs.writeFileSync(path.join(worktree, "README.md"), "readme\n");
        git(worktree, "add", "-A");
        git(worktree, "commit", "-qm", "readme");
        git(worktree, "checkout", "-q", "feature");
        expect(builds(worktree)).toBe(1);

        git(worktree, "checkout", "-q", "other");
        fs.writeFileSync(path.join(worktree, ".sous/memories.md"), "memory\n");
        git(worktree, "add", "-A");
        git(worktree, "commit", "-qm", "memory");
        // Leaving the branch removes the memory, and the merge brings it back: two builds.
        git(worktree, "checkout", "-q", "feature");
        expect(builds(worktree)).toBe(2);
        git(worktree, "merge", "-q", "other");
        expect(builds(worktree)).toBe(3);
    });
});

describe("the worktree script, run after a rebase", () => {
    /** A rebase that brings in a change to `.sous/` should build once; an amend should not build. */
    it("should build after a rebase that changes the build's inputs, and not after an amend", () => {
        const worktree = path.join(tmp, "feature");

        git(main, "worktree", "add", "-q", worktree, "-b", "feature");
        fs.writeFileSync(path.join(worktree, "notes.txt"), "notes\n");
        git(worktree, "add", "-A");
        git(worktree, "commit", "-qm", "notes");
        git(worktree, "commit", "-q", "--amend", "-m", "notes, amended");
        expect(builds(worktree)).toBe(1);

        fs.writeFileSync(path.join(main, ".sous/memories.md"), "memory\n");
        git(main, "add", "-A");
        git(main, "commit", "-qm", "memory");
        git(worktree, "rebase", "-q", "main");

        expect(fs.existsSync(path.join(worktree, ".sous/memories.md"))).toBe(true);
        expect(builds(worktree)).toBe(2);
    });
});

describe("the worktree script, run by Claude Code's session start", () => {
    /** With the agent files present, it should do nothing and print nothing. */
    it("should say nothing when the agent files are there", () => {
        fs.mkdirSync(path.join(main, ".claude/rules"), { recursive: true });
        fs.writeFileSync(path.join(main, ".claude/rules/SOUS-MEMORIES.md"), "x");

        const result = spawnSync(process.execPath, ["scripts/init-new-worktree.mjs", "session-start"], { cwd: main, env, encoding: "utf8" });

        expect(result.stdout).toBe("");
        expect(result.status).toBe(0);
    });

    /**
     * With the agent files missing, it should start the build in the background, tell the agent so
     * at once, and the build should finish by itself.
     */
    it("should build missing agent files in the background, and say so", async () => {
        const result = spawnSync(process.execPath, ["scripts/init-new-worktree.mjs", "session-start"], { cwd: main, env, encoding: "utf8" });

        expect(result.status).toBe(0);
        expect(result.stdout).toContain("are missing, so scripts/init-new-worktree.mjs is building them in the background");

        const deadline = Date.now() + 20_000;

        while (!fs.existsSync(path.join(main, ".claude/rules/SOUS-MEMORIES.md")) && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 100));
        }

        expect(fs.existsSync(path.join(main, ".claude/rules/SOUS-MEMORIES.md"))).toBe(true);
    });
});

describe("the worktree script, run after an install", () => {
    /** In a fresh clone, the package script's call should point git at the hooks and build. */
    it("should turn the hooks on and build in a fresh clone", () => {
        const clone = path.join(tmp, "clone");

        git(tmp, "clone", "-q", main, clone);
        expect(spawnSync("git", ["config", "--local", "core.hooksPath"], { cwd: clone, env }).status).not.toBe(0);

        spawnSync(process.execPath, ["scripts/init-new-worktree.mjs", "after-install"], { cwd: clone, env });

        expect(git(clone, "config", "core.hooksPath").trim()).toBe(".githooks");
        expect(builds(clone)).toBe(1);
    });
});
