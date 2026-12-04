import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createManifests, createRecipeManifestFormat, namespaceManifestFormat } from "@sous-io/sous-plugin-formats";
import { hostGlobs } from "@sous-io/sous-plugin-host";
import { foldersUpTo, kebabName, RecipeFinder, repositoryNameOfUrl, withoutNpmScope } from "./finder.js";

let root: string;

/** Writes a file, creating its folders. */
function write(file: string, text: string): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, "utf8");
}

/** Writes a recipe manifest in a folder under the root, naming a namespace only when given. */
function recipe(relative: string, name: string, namespace?: string): string {
    const dir = path.join(root, relative);

    write(path.join(dir, "sous.recipe.yaml"), [`formatVersion: 1`, ...(namespace === undefined ? [] : [`namespace: ${namespace}`]), `name: ${name}`, `contents: []`, ""].join("\n"));

    return dir;
}

/** A finder reading the real disk, with an optional git origin. */
function finder(origin?: string): RecipeFinder {
    return new RecipeFinder({ manifests: createManifests(), recipeManifest: createRecipeManifestFormat(), namespaceManifest: namespaceManifestFormat, globs: hostGlobs, remoteUrl: async () => origin });
}

beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sous-finder-")));
});

afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
});

describe("kebabName()", () => {
    /**
     * kebabName should turn any name into a namespace: lowercase kebab-case starting with a letter.
     *
     * kebabName("Acme Widget"); // -> "acme-widget"
     */
    it("should kebab-case spaces, capitals and punctuation", () => {
        expect(kebabName("Acme Widget")).toBe("acme-widget");
        expect(kebabName("reviewHelpers")).toBe("review-helpers");
        expect(kebabName("my_project.v2")).toBe("my-project-v2");
    });

    /**
     * kebabName should give undefined when no letter is left.
     *
     * kebabName("2024"); // -> undefined
     */
    it("should give undefined for a name with no letters", () => {
        expect(kebabName("2024")).toBeUndefined();
    });
});

describe("withoutNpmScope() and repositoryNameOfUrl()", () => {
    /**
     * withoutNpmScope should drop an npm scope; repositoryNameOfUrl should give the last path part
     * of a remote URL without `.git`.
     *
     * withoutNpmScope("@acme/widget"); // -> "widget"
     * repositoryNameOfUrl("git@github.com:acme/widget.git"); // -> "widget"
     */
    it("should give the plain package and repository names", () => {
        expect(withoutNpmScope("@acme/widget")).toBe("widget");
        expect(withoutNpmScope("widget")).toBe("widget");
        expect(repositoryNameOfUrl("git@github.com:acme/widget.git")).toBe("widget");
        expect(repositoryNameOfUrl("https://gitlab.com/acme/tools/gadget/")).toBe("gadget");
    });
});

describe("foldersUpTo()", () => {
    /**
     * foldersUpTo should list the folders from one up to the root, nearest first, and stop there.
     *
     * foldersUpTo("/p/a/b", "/p"); // -> ["/p/a/b", "/p/a", "/p"]
     */
    it("should stop at the root", () => {
        expect(foldersUpTo(path.join(root, "a", "b"), root)).toEqual([path.join(root, "a", "b"), path.join(root, "a"), root]);
        expect(foldersUpTo("/elsewhere", root)).toEqual([root]);
    });
});

