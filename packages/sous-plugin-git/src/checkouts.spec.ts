import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { git } from "../test/helpers.js";
import { createGitCheckouts, findCheckout } from "./checkouts.js";

let tmp: string;

beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sous-git-checkouts-")));
});

afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
});

/** Writes a file under the temporary folder, making its folders. */
function write(relative: string, text: string): void {
    const file = path.join(tmp, relative);

    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
}

/** A main checkout at `main/` with a linked worktree at `feature/`, written the way git writes them. */
function mainWithWorktree(): void {
    fs.mkdirSync(path.join(tmp, "main", ".git", "worktrees", "feature"), { recursive: true });
    write("main/.git/worktrees/feature/commondir", "../..\n");
    write("main/.git/worktrees/feature/gitdir", `${path.join(tmp, "feature", ".git")}\n`);
    write("feature/.git", `gitdir: ${path.join(tmp, "main", ".git", "worktrees", "feature")}\n`);
}

describe("findCheckout()", () => {
    /**
     * findCheckout should find the main checkout itself: its root is its own main checkout.
     *
     * findCheckout("/work/main/apps/web");
     * // -> { root: "/work/main", isWorktree: false, mainRoot: "/work/main", mainPath: "/work/main/apps/web" }
     */
    it("should describe a main checkout and a folder below it", () => {
        mainWithWorktree();
        fs.mkdirSync(path.join(tmp, "main", "apps", "web"), { recursive: true });

        expect(findCheckout(path.join(tmp, "main", "apps", "web"))).toEqual({
            root: path.join(tmp, "main"),
            isWorktree: false,
            mainRoot: path.join(tmp, "main"),
            mainPath: path.join(tmp, "main", "apps", "web"),
        });
    });

    /**
     * findCheckout should follow a linked worktree's `.git` file and its `commondir` to the main
     * checkout, keeping the directory's path inside the checkout.
     *
     * findCheckout("/work/feature/apps/web");
     * // -> { root: "/work/feature", isWorktree: true, mainRoot: "/work/main", mainPath: "/work/main/apps/web" }
     */
    it("should find a linked worktree's main checkout", () => {
        mainWithWorktree();

        expect(findCheckout(path.join(tmp, "feature"))).toEqual({
            root: path.join(tmp, "feature"),
            isWorktree: true,
            mainRoot: path.join(tmp, "main"),
            mainPath: path.join(tmp, "main"),
        });
        expect(findCheckout(path.join(tmp, "feature", "apps", "web"))?.mainPath).toBe(path.join(tmp, "main", "apps", "web"));
    });

    /**
     * findCheckout should use the bare repository's own folder as the main checkout when the common
     * git folder is not named `.git`.
     *
     * // feature/.git -> gitdir: /work/repo.git/worktrees/feature, commondir "../.."
     * findCheckout("/work/feature").mainRoot; // -> "/work/repo.git"
     */
    it("should use a bare repository's folder as the main checkout", () => {
        fs.mkdirSync(path.join(tmp, "repo.git", "worktrees", "feature"), { recursive: true });
        write("repo.git/worktrees/feature/commondir", "../..\n");
        write("feature/.git", `gitdir: ${path.join(tmp, "repo.git", "worktrees", "feature")}\n`);

        expect(findCheckout(path.join(tmp, "feature"))).toMatchObject({ isWorktree: true, mainRoot: path.join(tmp, "repo.git") });
    });

    /**
     * findCheckout should treat a `.git` file with no `commondir` (a submodule) as a checkout of its
     * own, and a relative `gitdir` as relative to the checkout.
     *
     * // sub/.git -> gitdir: ../.git/modules/sub (no commondir there)
     * findCheckout("/work/sub"); // -> { root: "/work/sub", isWorktree: false, mainRoot: "/work/sub", ... }
     */
    it("should treat a submodule as its own main checkout", () => {
        fs.mkdirSync(path.join(tmp, ".git", "modules", "sub"), { recursive: true });
        write("sub/.git", "gitdir: ../.git/modules/sub\n");

        expect(findCheckout(path.join(tmp, "sub"))).toEqual({
            root: path.join(tmp, "sub"),
            isWorktree: false,
            mainRoot: path.join(tmp, "sub"),
            mainPath: path.join(tmp, "sub"),
        });
    });

    /**
     * findCheckout should agree with a real `git worktree add`.
     *
     * git worktree add ../feature  // findCheckout("feature").mainRoot -> the main checkout
     */
    it("should match what git itself writes for a worktree", () => {
        const main = path.join(tmp, "real-main");

        fs.mkdirSync(main);
        git(main, "init", "-q");
        git(main, "commit", "-q", "--allow-empty", "-m", "first");
        git(main, "worktree", "add", "-q", path.join(tmp, "real-feature"));

        expect(findCheckout(path.join(tmp, "real-feature"))).toEqual({
            root: path.join(tmp, "real-feature"),
            isWorktree: true,
            mainRoot: main,
            mainPath: main,
        });
    });
});

describe("createGitCheckouts()", () => {
    /**
     * The service should cache each directory's answer, so a checkout created later is not seen.
     *
     * checkouts.find(dir); // -> undefined, and still undefined after `.git` appears
     */
    it("should cache the answer per directory", () => {
        const checkouts = createGitCheckouts();
        const folder = path.join(tmp, "later");

        fs.mkdirSync(folder);
        const first = checkouts.find(folder);

        fs.mkdirSync(path.join(folder, ".git"));

        expect(checkouts.find(folder)).toBe(first);
        expect(findCheckout(folder)?.root).toBe(folder);
    });
});
