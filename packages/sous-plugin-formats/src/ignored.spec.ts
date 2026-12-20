import { describe, expect, it } from "vitest";
import { createIgnoredRecord, describeIgnored, inFile, recording } from "./ignored.js";
import { lockfileFormat } from "./parsers.js";
import type { IgnoredItem } from "./types.js";

const FILE = "/project/.sous/sous.lock.json";
const KEY: IgnoredItem = { path: "later", kind: "key", reason: "this version of Sous does not know the key 'later'" };

describe("createIgnoredRecord()", () => {
    /**
     * The record keeps each item once, in the order first recorded; `takeNew` returns only what
     * was recorded since its last call.
     *
     * record.record([a, a, b]); record.takeNew();  // -> [a, b]; a second takeNew -> []
     */
    it("should keep each item once and hand out new items once", () => {
        const record = createIgnoredRecord();
        const first = inFile(KEY, FILE, "lockfile");
        const second = inFile({ ...KEY, path: "other" }, FILE, "lockfile");

        record.record([first, first]);
        record.record([second, first]);

        expect(record.all()).toEqual([first, second]);
        expect(record.takeNew()).toEqual([first, second]);
        expect(record.takeNew()).toEqual([]);

        record.record([inFile(KEY, "/elsewhere.json", "lockfile")]);
        expect(record.takeNew()).toEqual([inFile(KEY, "/elsewhere.json", "lockfile")]);
    });
});

describe("describeIgnored()", () => {
    /**
     * A key and an entry are each described in one sentence naming the format, the file, the
     * place and what to do.
     */
    it("should describe a key and an entry in plain sentences", () => {
        expect(describeIgnored(inFile(KEY, FILE, "lockfile"))).toBe(
            `The lockfile at ${FILE} has the key 'later', which this version of Sous does not know, so Sous ignored it. ` +
                "Check its spelling, or upgrade Sous if the key is newer than this version.",
        );
        expect(describeIgnored(inFile({ path: "recipes.a/b", kind: "entry", reason: "kind: Invalid option." }, FILE, "lockfile"))).toBe(
            `The lockfile at ${FILE} has an entry at 'recipes.a/b' that this version of Sous cannot read, so Sous left it out: ` +
                "kind: Invalid option. Upgrade Sous if the entry is newer than this version.",
        );
    });
});

describe("recording()", () => {
    /**
     * A recording parser records what `parse` and `check` leave out, with the file and the
     * format, and still hands each item to the caller.
     */
    it("should record what parse and check leave out", () => {
        const record = createIgnoredRecord();
        const parser = recording(lockfileFormat, () => record);
        const seen: IgnoredItem[] = [];
        const value = { formatVersion: 1, repos: {}, recipes: {}, later: 1 };

        parser.parse(value, FILE, (item) => seen.push(item));
        parser.check({ ...value, more: 2 }, "/other.json");

        expect(seen).toEqual([KEY]);
        expect(record.all().map((item) => `${item.file} ${item.format} ${item.path}`)).toEqual([
            `${FILE} lockfile later`,
            "/other.json lockfile later",
            "/other.json lockfile more",
        ]);
        expect(parser.stringify).toBe(lockfileFormat.stringify);
    });
});
