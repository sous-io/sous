import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildCommand, DEFAULT_AGENT_FILES, DEFAULT_COPY, worktreeScript } from "./worktree-script.js";

describe("buildCommand()", () => {
    /**
     * A package script that runs `sous build` wins; else sous through the package manager when the
     * project depends on it; else `sous build` from the PATH. A package name ending in `/sous` is
     * not the sous command.
     *
     * buildCommand("pnpm", { "sous:build": "./bin/sous build" }, true)   // ["pnpm", "run", "sous:build"]
     */
    it("should pick the package script, then the package manager, then the PATH", () => {
        expect(buildCommand("pnpm", { "sous:build": "./bin/sous build --rebuild" }, true)).toEqual(["pnpm", "run", "sous:build"]);
        expect(buildCommand("pnpm", { build: "pnpm --filter @sous-io/sous build" }, true)).toEqual(["pnpm", "exec", "sous", "build"]);
        expect(buildCommand("npm", { prepare: "sous build" }, true)).toEqual(["npm", "exec", "--", "sous", "build"]);
        expect(buildCommand("yarn", {}, true)).toEqual(["yarn", "sous", "build"]);
        expect(buildCommand("bun", {}, true)).toEqual(["bun", "x", "sous", "build"]);
        expect(buildCommand("npm", {}, false)).toEqual(["sous", "build"]);
        expect(buildCommand(null, {}, false)).toEqual(["sous", "build"]);
    });
});

describe("worktreeScript()", () => {
    /**
     * The script should be valid JavaScript for Node, with its settings at the top as written for
     * the project.
     */
    it("should be a valid script holding the project's settings", () => {
        const text = worktreeScript({ manager: "yarn", build: ["yarn", "sous", "build"], copy: DEFAULT_COPY, agentFiles: DEFAULT_AGENT_FILES, hooksFolder: ".githooks" });
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sous-worktree-script-"));
        const file = path.join(dir, "init-new-worktree.mjs");

        try {
            fs.writeFileSync(file, text);

            const check = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });

            expect(check.stderr).toBe("");
            expect(check.status).toBe(0);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }

        expect(text).toContain('const PACKAGE_MANAGER = "yarn";');
        expect(text).toContain('    ".sous/.env.local",\n];');
        expect(text).toContain('const DEPENDENCY_FILES = ["package.json", "yarn.lock", ".yarnrc.yml"];');
        expect(text).toContain('const AGENT_FILES = [".claude/rules/SOUS-MEMORIES.md"];');
    });
});
