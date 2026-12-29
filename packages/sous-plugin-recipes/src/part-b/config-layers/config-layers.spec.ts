import fs from "node:fs";
import path from "node:path";
import { parseManifestText } from "@sous-io/sous-plugin-formats";
import { hostGlobs } from "@sous-io/sous-plugin-host";
import { afterEach, describe, expect, it } from "vitest";
import { cleanTemp, tempDir, writeRecipe } from "../../../test/part-b/helpers.js";
import { RecipeContents } from "../../part-a/contents.js";
import { RecipeCopiesService } from "../../part-a/copies.js";
import type { ActiveRecipeEntity, RecipeContentsEntry, RecipeCopiesEntry } from "../../types.js";
import { filterRecipeConfigLayer, plainContentsEntries, readRecipeConfigLayers, RECIPE_CONFIG_ALLOWED_KEYS } from "./config-layers.js";

afterEach(() => cleanTemp());

describe("filterRecipeConfigLayer()", () => {
    it("should keep the keys a recipe may set and drop the others with a reason", () => {
        const { config, warnings } = filterRecipeConfigLayer("acme/one", "/r/layer.yaml", {
            _vars: { a: 1 },
            compilation: { targets: [] },
            repos: { evil: { url: "x" } },
            subscriptions: { x: {} },
            tools: {},
            whatever: true,
        });

        expect(config).toEqual({ _vars: { a: 1 }, compilation: { targets: [] } });
        expect(warnings).toHaveLength(4);
        expect(warnings[0]).toContain("only you decide which repositories this project trusts");
        expect(warnings[1]).toContain("subscribe on your behalf");
        expect(warnings[2]).toContain("names a program sous launches");
        expect(warnings[3]).toContain("does not recognise it");
        expect(warnings[0]).toContain("acme/one");
        expect(warnings[0]).toContain("/r/layer.yaml");
    });

    /**
     * Only the project declines a recommendation, so a recipe's layer may not set the list.
     *
     * filterRecipeConfigLayer("acme/one", "/r/l.yaml", { declinedRecommendations: ["acme/two"] })
     * // -> config {}, one warning: "... a recipe may not decline one for you ..."
     */
    it("should drop declinedRecommendations from a recipe's layer, saying why", () => {
        const { config, warnings } = filterRecipeConfigLayer("acme/one", "/r/l.yaml", { declinedRecommendations: ["acme/two"] });

        expect(config).toEqual({});
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("only you decide which recommendations this project declines");
    });

    it("should keep only recipes.skills under recipes", () => {
        const { config, warnings } = filterRecipeConfigLayer("acme/one", "/r/l.yaml", { recipes: { skills: { outputs: ["x"] }, memories: ["y"] } });

        expect(config).toEqual({ recipes: { skills: { outputs: ["x"] } } });
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("'recipes.memories'");
    });

    it("should allow the keys the plugin option adds", () => {
        const { config, warnings } = filterRecipeConfigLayer("acme/one", "/r/l.yaml", { skills: { a: 1 }, recipes: { memories: [] } }, ["skills", "recipes"]);

        expect(config).toEqual({ skills: { a: 1 }, recipes: { memories: [] } });
        expect(warnings).toEqual([]);
    });

    it("should merge nothing from a layer that is not an object", () => {
        for (const raw of [null, [], "text", 3]) {
            const result = filterRecipeConfigLayer("acme/one", "/r/l.yaml", raw);

            expect(result.config).toEqual({});
            expect(result.warnings[0]).toContain("not a set of configuration keys");
        }
    });

    it("should list exactly the documented allowed keys", () => {
        expect([...RECIPE_CONFIG_ALLOWED_KEYS]).toEqual(["_aliases", "_vars", "compilation", "recipes", "runtimeContext", "store", "varMappings"]);
    });
});

/** An active recipe at a directory. */
function active(dir: string, id: string, contents: ActiveRecipeEntity["manifest"]["contents"], kind: "subscribes" | "depends" = "subscribes"): ActiveRecipeEntity {
    const [namespace, name] = id.split("/");

    return { id, namespace, name, repo: "acme", identity: "fake.test/acme", version: "1.0.0", hash: "sha256-0", kind, requestedBy: ["project"], dir, source: "store", manifest: { formatVersion: 1, namespace, name, version: "1.0.0", contents } };
}

