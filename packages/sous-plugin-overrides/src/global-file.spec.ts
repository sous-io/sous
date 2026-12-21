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
     * A file with comments is read; `applyTo` written as one target becomes a list.
     *
     * { "configOverrides": [{ "load": "a", "applyTo": { "type": "path", "target": "**" } }] }
     * // -> config: [{ kind: "config", index: 0, load: "a", applyTo: [{ type: "path", target: "**" }] }]
     */
    it("should read both lists, with applyTo as a list", () => {
        const file = write(`// mine\n{ "configOverrides": [{ "load": "a", "applyTo": { "type": "path", "target": "**" } }], "envOverrides": [{ "load": "b", "applyTo": [{ "type": "name", "target": "X" }], "managedBy": "sous" }] }`);

        expect(readGlobalOverrides(file)).toEqual({
            file,
            exists: true,
            config: [{ kind: "config", index: 0, load: "a", applyTo: [{ type: "path", target: "**" }] }],
            env: [{ kind: "env", index: 0, load: "b", applyTo: [{ type: "name", target: "X" }], managedBy: "sous" }],
            ignored: [],
        });
    });

    /** A missing file has no entries. */
    it("should give no entries for a missing file", () => {
        expect(readGlobalOverrides(path.join(dir, "none.jsonc"))).toMatchObject({ exists: false, config: [], env: [], ignored: [] });
    });

    /**
     * A key this Sous does not know, at the top of the file or inside an entry, is dropped and
     * listed; the entry still applies.
     *
     * { "later": 1, "configOverrides": [{ "load": "a", "applyTo": {...}, "priority": 2 }] }
     * // -> config: [{ index: 0, load: "a", ... }]; ignored: the keys "later" and "configOverrides[0].priority"
     */
    it("should drop and list an unknown key, keeping its entry", () => {
        const file = write(`{ "later": 1, "configOverrides": [{ "load": "a", "applyTo": { "type": "path", "target": "**", "depth": 3 }, "priority": 2 }] }`);
        const read = readGlobalOverrides(file);

        expect(read.config).toEqual([{ kind: "config", index: 0, load: "a", applyTo: [{ type: "path", target: "**" }] }]);
        expect(read.ignored.map((item) => [item.kind, item.path])).toEqual(
            expect.arrayContaining([
                ["key", "later"],
                ["key", "configOverrides[0].priority"],
                ["key", "configOverrides[0].applyTo.depth"],
            ]),
        );
        expect(read.ignored).toHaveLength(3);
        expect(read.ignored[0]).toMatchObject({ file, format: "machine-wide config file" });
    });

    /**
     * An entry this Sous cannot read (an unknown target `type`, a missing `load`, a `includeWorktrees`
     * that is not true or false) is left out alone and listed; each entry after it keeps the index of
     * its place in the file, so removing one by index never removes another.
     *
     * configOverrides: [ok, { type: "branch" }, ok]  // -> indexes 0 and 2; ignored configOverrides[1]
     */
    it("should leave out an entry it cannot read, keeping the others' places", () => {
        const file = write(
            `{ "configOverrides": [` +
                `{ "load": "a", "applyTo": { "type": "path", "target": "**" } }, ` +
                `{ "load": "b", "applyTo": [{ "type": "path", "target": "**" }, { "type": "branch", "target": "main" }] }, ` +
                `{ "load": "c", "applyTo": { "type": "name", "target": "X" } }` +
                `], "envOverrides": [{ "applyTo": { "type": "path", "target": "**" } }, { "load": "e", "applyTo": { "type": "path", "target": "**", "includeWorktrees": "no" } }, { "load": "f", "applyTo": { "type": "path", "target": "**" } }] }`,
        );
        const read = readGlobalOverrides(file);

        expect(read.config.map((entry) => [entry.index, entry.load])).toEqual([
            [0, "a"],
            [2, "c"],
        ]);
        expect(read.env.map((entry) => [entry.index, entry.load])).toEqual([[2, "f"]]);
        expect(read.ignored.map((item) => [item.kind, item.path])).toEqual([
            ["entry", "configOverrides[1]"],
            ["entry", "envOverrides[0]"],
            ["entry", "envOverrides[1]"],
        ]);
        expect(read.ignored[0]?.reason).toContain('must be one of "path" and "name"');
    });

    /** A list that is not a list makes the file unreadable: no entry in it can be told apart. */
    it("should refuse a list that is not a list", () => {
        const file = write(`{ "configOverrides": { "load": "a" } }`);

        expect(() => readGlobalOverrides(file)).toThrow(`Invalid machine-wide config file at ${file}:`);
    });
});
