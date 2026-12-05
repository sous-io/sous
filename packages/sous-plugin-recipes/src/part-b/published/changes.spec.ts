import { describe, it, expect } from "vitest";
import type { IndexContentItem, IndexFile, IndexVersion, VariableDefinition } from "@sous-io/sous-plugin-formats/types";
import { compareVariables, isTightened, versionChanges } from "./changes.js";

/** A variable definition as a parsed manifest holds it (`required` defaults to true). */
function definition(name: string, extra: Record<string, unknown> = {}): VariableDefinition {
    return { name, type: "string", prompt: `What is ${name}?`, description: `The ${name} setting.`, example: "value", required: true, ...extra } as VariableDefinition;
}

/** A content item with a hash made from a seed. */
function item(kind: string, name: string, seed = "a"): IndexContentItem {
    return { kind, name, hash: `sha256-${seed.repeat(64).slice(0, 64)}` as IndexContentItem["hash"] };
}

/** One version's index entry. */
function version(at: string, extra: Partial<IndexVersion> = {}): IndexVersion {
    return {
        hash: `sha256-${"0".repeat(64)}` as IndexVersion["hash"],
        tag: `workflow/task-files@${at}`,
        prerelease: false,
        dependencies: {},
        depends: [],
        subscribes: [],
        recommends: [],
        variables: [],
        ...extra,
    };
}

/** An index publishing `workflow/task-files` at the given versions. */
function index(versions: Record<string, IndexVersion>): IndexFile {
    return {
        formatVersion: 1,
        name: "pantry",
        generatedAt: "2026-12-05T00:00:00.000Z",
        generator: "1.6.0",
        namespaces: { workflow: {} },
        recipes: { "workflow/task-files": { path: "recipes/workflow/task-files", versions } },
    } as IndexFile;
}

const key = "workflow/task-files";

describe("compareVariables()", () => {
    /**
     * A removed variable is always flagged as breaking; a changed one is flagged only when it
     * accepts less than before. Added and changed ones come in the order `after` lists them.
     *
     * compareVariables([gone, reworded, narrowed], [reworded', narrowed']);
     * // -> [reworded changed, narrowed changed (breaking), gone removed (breaking)]
     */
    it("should flag removals and tightening, and nothing else", () => {
        const changes = compareVariables(
            [definition("gone"), definition("reworded"), definition("narrowed", { validate: { maxLength: 20 } })],
            [definition("reworded", { prompt: "Say it differently?" }), definition("narrowed", { validate: { maxLength: 10 } }), definition("fresh")],
        );

        expect(changes).toEqual([
            { name: "reworded", change: "changed", fields: ["prompt"], breaking: false },
            { name: "narrowed", change: "changed", fields: ["validate"], breaking: true },
            { name: "fresh", change: "added", breaking: false },
            { name: "gone", change: "removed", breaking: true },
        ]);
    });
});

describe("isTightened()", () => {
    /**
     * Each way a rule can reject something it used to accept counts as tightening; loosening does
     * not.
     *
     * isTightened(before({ min: 1 }), after({ min: 5 }));  // -> true
     */
    it("should recognize every way a definition can accept less", () => {
        const pairs: Array<[Record<string, unknown>, Record<string, unknown>, boolean]> = [
            [{}, { validate: { pattern: "^a" } }, true],
            [{ validate: { minLength: 1 } }, { validate: { minLength: 3 } }, true],
            [{ validate: { maxLength: 9 } }, { validate: { maxLength: 3 } }, true],
            [{ validate: { min: 1 } }, { validate: { min: 5 } }, true],
            [{ validate: { max: 9 } }, { validate: { max: 5 } }, true],
            [{ required: false }, { required: true }, true],
            [{ type: "string" }, { type: "url" }, true],
            [{ type: "enum", validate: { enum: ["a", "b"] } }, { type: "enum", validate: { enum: ["a"] } }, true],
            [{ validate: { maxLength: 3 } }, { validate: { maxLength: 9 } }, false],
            [{ required: true }, { required: false }, false],
            [{}, { prompt: "Reworded?" }, false],
        ];

        for (const [before, after, expected] of pairs) {
            expect(isTightened(definition("v", before), definition("v", after))).toBe(expected);
        }
    });

    /**
     * Taking `allowEmpty: true` away rejects the empty answer it used to accept, so it tightens;
     * giving it does not.
     *
     * isTightened(before({ allowEmpty: true }), after({}));  // -> true
     * isTightened(before({}), after({ allowEmpty: true }));  // -> false
     */
    it("should count taking allowEmpty away as tightening, and giving it as not", () => {
        const pairs: Array<[Record<string, unknown>, Record<string, unknown>, boolean]> = [
            [{ required: false, allowEmpty: true }, { required: false }, true],
            [{ required: false, allowEmpty: true }, { required: false, allowEmpty: false }, true],
            [{ required: false }, { required: false, allowEmpty: true }, false],
            [{ required: false, allowEmpty: true }, { required: false, allowEmpty: true }, false],
        ];

        for (const [before, after, expected] of pairs) {
            expect(isTightened(definition("v", before), definition("v", after))).toBe(expected);
        }
    });
});

