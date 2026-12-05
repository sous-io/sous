import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ConfigError, NonInteractiveError } from "@sous-io/sous-plugin-api";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hookFile, settingsLayer } from "../src/hooks.js";
import { handle } from "../src/init-hooks.js";
import { fakeGitRunner, fakePnpm, initContext } from "./helpers.js";

let tmp: string;
let root: string;

beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sous-init-hooks-")));
    root = path.join(tmp, "app");
    fs.mkdirSync(path.join(root, ".sous"), { recursive: true });
    fs.mkdirSync(path.join(root, ".git"), { recursive: true });
    fs.writeFileSync(path.join(root, ".sous", "sous.config.jsonc"), "{}");
});

afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
});

/** A context with a git repository whose top is `top` (the project root by default). */
function hooksContext(options: { top?: string | null; answers?: unknown[]; hooksPath?: string } = {}) {
    const git = fakeGitRunner({ ...(options.top === null ? {} : { top: options.top ?? root }), ...(options.hooksPath === undefined ? {} : { hooksPath: options.hooksPath }) });
    const context = initContext({ ...(options.answers === undefined ? {} : { answers: options.answers }), managers: [fakePnpm], services: { "git.runner": git.runner } });

    return { ...context, commands: git.commands };
}

/** The files under the project root, relative, sorted. */
function files(): string[] {
    return (fs.readdirSync(root, { recursive: true }) as string[]).filter((file) => fs.statSync(path.join(root, file)).isFile()).sort();
}

describe("init hooks without a package.json", () => {
    /**
     * It should write the script, the three hooks (executable) and the settings layer, and point git
     * at .githooks/ in this clone; the script builds with `sous build` and installs nothing.
     */
    it("should write the hooks, the script and the settings layer, and set core.hooksPath", async () => {
        const { ctx, commands } = hooksContext();
        const result = (await handle({ directory: root }, ctx)).toPlain();

        expect(result).toMatchObject({ installed: true, hooksFolder: ".githooks", hooks: ["post-checkout", "post-merge", "post-rewrite"], hooksPathSet: true, buildCommand: "sous build" });
        expect(files()).toEqual([".githooks/post-checkout", ".githooks/post-merge", ".githooks/post-rewrite", ".sous/conf.d/300-worktree-setup.jsonc", ".sous/sous.config.jsonc", "scripts/init-new-worktree.mjs"]);
        expect(fs.readFileSync(path.join(root, ".githooks/post-merge"), "utf8")).toBe(hookFile("post-merge"));
        expect(fs.statSync(path.join(root, ".githooks/post-checkout")).mode & 0o111).not.toBe(0);
        expect(fs.readFileSync(path.join(root, "scripts/init-new-worktree.mjs"), "utf8")).toContain("const PACKAGE_MANAGER = null;");
        expect(commands).toContainEqual(["config", "core.hooksPath", ".githooks"]);
    });

    /** --no-pull-hooks leaves out post-merge and post-rewrite. */
    it("should leave out the pull hooks under --no-pull-hooks", async () => {
        const result = (await handle({ directory: root, pullHooks: false }, hooksContext().ctx)).toPlain();

        expect(result.installed && result.hooks).toEqual(["post-checkout"]);
        expect(fs.readdirSync(path.join(root, ".githooks"))).toEqual(["post-checkout"]);
    });

    /**
     * A core.hooksPath the project set to a folder of its own keeps it, and the hooks go there;
     * Husky's `.husky/_` means `.husky/`. A folder outside the project is replaced by .githooks/.
     */
    it("should write into the project's own hooks folder, and replace one outside the project", async () => {
        const husky = hooksContext({ hooksPath: ".husky/_" });
        const result = (await handle({ directory: root }, husky.ctx)).toPlain();

        expect(result).toMatchObject({ hooksFolder: ".husky", hooksPathSet: false });
        expect(fs.existsSync(path.join(root, ".husky/post-checkout"))).toBe(true);
        expect(husky.commands.filter((command) => command[0] === "config" && command.length === 3)).toEqual([]);

        const outside = hooksContext({ hooksPath: path.join(tmp, "shared-hooks") });

        expect((await handle({ directory: root, dryRun: true }, outside.ctx)).toPlain()).toMatchObject({ hooksFolder: ".githooks", hooksPathSet: true });
    });
});

