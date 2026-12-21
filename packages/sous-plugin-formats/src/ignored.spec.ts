import { describe, expect, it } from "vitest";
import { createIgnoredRecord, describeIgnored, describeIgnoredInFile, describeIgnoredPlace, inFile, recording } from "./ignored.js";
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
     * place, the running version and the two things it can be.
     *
     * describeIgnored({ path: "contents[0].exlude", kind: "key", ... }, "1.8.3");
     * // -> 'The recipe manifest at ... has the key "exlude" in contents[0], which this version of Sous (1.8.3) ...'
     */
    it("should describe a key and an entry in plain sentences", () => {
        expect(describeIgnored(inFile({ ...KEY, path: "contents[0].exlude" }, ".sous/recipes/local/lint/sous.recipe.yaml", "recipe manifest"), "1.8.3")).toBe(
            'The recipe manifest at .sous/recipes/local/lint/sous.recipe.yaml has the key "exlude" in contents[0], which this version of Sous (1.8.3) does not know, so it was ignored. ' +
                "It is a typo, or a key a newer Sous reads.",
        );
        expect(describeIgnored(inFile(KEY, FILE, "lockfile"), "1.8.3")).toBe(
            `The lockfile at ${FILE} has the key "later", which this version of Sous (1.8.3) does not know, so it was ignored. It is a typo, or a key a newer Sous reads.`,
        );
        expect(describeIgnored(inFile({ path: "recipes.a/b", kind: "entry", reason: "kind: Invalid option." }, FILE, "lockfile"), "1.8.3")).toBe(
            `The lockfile at ${FILE} has the entry recipes.a/b, which this version of Sous (1.8.3) cannot read, so it was left out: kind: Invalid option. ` +
                "It is a mistake, or an entry a newer Sous reads.",
        );
    });
});

describe("describeIgnoredInFile()", () => {
    /**
     * The sentence for a list that already names the file or recipe starts at the place.
     *
     * describeIgnoredInFile({ path: "contents[0].exlude", kind: "key", ... }, "1.8.3");
     * // -> 'the key "exlude" in contents[0] is not known to this version of Sous (1.8.3). ...'
     */
    it("should start at the place and name the running version", () => {
        expect(describeIgnoredInFile({ ...KEY, path: "contents[0].exlude" }, "1.8.3")).toBe(
            'the key "exlude" in contents[0] is not known to this version of Sous (1.8.3). It is a typo, or a key a newer Sous reads.',
        );
        expect(describeIgnoredInFile({ path: "contents[2]", kind: "entry", reason: "kind: Invalid option." }, "1.8.3")).toBe(
            "the entry contents[2] cannot be read by this version of Sous (1.8.3): kind: Invalid option. It is a mistake, or an entry a newer Sous reads.",
        );
    });
});

describe("describeIgnoredPlace()", () => {
    /**
     * A key's place splits its path at the last dot outside a list index; a key at the top has no
     * "in" part.
     *
     * describeIgnoredPlace({ path: "recipes.acme/widget.later", kind: "key" }); // -> 'the key "later" in recipes.acme/widget'
     */
    it("should name the key and the place holding it", () => {
        expect(describeIgnoredPlace(KEY)).toBe('the key "later"');
        expect(describeIgnoredPlace({ ...KEY, path: "recipes.acme/widget.later" })).toBe('the key "later" in recipes.acme/widget');
        expect(describeIgnoredPlace({ ...KEY, path: "contents[0].exlude" })).toBe('the key "exlude" in contents[0]');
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