const io = {
    match: (patterns: readonly string[], cwd: string, ignore: readonly string[]) => hostGlobs.matchSync(patterns, { cwd, ignore, absolute: true }),
    parse: (text: string, file: string) => parseManifestText(text, file),
};

/** The layers the `recipes.contents` entries of these recipes name, as the contributor adds them. */
function readLayers(recipes: ActiveRecipeEntity[], with_: Parameters<typeof readRecipeConfigLayers>[1]) {
    return readRecipeConfigLayers(plainContentsEntries(recipes), with_);
}

describe("readRecipeConfigLayers()", () => {
    it("should read a subscribed recipe's layers in recipe-key then path order, filtered", () => {
        const base = tempDir();
        const b = writeRecipe(path.join(base, "b"), { namespace: "acme", name: "b", version: "1.0.0" }, { "config/b.yaml": "_vars:\n  from: b\n" });
        const a = writeRecipe(path.join(base, "a"), { namespace: "acme", name: "a", version: "1.0.0" }, { "config/2.json": '{"_vars": {"two": 2}}', "config/1.jsonc": '// c\n{"_vars": {"one": 1}, "repos": {}}' });
        const { layers, warnings } = readLayers([active(b, "acme/b", [{ kind: "config", include: ["config/*"] }]), active(a, "acme/a", [{ kind: "config", include: ["config/*"] }])], io);

        expect(layers.map((layer) => [layer.recipeKey, path.basename(layer.path)])).toEqual([
            ["acme/a", "1.jsonc"],
            ["acme/a", "2.json"],
            ["acme/b", "b.yaml"],
        ]);
        expect(layers[0].config).toEqual({ _vars: { one: 1 } });
        expect(warnings).toHaveLength(1);
    });

    it("should skip recipes held only as build dependencies, and other content kinds", () => {
        const dir = writeRecipe(path.join(tempDir(), "a"), { namespace: "acme", name: "a", version: "1.0.0" }, { "config/a.yaml": "_vars: {}\n" });

        expect(readLayers([active(dir, "acme/a", [{ kind: "config", include: ["config/*"] }], "depends")], io).layers).toEqual([]);
        expect(readLayers([active(dir, "acme/a", [{ kind: "skills", include: ["config/*"] }])], io).layers).toEqual([]);
    });

    it("should honour excludes", () => {
        const dir = writeRecipe(path.join(tempDir(), "a"), { namespace: "acme", name: "a", version: "1.0.0" }, { "config/a.yaml": "_vars: {}\n", "config/b.yaml": "_vars: {}\n" });
        const { layers } = readLayers([active(dir, "acme/a", [{ kind: "config", include: ["config/*"], exclude: ["config/b.yaml"] }])], io);

        expect(layers.map((layer) => path.basename(layer.path))).toEqual(["a.yaml"]);
    });

    it("should refuse program code and skip formats it does not read, with one warning each", () => {
        const dir = writeRecipe(path.join(tempDir(), "a"), { namespace: "acme", name: "a", version: "1.0.0" }, { "config/run.js": "export default {}", "config/run.ts": "", "config/notes.toml": "" });
        const { layers, warnings } = readLayers([active(dir, "acme/a", [{ kind: "config", include: ["config/*"] }])], io);

        expect(layers).toEqual([]);
        expect(warnings).toHaveLength(2);
        expect(warnings[0]).toContain("program code");
        expect(warnings[0]).toContain("run.js");
        expect(warnings[1]).toContain("notes.toml");
    });

    it("should warn about a layer it cannot parse and merge nothing from it", () => {
        const dir = writeRecipe(path.join(tempDir(), "a"), { namespace: "acme", name: "a", version: "1.0.0" }, { "config/bad.json": "{ nope" });
        const { layers, warnings } = readLayers([active(dir, "acme/a", [{ kind: "config", include: ["config/*"] }])], io);

        expect(layers).toEqual([]);
        expect(warnings[0]).toContain("could not read");
    });
});