describe("init hooks with a package.json", () => {
    beforeEach(() => {
        fs.writeFileSync(path.join(root, "package.json"), '{\n  "name": "app",\n  "scripts": { "prepare": "tsc -b", "sous:build": "./bin/sous build" }\n}\n');
    });

    /**
     * The prepare script should keep what it had and gain the after-install call, and the script
     * should install with pnpm and build through the package script that runs `sous build`.
     */
    it("should add the after-install call and generate the script for pnpm", async () => {
        const result = (await handle({ directory: root }, hooksContext().ctx)).toPlain();
        const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
        const script = fs.readFileSync(path.join(root, "scripts/init-new-worktree.mjs"), "utf8");

        expect(result).toMatchObject({ manager: "pnpm", buildCommand: "pnpm run sous:build", script: { name: "prepare", text: "tsc -b && node scripts/init-new-worktree.mjs after-install" } });
        expect(pkg.scripts.prepare).toBe("tsc -b && node scripts/init-new-worktree.mjs after-install");
        expect(pkg.devDependencies).toBeUndefined();
        expect(script).toContain('const PACKAGE_MANAGER = "pnpm";');
        expect(script).toContain('const BUILD_COMMAND = ["pnpm", "run", "sous:build"];');
        expect(script).toContain('const DEPENDENCY_FILES = ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"];');
    });

    /** A dry run plans everything and writes nothing. */
    it("should write nothing on a dry run", async () => {
        const before = fs.readFileSync(path.join(root, "package.json"), "utf8");
        const { ctx, commands } = hooksContext();
        const result = (await handle({ directory: root, dryRun: true }, ctx)).toPlain();

        expect(result).toMatchObject({ installed: true, dryRun: true, hooksPathSet: true });
        expect(files()).toEqual([".sous/sous.config.jsonc", "package.json"]);
        expect(fs.readFileSync(path.join(root, "package.json"), "utf8")).toBe(before);
        expect(commands.filter((command) => command[0] === "config" && command.length === 3)).toEqual([]);
    });

    /** A second run changes nothing it already wrote. */
    it("should change nothing on a second run", async () => {
        await handle({ directory: root }, hooksContext().ctx);

        const pkg = fs.readFileSync(path.join(root, "package.json"), "utf8");
        const result = (await handle({ directory: root }, hooksContext().ctx)).toPlain();

        expect(result.installed && result.files.map((file) => file.change)).toEqual(["unchanged", "unchanged", "unchanged", "unchanged", "unchanged"]);
        expect(fs.readFileSync(path.join(root, "package.json"), "utf8")).toBe(pkg);
    });
});

describe("init hooks and files that already exist", () => {
    beforeEach(() => {
        fs.mkdirSync(path.join(root, ".githooks"), { recursive: true });
        fs.writeFileSync(path.join(root, ".githooks/post-checkout"), "#!/bin/sh\necho mine\n");
        fs.mkdirSync(path.join(root, ".sous/conf.d"), { recursive: true });
        fs.writeFileSync(path.join(root, ".sous/conf.d/300-worktree-setup.jsonc"), "{}\n");
    });

    /** Without --overwrite, a file that exists is kept and reported. */
    it("should keep existing files without --overwrite", async () => {
        const { ctx, recorded } = hooksContext();
        const result = (await handle({ directory: root }, ctx)).toPlain();

        expect(result.installed && result.files.filter((file) => file.change === "kept").map((file) => path.relative(root, file.file))).toEqual([".githooks/post-checkout", ".sous/conf.d/300-worktree-setup.jsonc"]);
        expect(fs.readFileSync(path.join(root, ".githooks/post-checkout"), "utf8")).toBe("#!/bin/sh\necho mine\n");
        expect(JSON.stringify(recorded.reporter.messages)).toContain("kept, because it already exists; it should run");
    });

    /** --overwrite asks before each file and replaces only those answered yes; --yes replaces all. */
    it("should ask before each overwrite, and replace all under --yes", async () => {
        const { ctx, recorded } = hooksContext({ answers: [true, false] });

        await handle({ directory: root, overwrite: true }, ctx);

        expect(recorded.asked).toEqual([
            "Replace .githooks/post-checkout? It already exists, and differs from the file sous would write.",
            "Replace .sous/conf.d/300-worktree-setup.jsonc? It already exists, and differs from the file sous would write.",
        ]);
        expect(fs.readFileSync(path.join(root, ".githooks/post-checkout"), "utf8")).toBe(hookFile("post-checkout"));
        expect(fs.readFileSync(path.join(root, ".sous/conf.d/300-worktree-setup.jsonc"), "utf8")).toBe("{}\n");

        await handle({ directory: root, overwrite: true, yes: true }, hooksContext().ctx);

        expect(fs.readFileSync(path.join(root, ".sous/conf.d/300-worktree-setup.jsonc"), "utf8")).toBe(settingsLayer());
    });

    /** --overwrite with no terminal and no --yes fails naming --yes, and writes nothing. */
    it("should fail naming --yes when it cannot ask", async () => {
        const error = await handle({ directory: root, overwrite: true }, hooksContext().ctx).catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(NonInteractiveError);
        expect((error as NonInteractiveError).answeredBy).toMatch(/^--yes/);
        expect(fs.existsSync(path.join(root, "scripts"))).toBe(false);
    });
});

describe("init hooks where it stops", () => {
    /** A .sous/ below the top of the repository is refused, saying why. */
    it("should stop when .sous/ is not at the top of the repository", async () => {
        const error = await handle({ directory: root }, hooksContext({ top: tmp }).ctx).catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(ConfigError);
        expect((error as ConfigError).message).toContain("but this project's .sous/ is in app/");
        expect(fs.existsSync(path.join(root, ".githooks"))).toBe(false);
    });

    /** Outside a git repository, and in a directory not set up for sous, it stops and says why. */
    it("should stop outside a git repository, or a project not set up", async () => {
        await expect(handle({ directory: root }, hooksContext({ top: null }).ctx)).rejects.toThrow(/not inside a git repository/);

        fs.rmSync(path.join(root, ".sous"), { recursive: true });
        await expect(handle({ directory: root }, hooksContext().ctx)).rejects.toThrow(/not set up for sous/);
    });
});
