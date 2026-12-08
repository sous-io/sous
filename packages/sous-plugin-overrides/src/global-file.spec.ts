import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { globalConfigPath, overridesRoot, readGlobalOverrides } from "./global-file.js";

let dir: string;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "sous-global-"));
});

afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

function write(text: string): string {
    const file = path.join(dir, "global.config.jsonc");

    fs.writeFileSync(file, text);

    return file;
}

describe("globalConfigPath() and overridesRoot()", () => {
    /**
     * Both live in `$SOUS_HOME`, `~/.sous` by default.
     *
     * globalConfigPath({ HOME: "/home/ada" });   // -> "/home/ada/.sous/global.config.jsonc"
     */
    it("should place the file and the overrides folder in the sous home", () => {
        expect(globalConfigPath({ HOME: "/home/ada" })).toBe(path.join("/home/ada", ".sous", "global.config.jsonc"));
        expect(overridesRoot({ HOME: "/home/ada", SOUS_HOME: "~/sous" })).toBe(path.join("/home/ada", "sous", "overrides"));
    });
});

describe("readGlobalOverrides()", () => {
    /**
     * A file with comments is read; `applyTo` written as one target becomes a list, and other keys
     * are left alone.
     *
     * { "configOverrides": [{ "load": "a", "applyTo": { "type": "path", "target": "**" } }] }
     * // -> config: [{ kind: "config", index: 0, load: "a", applyTo: [{ type: "path", target: "**" }] }]
     */
    it("should read both lists, with applyTo as a list", () => {
        const file = write(`// mine\n{ "other": 1, "configOverrides": [{ "load": "a", "applyTo": { "type": "path", "target": "**" } }], "envOverrides": [{ "load": "b", "applyTo": [{ "type": "name", "target": "X" }], "managedBy": "sous" }] }`);

        expect(readGlobalOverrides(file)).toEqual({
            file,
            exists: true,
            config: [{ kind: "config", index: 0, load: "a", applyTo: [{ type: "path", target: "**" }] }],
            env: [{ kind: "env", index: 0, load: "b", applyTo: [{ type: "name", target: "X" }], managedBy: "sous" }],
        });
    });

    /** A missing file has no entries. */
    it("should give no entries for a missing file", () => {
        expect(readGlobalOverrides(path.join(dir, "none.jsonc"))).toMatchObject({ exists: false, config: [], env: [] });
    });

    /** An unknown `type` is an error naming the file, the entry and the types sous knows. */
    it("should refuse an unknown type, naming the allowed ones", () => {
        const file = write(`{ "configOverrides": [{ "load": "a", "applyTo": [{ "type": "path", "target": "**" }, { "type": "branch", "target": "main" }] }] }`);

        expect(() => readGlobalOverrides(file)).toThrow(`In ${file}, configOverrides[0].applyTo[1].type is "branch", which sous does not know. The types are "path" and "name".`);
    });

    /** An entry with no `load`, or a non-boolean `includeWorktrees`, is an error. */
    it("should refuse a malformed entry", () => {
        expect(() => readGlobalOverrides(write(`{ "envOverrides": [{ "applyTo": { "type": "path", "target": "**" } }] }`))).toThrow("envOverrides[0].load must name a file");
        expect(() => readGlobalOverrides(write(`{ "configOverrides": [{ "load": "a", "applyTo": { "type": "path", "target": "**", "includeWorktrees": "no" } }] }`))).toThrow(
            "includeWorktrees must be true or false",
        );
    });
});
