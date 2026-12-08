import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listOverrideFiles, matchTarget } from "./match.js";
import type { OverrideSubject } from "./types.js";

const worktree: OverrideSubject = {
    root: "/home/ada/trees/feature/apps/web",
    checkout: { root: "/home/ada/trees/feature", isWorktree: true, mainRoot: "/home/ada/code/sous", mainPath: "/home/ada/code/sous/apps/web" },
    name: "Sous",
};

describe("matchTarget()", () => {
    /**
     * A path target is a glob tested against the project folder, `~` expanded.
     *
     * matchTarget({ type: "path", target: "~/trees/**" }, worktree, "/home/ada").matched;   // true
     */
    it("should match the project folder", () => {
        expect(matchTarget({ type: "path", target: "~/trees/**" }, worktree, "/home/ada")).toMatchObject({ matched: true, reason: "Matched the project folder /home/ada/trees/feature/apps/web." });
        expect(matchTarget({ type: "path", target: "**" }, worktree, "/home/ada").matched).toBe(true);
    });

    /** A worktree also matches through its main checkout's counterpart, monorepo subfolder included, unless worktrees are left out. */
    it("should match a worktree through the main checkout", () => {
        expect(matchTarget({ type: "path", target: "/home/ada/code/sous/apps/web" }, worktree, "/home/ada")).toMatchObject({
            matched: true,
            reason: "Matched through the main checkout /home/ada/code/sous/apps/web.",
        });
        expect(matchTarget({ type: "path", target: "/home/ada/code/sous/apps/web", includeWorktrees: false }, worktree, "/home/ada").matched).toBe(false);
    });

    /** A name target is a glob tested against the project's name. */
    it("should match the project's name", () => {
        expect(matchTarget({ type: "name", target: "S*" }, worktree, "/home/ada")).toMatchObject({ matched: true, reason: "Matched the project name Sous." });
        expect(matchTarget({ type: "name", target: "Other" }, worktree, "/home/ada").matched).toBe(false);
        expect(matchTarget({ type: "name", target: "*" }, { root: "/x" }, "/home/ada")).toMatchObject({ matched: false, reason: "The project has no name." });
    });
});

describe("listOverrideFiles()", () => {
    let dir: string;

    beforeEach(() => {
        dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sous-match-")));
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    /**
     * A glob's matches are ordered and filtered like conf.d: by leading number, files sous does not
     * read skipped. Env entries keep every file.
     */
    it("should order and filter files like conf.d", () => {
        for (const name of ["10-b.json", "2-a.jsonc", "notes.txt"]) {
            fs.mkdirSync(path.join(dir, "conf.d"), { recursive: true });
            fs.writeFileSync(path.join(dir, "conf.d", name), "{}");
        }

        expect(listOverrideFiles("conf.d/*", "config", { home: dir, base: dir }).map((file) => file.name)).toEqual(["2-a.jsonc", "10-b.json"]);
        expect(listOverrideFiles("~/conf.d", "env", { home: dir, base: "/" }).map((file) => file.name)).toEqual(["2-a.jsonc", "10-b.json", "notes.txt"]);
    });
});