describe("RecipeFinder", () => {
    describe("expand()", () => {
        /**
         * expand should take a matched folder that is a recipe as it is, and search a matched folder
         * that is not for recipe folders beneath it, never inside a recipe or a dot folder.
         *
         * .sous/recipes/* over .sous/recipes/{solo, tooling/review-helpers, tooling/review-helpers/inner}
         * // -> solo, tooling/review-helpers
         */
        it("should find recipes at and beneath the matched folders", async () => {
            recipe(".sous/recipes/solo", "solo");
            recipe(".sous/recipes/tooling/review-helpers", "review-helpers");
            recipe(".sous/recipes/tooling/review-helpers/inner", "inner");
            recipe(".sous/recipes/tooling/.hidden/secret", "secret");

            const found = await finder().expand(root, [".sous/recipes/*"]);

            expect(found.map((one) => path.relative(root, one.dir))).toEqual([path.join(".sous", "recipes", "solo"), path.join(".sous", "recipes", "tooling", "review-helpers")]);
            expect(found[0]!.base).toBe(path.join(root, ".sous", "recipes"));
        });

        /**
         * expand should list a folder two paths cover once, under the first path, and accept a
         * plain folder path as well as a pattern.
         *
         * ["tools/recipes", "tools/*"] // -> each recipe once
         */
        it("should list each folder once", async () => {
            recipe("tools/recipes/one", "one");

            const found = await finder().expand(root, ["tools/recipes", "tools/*"]);

            expect(found).toHaveLength(1);
            expect(found[0]!.path).toBe("tools/recipes");
        });

        /**
         * expand should match a pattern whose static part is the root itself, and never enter a
         * folder whose name starts with a dot, or node_modules.
         *
         * ["*"] over tools/x, .hidden/y, node_modules/z // -> tools/x
         */
        it("should match a pattern at the root, without entering dot-folders or node_modules", async () => {
            recipe("tools/x", "x");
            recipe(".hidden/y", "y");
            recipe("node_modules/z", "z");

            const found = await finder().expand(root, ["*"]);

            expect(found.map((one) => [path.relative(root, one.dir), one.base])).toEqual([[path.join("tools", "x"), root]]);
        });

        /**
         * expand should give nothing for a path that matches nothing.
         *
         * [".sous/recipes/*"] in an empty project // -> []
         */
        it("should give nothing when nothing matches", async () => {
            expect(await finder().expand(root, [".sous/recipes/*", "missing"])).toEqual([]);
        });
    });

    describe("find()", () => {
        /**
         * find should keep a namespace the manifest names, whatever folder holds the recipe.
         *
         * .sous/recipes/tooling/x with namespace: docs // -> docs/x, from manifest
         */
        it("should let the manifest's namespace win", async () => {
            recipe(".sous/recipes/tooling/x", "x", "docs");

            const { recipes } = await finder().find({ root, paths: [".sous/recipes/*"], configName: "Ignored" });

            expect(recipes.map((one) => [one.key, one.namespaceFrom])).toEqual([["docs/x", "manifest"]]);
        });

        /**
         * find should take the nearest sous.namespace.yaml with a name before the folder.
         *
         * .sous/recipes/tooling/sous.namespace.yaml (name: review-kit) // -> review-kit/x
         */
        it("should use the nearest namespace file that sets a name", async () => {
            const dir = recipe(".sous/recipes/tooling/x", "x");

            write(path.join(root, ".sous", "recipes", "tooling", "sous.namespace.yaml"), "name: review-kit\ndescription: Reviews\n");

            const found = await finder().find({ root, paths: [".sous/recipes/*"] });

            expect(found.recipes[0]).toMatchObject({ key: "review-kit/x", namespaceFrom: "namespace-file", dir });
            expect(found.namespaceFiles.map((file) => file.manifest.description)).toEqual(["Reviews"]);
        });

        /**
         * find should use the first folder under the path when the recipe is not directly in it.
         *
         * .sous/recipes/a/b/review-helpers // -> a/review-helpers
         */
        it("should use the first folder under the path", async () => {
            recipe(".sous/recipes/a/b/review-helpers", "review-helpers");

            const { recipes } = await finder().find({ root, paths: [".sous/recipes/*"], configName: "Acme" });

            expect(recipes.map((one) => [one.key, one.namespaceFrom])).toEqual([["a/review-helpers", "folder"]]);
        });

        /**
         * find should fall back, for a recipe directly under its path, to the config's name, then
         * the nearest package.json name without its scope, then the git origin, then the root
         * folder's name.
         *
         * .sous/recipes/review-helpers, name "Acme Tools" // -> acme-tools/review-helpers
         */
        it("should fall back in order: config name, package.json, git origin, root folder", async () => {
            recipe(".sous/recipes/review-helpers", "review-helpers");

            const paths = [".sous/recipes/*"];

            expect((await finder().find({ root, paths, configName: "Acme Tools" })).recipes[0]).toMatchObject({ namespace: "acme-tools", namespaceFrom: "config-name" });

            write(path.join(root, "package.json"), JSON.stringify({ name: "@acme/widget" }));
            expect((await finder("git@github.com:acme/gadget.git").find({ root, paths })).recipes[0]).toMatchObject({ namespace: "widget", namespaceFrom: "package-json" });

            fs.rmSync(path.join(root, "package.json"));
            expect((await finder("git@github.com:acme/gadget.git").find({ root, paths })).recipes[0]).toMatchObject({ namespace: "gadget", namespaceFrom: "git-origin" });
            expect((await finder().find({ root, paths })).recipes[0]).toMatchObject({ namespace: kebabName(path.basename(root)), namespaceFrom: "project-folder" });
        });

        /**
         * find should list a key found twice once, from the first folder, and say so.
         *
         * .sous/recipes/a/x and extra/x, both namespace a // -> a/x once, one problem
         */
        it("should report a key found twice", async () => {
            recipe(".sous/recipes/a/x", "x");
            recipe("extra/x", "x", "a");

            const found = await finder().find({ root, paths: [".sous/recipes/*", "extra/*"] });

            expect(found.recipes).toHaveLength(1);
            expect(found.problems[0]).toContain("Two recipes are both a/x");
        });
    });
});
