import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Context } from "@sous-io/sous-plugin-api";
import { checkGitHooks, gitHooksCheck } from "./doctor-check.js";

let root: string;

beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sous-init-doctor-")));
});

afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
});

/** A context whose git reports `hooksPath` as core.hooksPath and `tracked` as the tracked files, recording each command. */
function context(options: { hooksPath?: string; tracked?: string } = {}, commands: string[][] = []): Context {
    const git = {
        run: async (args: string[]) => {
            commands.push(args);

            if (args[0] === "ls-files") {
                return { exitCode: 0, stdout: options.tracked ?? "", stderr: "" };
            }

            return options.hooksPath === undefined || args.length === 3 ? { exitCode: args.length === 3 ? 0 : 1, stdout: "", stderr: "" } : { exitCode: 0, stdout: `${options.hooksPath}\n`, stderr: "" };
        },
    };

    return {
        project: { root, sousDir: path.join(root, ".sous"), configPath: undefined, confDir: path.join(root, ".sous", "conf.d") },
        services: { has: (name: string) => name === "git.runner", get: () => git },
    } as unknown as Context;
}

describe("the git hooks doctor check", () => {
    beforeEach(() => {
        fs.mkdirSync(path.join(root, ".githooks"));
        fs.writeFileSync(path.join(root, ".githooks/post-checkout"), "#!/bin/sh\n");
    });

    /**
     * A project with tracked hooks in .githooks/ and core.hooksPath pointing there is fine.
     *
     * .githooks/post-checkout tracked, core.hooksPath = .githooks -> ok
     */
    it("should find the hooks on", async () => {
        expect(await checkGitHooks(context({ hooksPath: ".githooks", tracked: ".githooks/post-checkout" }))).toEqual({ status: "ok" });
    });

    /**
     * Tracked hooks with core.hooksPath unset are off in this clone: a problem, and the fix only sets
     * core.hooksPath.
     */
    it("should report hooks that are off, and fix it by setting core.hooksPath only", async () => {
        const commands: string[][] = [];
        const ctx = context({ tracked: ".githooks/post-checkout" }, commands);
        const found = await checkGitHooks(ctx);

        expect(found).toMatchObject({ status: "problem", summary: "This project has git hooks in .githooks/, but they are off in this clone.", fix: "Point git at .githooks/ in this clone" });

        await gitHooksCheck.fix!(ctx, {} as never);

        expect(commands.at(-1)).toEqual(["config", "core.hooksPath", ".githooks"]);
        expect(fs.readdirSync(path.join(root, ".githooks"))).toEqual(["post-checkout"]);
    });

    /** A .githooks/ folder git does not track is not the project's hooks: no message. */
    it("should say nothing about an untracked folder", async () => {
        expect(await checkGitHooks(context({}))).toEqual({ status: "ok" });
    });
});

describe("the git hooks doctor check without hooks", () => {
    /** A project without a .githooks/ folder gets no message at all. */
    it("should say nothing for a project without hooks", async () => {
        expect(await checkGitHooks(context({}))).toEqual({ status: "ok" });
    });
});
