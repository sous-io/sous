import { describe, it, expect } from "vitest";
import type { IgnoredInFile } from "@sous-io/sous-plugin-formats/types";
import { createVersionUsability, leftOutMessage, leftOutVersionsOf, pinnedUnusableMessage, sousVersionFacts, whyUnusable, type IndexSource } from "./usability.js";

const ON_1_8_3 = { sousVersion: "1.8.3", skipSousVersionChecks: false };

const PANTRY: IndexSource = {
    name: "the-pantry",
    url: "https://github.com/acme/pantry",
    identity: "github.com/acme/pantry",
    cacheFile: "/home/me/.sous/_indexes/github.com/acme/pantry.json",
};

/** An index entry of kind `entry` left out at a path, read from a file. */
function leftOut(file: string, path: string): IgnoredInFile {
    return { file, format: "repo index", path, kind: "entry", reason: "it does not match the format" };
}

describe("whyUnusable()", () => {
    /**
     * whyUnusable should name the reason a version cannot be used: a newer manifest format first,
     * then a `requires.sous` the running Sous is outside, then an entry that could not be read.
     *
     * whyUnusable({ manifestFormatVersion: 2, requires: { sous: ">=1.9.0" } }, ON_1_8_3); // -> manifest-format 2
     */
    it("should name each reason, and none for a usable version", () => {
        expect(whyUnusable({ manifestFormatVersion: 2, requires: { sous: ">=1.9.0" } }, ON_1_8_3)).toEqual({ kind: "manifest-format", found: 2 });
        expect(whyUnusable({ requires: { sous: ">=1.9.0" } }, ON_1_8_3)).toEqual({ kind: "requires-sous", range: ">=1.9.0" });
        expect(whyUnusable(undefined, ON_1_8_3)).toEqual({ kind: "unreadable-entry" });
        expect(whyUnusable({ requires: { sous: ">=1.8.0" } }, ON_1_8_3)).toBeUndefined();
        expect(whyUnusable({}, ON_1_8_3)).toBeUndefined();
    });

    /**
     * whyUnusable should let a `requires.sous` mismatch pass while Sous version checks are skipped.
     *
     * whyUnusable({ requires: { sous: ">=1.9.0" } }, { ..., skipSousVersionChecks: true }); // -> undefined
     */
    it("should ignore requires.sous while the checks are skipped", () => {
        expect(whyUnusable({ requires: { sous: ">=1.9.0" } }, { ...ON_1_8_3, skipSousVersionChecks: true })).toBeUndefined();
        expect(whyUnusable({ manifestFormatVersion: 2 }, { ...ON_1_8_3, skipSousVersionChecks: true })).toEqual({ kind: "manifest-format", found: 2 });
    });
});

describe("leftOutVersionsOf()", () => {
    /**
     * leftOutVersionsOf should read every version entry left out of a repository's index, whether the
     * index came from its cached copy, a read of it upstream, or its repository manifest, once each.
     *
     * leftOutVersionsOf([{ file: "<url> (sous.index.json)", path: "recipes.tooling/lint.versions.1.5.0", ... }], PANTRY);
     * // -> [{ repo: "the-pantry", key: "tooling/lint", version: "1.5.0" }]
     */
    it("should read the versions left out of one repository's index", () => {
        const items = [
            leftOut("https://github.com/acme/pantry (sous.index.json)", "recipes.tooling/lint.versions.1.5.0"),
            leftOut(PANTRY.cacheFile!, "recipes.tooling/lint.versions.1.5.0"),
            leftOut("https://github.com/acme/pantry/.sous/sous.repo.yaml", "published.retired.tooling/old.versions.0.9.0"),
            leftOut("https://github.com/acme/pantry-extra (sous.index.json)", "recipes.tooling/fmt.versions.2.0.0"),
            leftOut("https://github.com/acme/pantry/sub/sous.repo.yaml", "recipes.tooling/fmt.versions.2.0.0"),
            leftOut(PANTRY.cacheFile!, "recipes.tooling/fmt"),
            { ...leftOut(PANTRY.cacheFile!, "recipes.tooling/lint.versions.1.6.0"), kind: "key" as const },
        ];

        expect(leftOutVersionsOf(items, PANTRY)).toEqual([
            { repo: "the-pantry", key: "tooling/lint", version: "1.5.0" },
            { repo: "the-pantry", key: "tooling/old", version: "0.9.0" },
        ]);
    });

    /**
     * createVersionUsability should read what was left out each time it is asked, so an index read
     * after it was made counts too.
     */
    it("should answer from what was left out so far", () => {
        const items: IgnoredInFile[] = [];
        const usability = createVersionUsability({ ...ON_1_8_3, sources: { "the-pantry": PANTRY }, ignored: () => items });

        expect(usability.leftOut("the-pantry", "tooling/lint")).toEqual([]);
        items.push(leftOut(PANTRY.cacheFile!, "recipes.tooling/lint.versions.1.5.0"));
        expect(usability.leftOut("the-pantry", "tooling/lint")).toEqual(["1.5.0"]);
        expect(usability.allLeftOut(["the-pantry", "elsewhere"]).map(leftOutMessage)).toEqual(["the-pantry publishes tooling/lint 1.5.0 in a form this version of Sous cannot read."]);
    });
});

describe("pinnedUnusableMessage()", () => {
    /**
     * pinnedUnusableMessage should say, for `sous update`, that the project cannot be updated, and
     * give no choice to skip the checks for a version that cannot be read.
     */
    it("should word the update variant for an unreadable index entry", () => {
        const { message, details } = pinnedUnusableMessage({ key: "tooling/lint", version: "1.5.0", reason: { kind: "unreadable-entry" }, sousVersion: "1.8.3" }, "update");

        expect([message, ...details].join("\n")).toBe(
            [
                "tooling/lint is pinned at 1.5.0 for this project, via the project lockfile. That version is published in a form your current version of Sous (1.8.3) cannot read.",
                "Before Sous can update this project, you must do one of the following:",
                "",
                "  1. Update Sous to a newer version using the `sous upgrade` command (recommended)",
                "  2. Remove the recipe from the project or via an override config.",
            ].join("\n"),
        );
    });
});

describe("sousVersionFacts()", () => {
    const engine = { app: { version: "1.8.3" } };

    /**
     * sousVersionFacts should read the running Sous's version from the engine, and whether Sous
     * version checks are skipped from the flag (a chain's globals or the config build's plan) or
     * the environment variable.
     *
     * sousVersionFacts({ app: { version: "1.8.3" } }, { env: {}, globals: { "skip-sous-version-checks": true } });
     * // -> { sousVersion: "1.8.3", skipSousVersionChecks: true }
     */
    it("should read the skip switch from the flag or the environment", () => {
        expect(sousVersionFacts(engine, { env: {} })).toEqual({ sousVersion: "1.8.3", skipSousVersionChecks: false });
        expect(sousVersionFacts(engine, { env: {}, globals: { "skip-sous-version-checks": true } }).skipSousVersionChecks).toBe(true);
        expect(sousVersionFacts(engine, { env: {}, plan: { intent: undefined, globals: { "skip-sous-version-checks": true } } }).skipSousVersionChecks).toBe(true);
        expect(sousVersionFacts(engine, { env: { SOUS_SKIP_SOUS_VERSION_CHECKS: "1" } }).skipSousVersionChecks).toBe(true);
    });

    /** sousVersionFacts should name 0.0.0 for an engine that names no version. */
    it("should name 0.0.0 when the engine names no version", () => {
        expect(sousVersionFacts(undefined, { env: {} }).sousVersion).toBe("0.0.0");
    });
});
