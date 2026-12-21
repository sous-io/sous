import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BufferedReporter } from "@sous-io/sous-plugin-api";
import { makeTmpDir, type TmpDir } from "../test/tmp.js";
import { inFile } from "./ignored.js";
import { ignoredFixedBy, reportIgnored } from "./report-ignored.js";
import type { IgnoredItem } from "./types.js";

const KEY: IgnoredItem = { path: "contents[0].exlude", kind: "key", reason: "this version of Sous does not know the key 'exlude'" };

let tmp: TmpDir;
let root: string;
let storeEntry: string;

beforeEach(() => {
    tmp = makeTmpDir("sous-report-ignored-");
    root = path.join(tmp.path, "app");
    storeEntry = path.join(tmp.path, "home", "cache", "example.com", "acme", "tooling", "lint", "1.4.0");
    fs.mkdirSync(storeEntry, { recursive: true });
    fs.writeFileSync(path.join(storeEntry, ".sous.entry.json"), "{}\n");
});

afterEach(() => {
    tmp.cleanup();
});

describe("ignoredFixedBy()", () => {
    /**
     * Who can fix a file is worked out from its format and where it is: Sous's own files, published
     * files (an index, a store entry, a file read from a git commit), and the user's (the project's
     * recipes, a linked folder, the project's own repository manifest, the machine-wide
     * `global.config.jsonc`).
     *
     * ignoredFixedBy({ file: "<root>/.sous/recipes/local/lint/sous.recipe.yaml", format: "recipe manifest" }, root); // -> "project"
     */
    it("should tell the user's files from published ones and from Sous's own", () => {
        const at = (file: string, format: string) => ignoredFixedBy(inFile(KEY, file, format), root);

        expect(at(path.join(root, ".sous/recipes/local/lint/sous.recipe.yaml"), "recipe manifest")).toBe("project");
        expect(at(path.join(tmp.path, "linked/tooling/lint/sous.recipe.yaml"), "recipe manifest")).toBe("project");
        expect(at(path.join(root, "recipes/sous.namespace.yaml"), "namespace manifest")).toBe("project");
        expect(at(path.join(root, "sous.repo.yaml"), "repo manifest")).toBe("project");
        expect(at(path.join(storeEntry, "sous.recipe.yaml"), "recipe manifest")).toBe("publisher");
        expect(at("1a2b3c4d5e6f:recipes/lint/sous.recipe.yaml", "recipe manifest")).toBe("publisher");
        expect(at(path.join(tmp.path, "elsewhere/sous.repo.yaml"), "repo manifest")).toBe("publisher");
        expect(at("https://example.com/acme/recipes (sous.index.json)", "repo index")).toBe("publisher");
        expect(at(path.join(root, ".sous/sous.lock.json"), "lockfile")).toBe("sous");
        expect(at(path.join(tmp.path, "home/sous.links.json"), "links map")).toBe("sous");
        expect(at(path.join(storeEntry, ".sous.entry.json"), "store entry marker")).toBe("sous");
        expect(at(path.join(tmp.path, "home/global.config.jsonc"), "machine-wide config file")).toBe("project");
    });
});

describe("reportIgnored()", () => {
    /**
     * A key left out of one of the project's own recipe manifests is a warning naming the file
     * (relative to the project), the key, the place and the running version.
     *
     * // warning: The recipe manifest at .sous/recipes/local/lint/sous.recipe.yaml has the key "exlude" in contents[0], ...
     */
    it("should warn about a key in a project recipe's manifest", () => {
        const reporter = new BufferedReporter();

        reportIgnored([inFile(KEY, path.join(root, ".sous/recipes/local/lint/sous.recipe.yaml"), "recipe manifest")], reporter, { sousVersion: "1.8.3", root });

        expect(reporter.at("warning")).toEqual([
            'The recipe manifest at .sous/recipes/local/lint/sous.recipe.yaml has the key "exlude" in contents[0], which this version of Sous (1.8.3) does not know, so it was ignored. ' +
                "It is a typo, or a key a newer Sous reads.",
        ]);
        expect(reporter.at("debug")).toEqual([]);
    });

    /**
     * A key left out of a subscribed recipe's manifest, an index or the lockfile is nothing at the
     * default level and one debug line each.
     */
    it("should give a published file's or a Sous file's key one debug line and nothing louder", () => {
        const reporter = new BufferedReporter();
        const items = [
            inFile(KEY, path.join(storeEntry, "sous.recipe.yaml"), "recipe manifest"),
            inFile({ ...KEY, path: "recipes.tooling/lint.later" }, "https://example.com/acme/recipes (sous.index.json)", "repo index"),
            inFile({ ...KEY, path: "later" }, path.join(root, ".sous/sous.lock.json"), "lockfile"),
        ];

        reportIgnored(items, reporter, { sousVersion: "1.8.3", root });

        expect(reporter.messages.filter((entry) => entry.level !== "debug")).toEqual([]);
        expect(reporter.at("debug")).toEqual([
            `The recipe manifest at ${path.join(storeEntry, "sous.recipe.yaml")} has the key "exlude" in contents[0], which this version of Sous (1.8.3) does not know, so it was ignored. It is a typo, or a key a newer Sous reads.`,
            'The repo index at https://example.com/acme/recipes (sous.index.json) has the key "later" in recipes.tooling/lint, which this version of Sous (1.8.3) does not know, so it was ignored. It is a typo, or a key a newer Sous reads.',
            'The lockfile at .sous/sous.lock.json has the key "later", which this version of Sous (1.8.3) does not know, so it was ignored. It is a typo, or a key a newer Sous reads.',
        ]);
    });
});