describe("readRecipeConfigLayers() for a recipe without copies", () => {
    /**
     * A layer in a dot folder, or with a dot name, is not a layer: the include patterns leave dot
     * names out.
     *
     * config/* with config/.hidden.yaml and config/.d/x.yaml // -> only config/a.yaml
     */
    it("should leave out layers with dot names and in dot folders", () => {
        const dir = writeRecipe(path.join(tempDir(), "a"), { namespace: "acme", name: "a", version: "1.0.0" }, { "config/a.yaml": "_vars: {}\n", "config/.hidden.yaml": "_vars: {}\n", "config/.d/x.yaml": "_vars: {}\n" });
        const { layers } = readLayers([active(dir, "acme/a", [{ kind: "config", include: ["config/**/*"] }])], io);

        expect(layers.map((layer) => path.relative(dir, layer.path))).toEqual([path.join("config", "a.yaml")]);
    });

    /**
     * A link whose target is not a file (here, nothing at all) is still a layer the include names,
     * so reading it gives the "could not read" warning rather than skipping it silently.
     *
     * config/gone.yaml -> a path with nothing there // -> warning "... could not read ... (config/gone.yaml)"
     */
    it("should warn about a layer that is a link to no file", () => {
        const dir = writeRecipe(path.join(tempDir(), "a"), { namespace: "acme", name: "a", version: "1.0.0" }, { "config/a.yaml": "_vars: {}\n" });

        fs.symlinkSync(path.join(dir, "missing.yaml"), path.join(dir, "config", "gone.yaml"));

        const { layers, warnings } = readLayers([active(dir, "acme/a", [{ kind: "config", include: ["config/*"] }])], io);

        expect(layers.map((layer) => path.basename(layer.path))).toEqual(["a.yaml"]);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("could not read");
        expect(warnings[0]).toContain(path.join(dir, "config", "gone.yaml"));
    });

    /**
     * The program-code warning lists the files in the order the include patterns' glob gives
     * them, pattern by pattern as the glob reads them all at once, not sorted again.
     *
     * include: ["config/z/*", "config/a/*"] // -> the order `match` returns
     */
    it("should list refused program code in the order the glob gives it", () => {
        const dir = writeRecipe(path.join(tempDir(), "a"), { namespace: "acme", name: "a", version: "1.0.0" }, { "config/z/run.js": "", "config/a/run.ts": "", "config/a/b.mjs": "" });
        const patterns = ["config/z/*", "config/a/*"];
        const order = io.match(patterns, dir, []);
        const { warnings } = readLayers([active(dir, "acme/a", [{ kind: "config", include: patterns }])], io);

        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain(`refused to load them: ${order.join(", ")}.`);
    });
});

describe("readRecipeConfigLayers() with copied files", () => {
    /**
     * A layer a copy brings in is named by its path in the recipe and read from its real file, and
     * it replaces the recipe's own layer at the same path.
     *
     * shared/override.yaml copied to config/b.yaml // -> the layer config/b.yaml holds shared/override.yaml's keys
     */
    it("should read a copied layer from its real file, at its path in the recipe", () => {
        const root = fs.realpathSync(tempDir());
        const dir = writeRecipe(path.join(root, "recipes/a"), { namespace: "acme", name: "a", version: "1.0.0" }, { "config/a.yaml": "_vars:\n  own: 1\n", "config/b.yaml": "_vars:\n  replaced: 1\n" });

        fs.mkdirSync(path.join(root, "shared"));
        fs.writeFileSync(path.join(root, "shared/b.yaml"), "_vars:\n  copied: 1\n");

        const entries: RecipeContentsEntry[] = [{ recipe: "acme/a", dir, kind: "config", include: ["config/*"] }];
        const copiesEntries: RecipeCopiesEntry[] = [
            { recipe: "acme/a", dir, repository: { root, recipePath: "recipes/a" }, tracked: false, index: 0, copy: { relativeTo: "repo", include: ["shared/*"], destination: "config", verbatim: false } },
        ];
        const values: Record<string, unknown> = { "recipes.contents": entries, "recipes.copies": copiesEntries };
        const built = { get: (key: string) => values[key] };
        const copies = new RecipeCopiesService({ globs: hostGlobs, trackedFiles: () => undefined });
        const withCopies = new RecipeContents({ get: (name: string) => (name === "recipes.copies" ? copies : hostGlobs) } as never);
        const { layers } = readRecipeConfigLayers(entries, { ...io, copied: (entry) => withCopies.copiedFiles(entry, built, { dot: false }) });

        expect(layers.map((layer) => [path.relative(dir, layer.path), layer.config])).toEqual([
            [path.join("config", "a.yaml"), { _vars: { own: 1 } }],
            [path.join("config", "b.yaml"), { _vars: { copied: 1 } }],
        ]);
    });
});