describe("versionChanges()", () => {
    /**
     * Two versions that both record their contents get a summary of the items added, updated
     * (same kind and name, another hash) and removed, grouped by kind, then the variables.
     *
     * versionChanges(1.2.0 -> 1.3.0).summary;
     * // -> Added: the skill resume-task / Updated: the skills start-task and update-task-file /
     * //    Removed: the memory task-file-rules / Variables: asks one new question, taskFileTemplate
     */
    it("should summarize the items and the variables an update changes", () => {
        const changes = versionChanges({
            key,
            repo: "pantry",
            from: "1.2.0",
            to: "1.3.0",
            index: index({
                "1.2.0": version("1.2.0", { contents: [item("memories", "task-file-rules"), item("skills", "start-task"), item("skills", "update-task-file"), item("skills", "same")] }),
                "1.3.0": version("1.3.0", {
                    contents: [item("skills", "resume-task"), item("skills", "same"), item("skills", "start-task", "b"), item("skills", "update-task-file", "c")],
                    variables: [definition("taskFileTemplate")],
                }),
            }),
        });

        expect(changes.summary).toEqual([
            { label: "Added", value: "the skill resume-task" },
            { label: "Updated", value: "the skills start-task and update-task-file" },
            { label: "Removed", value: "the memory task-file-rules" },
            { label: "Variables", value: "asks one new question, taskFileTemplate" },
        ]);
    });

    /**
     * A version released before contents were recorded says the contents summary is not
     * available, and the variable and dependency changes are still shown.
     *
     * versionChanges(1.0.0 (no contents) -> 1.1.0).summary;
     * // -> Contents: the contents summary is not available for version 1.0.0, ... / Dependencies: now depends on core/base
     */
    it("should say the contents summary is not available for a version that records none", () => {
        const changes = versionChanges({
            key,
            repo: "pantry",
            from: "1.0.0",
            to: "1.1.0",
            index: index({
                "1.0.0": version("1.0.0"),
                "1.1.0": version("1.1.0", { contents: [], dependencies: { "core/base": { range: "^1.0.0", kind: "depends", declared: "core/base" } } }),
            }),
        });

        expect(changes.contentsNotRecorded).toEqual(["1.0.0"]);
        expect(changes.summary).toEqual([
            { label: "Contents", value: "the contents summary is not available for version 1.0.0, because it was released before sous recorded what each version installs" },
            { label: "Dependencies", value: "now depends on core/base" },
        ]);
    });

    /**
     * Dependencies added, removed, moved between lists or given another range, and
     * recommendations added and removed, each get words of their own.
     *
     * versionChanges(...).summary;
     * // -> Dependencies: now subscribes to a/new; no longer depends on a/old; now subscribes to a/kind instead of only depending on it; takes a/range at ^2.0.0 instead of ^1.0.0
     * //    Recommends: now recommends q/lint; no longer recommends q/old
     */
    it("should word every dependency and recommendation change", () => {
        const recommendation = (recommended: string) => ({ key: recommended, declared: recommended });
        const changes = versionChanges({
            key,
            repo: "pantry",
            from: "1.0.0",
            to: "2.0.0",
            index: index({
                "1.0.0": version("1.0.0", {
                    contents: [],
                    dependencies: { "a/old": { range: "^1.0.0", kind: "depends" }, "a/kind": { range: "^1.0.0", kind: "depends" }, "a/range": { range: "^1.0.0", kind: "depends" } },
                    recommends: [recommendation("q/old")],
                }),
                "2.0.0": version("2.0.0", {
                    contents: [],
                    dependencies: { "a/new": { range: "^1.0.0", kind: "subscribes" }, "a/kind": { range: "^1.0.0", kind: "subscribes" }, "a/range": { range: "^2.0.0", kind: "depends" } },
                    recommends: [recommendation("q/lint")],
                }),
            }),
        });

        expect(changes.summary).toEqual([
            {
                label: "Dependencies",
                value: "now subscribes to a/new; no longer depends on a/old; now subscribes to a/kind instead of only depending on it; takes a/range at ^2.0.0 instead of ^1.0.0",
            },
            { label: "Recommends", value: "now recommends q/lint; no longer recommends q/old" },
        ]);
    });

    /**
     * An update that changes nothing the index records says so; one whose versions the index does
     * not list says the changes are not known, and why.
     */
    it("should say when nothing changed, and when the versions are unknown", () => {
        const same = index({ "1.0.0": version("1.0.0", { contents: [item("skills", "a")] }), "1.0.1": version("1.0.1", { contents: [item("skills", "a")] }) });

        expect(versionChanges({ key, repo: "pantry", from: "1.0.0", to: "1.0.1", index: same }).summary).toEqual([
            { label: "Changes", value: "none to its contents, variables or dependencies" },
        ]);
        expect(versionChanges({ key, repo: "pantry", from: "1.0.0", to: "9.0.0", index: same }).summary).toEqual([
            { label: "Changes", value: "not known, because the copy of the index of 'pantry' sous has does not list version 9.0.0" },
        ]);
        expect(versionChanges({ key, repo: "pantry", from: "1.0.0", to: "1.0.1", index: undefined }).summary).toEqual([
            { label: "Changes", value: "not known, because sous has no copy of the index of 'pantry'" },
        ]);
    });

    /**
     * A recipe its repository retired leads its summary with that, naming what it offers instead,
     * from the facts the retired check gives (ADR 0042).
     */
    it("should lead with a retirement and its replacements", () => {
        const changes = versionChanges({
            key,
            repo: "pantry",
            from: "1.0.0",
            to: "1.0.1",
            index: index({ "1.0.0": version("1.0.0", { contents: [] }), "1.0.1": version("1.0.1", { contents: [] }) }),
            retired: { key, repo: "pantry", version: "1.0.0", requestedBy: ["project"], replacements: [{ key: "workflow/tasks", ref: "pantry:workflow/tasks", repo: "pantry", identity: "github.com/acme/pantry" }] },
        });

        expect(changes.summary).toEqual([{ label: "Retired", value: "its repository 'pantry' retired it, so it gets no more updates; offered in its place: pantry:workflow/tasks" }]);
    });
});
