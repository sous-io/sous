import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bunManager, bunPlugin } from "../src/index.js";

let dir: string;

beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sous-bun-")));
});

afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    delete process.env.BUN_INSTALL_GLOBAL_DIR;
});

/** Writes a file under the temporary directory. */
function write(file: string, content: string): void {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
}

describe("bun detect", () => {
    /** Each of the three signals alone is enough. */
    it("should detect from bun.lock, bun.lockb or the packageManager field", async () => {
        write("bun.lock", "{}");
        expect(await bunManager.detect(dir, {} as never)).toEqual({ id: "bun", detected: true });
        fs.rmSync(path.join(dir, "bun.lock"));
        write("bun.lockb", "");
        expect(await bunManager.detect(dir, {} as never)).toEqual({ id: "bun", detected: true });
        fs.rmSync(path.join(dir, "bun.lockb"));
        write("package.json", JSON.stringify({ packageManager: "bun@1.2.3" }));
        expect(await bunManager.detect(dir, {} as never)).toEqual({ id: "bun", detected: true, version: "1.2.3" });
    });

    /** Without a signal, or with another manager named, Bun passes. */
    it("should pass otherwise", async () => {
        expect(await bunManager.detect(dir, {} as never)).toBeUndefined();
        write("package.json", JSON.stringify({ packageManager: "pnpm@9.0.0" }));
        write("package-lock.json", "{}");
        expect(await bunManager.detect(dir, {} as never)).toBeUndefined();
    });
});

describe("bun installed", () => {
    /** Project packages are read from node_modules, with where they were declared. */
    it("should list project packages from node_modules", async () => {
        write("package.json", JSON.stringify({ devDependencies: { plug: "1.0.0" } }));
        write("node_modules/plug/package.json", JSON.stringify({ version: "1.0.0", keywords: ["sous-plugin"] }));

        const found = await bunManager.installed("project", dir, {} as never);

        expect(found.map((p) => [p.name, p.isSousPlugin, p.declared?.section])).toEqual([["plug", true, "devDependencies"]]);
        expect(await bunManager.installed("project", undefined, {} as never)).toEqual([]);
    });

    /** The global packages are in the directory BUN_INSTALL_GLOBAL_DIR names. */
    it("should read the global packages from the global directory", async () => {
        process.env.BUN_INSTALL_GLOBAL_DIR = path.join(dir, "global");
        write("global/node_modules/@sous-io/sous/package.json", JSON.stringify({ version: "0.2.0" }));

        expect(await bunManager.globalRoot?.({} as never)).toBe(path.join(dir, "global", "node_modules"));
        expect((await bunManager.installed("global", undefined, {} as never)).map((p) => p.name)).toEqual(["@sous-io/sous"]);
    });
});

describe("bun commands", () => {
    const spec = "@sous-io/sous@0.2.34";

    /** Adds are pinned, and dev only for devDependencies. */
    it("should plan adds", () => {
        expect(bunManager.addCommand([spec], { section: "devDependencies", workspaceRoot: false, cwd: dir })).toEqual({
            command: "bun",
            args: ["add", "-d", "-E", spec],
            cwd: dir,
        });
        expect(bunManager.addCommand([spec], { section: "dependencies", workspaceRoot: false, cwd: dir }).args).toEqual(["add", "-E", spec]);
        expect(bunManager.globalInstallCommand?.([spec])).toEqual({ command: "bun", args: ["add", "-g", spec] });
    });

    /** A project's install is a plain `bun install`, followed by `prepare`. */
    it("should plan the project's install and name the script run after it", () => {
        expect(bunManager.installCommand?.({ cwd: dir, updateLockfile: true })).toEqual({ command: "bun", args: ["install"], cwd: dir });
        expect(bunManager.afterInstallScript).toBe("prepare");
    });
});

describe("bun plugin", () => {
    /** The plugin is named for its package. */
    it("should be named for its package", () => {
        expect(bunPlugin.name).toBe("@sous-io/sous-plugin-bun");
    });
});
