/**
 * Manifests as config: the `recipes.manifests` contributor adds each active recipe's `contents`
 * groups to `recipes.contents` and its `edits` to `editor.edits`, evaluating their expressions as
 * config, and what each recipe requires to `recipes.requirements`; a kind no `content-kind` entity
 * registers is an error once the config has settled.
 */

import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ConfigBuilder, JsonValue } from "@sous-io/sous-plugin-api";
import type { ActiveRecipeEntity } from "../types.js";
import { BUILT_IN_CONTENT_KINDS, contentsEntry, copiesEntries, manifestsContributor, pinnedCopiesEntries, requirementsEntry, unknownKindsError } from "./manifests.js";

/** An active recipe with the given manifest parts. */
function recipe(id: string, parts: Partial<ActiveRecipeEntity["manifest"]>, kind: "subscribes" | "depends" = "subscribes"): ActiveRecipeEntity {
    const [namespace, name] = id.split("/") as [string, string];

    return {
        id,
        namespace,
        name,
        repo: "r",
        identity: "x/r",
        version: "1.0.0",
        hash: "sha256-aa",
        kind,
        requestedBy: ["project"],
        dir: `/store/${id}`,
        source: "store",
        manifest: { formatVersion: 1, namespace, name, version: "1.0.0", contents: [], ...parts },
    } as ActiveRecipeEntity;
}

/** A builder holding active recipes, recording what is appended where. */
function builder(recipes: ActiveRecipeEntity[]): { config: ConfigBuilder; appended: Record<string, unknown[]> } {
    const appended: Record<string, unknown[]> = {};
    const config = {
        entities: (kind: string) => (kind === "active-recipe" ? recipes : []),
        atPath: (path: string) => ({
            append: (item: unknown) => {
                (appended[path] ??= []).push(item);
            },
        }),
    };

    return { config: config as unknown as ConfigBuilder, appended };
}

/** Services with no expression evaluator, or with the one given. */
function services(evaluator?: unknown) {
    return { has: (name: string) => name === "expressions.evaluator" && evaluator !== undefined, get: () => evaluator } as never;
}

describe("the recipes.manifests contributor", () => {
    /**
     * contents:
     *   - { kind: skills, include: [skills/**], exclude: [skills/private/**] }
     * // recipes.contents -> [{ recipe: "acme/widget", dir: "/store/acme/widget", kind: "skills", include: [...], exclude: [...] }]
     */
    it("should add each contents group of a subscribed recipe to recipes.contents, in recipe-key order", () => {
        const { config, appended } = builder([
            recipe("acme/widget", { contents: [{ kind: "skills", include: ["skills/**"], exclude: ["skills/private/**"] }] }),
            recipe("acme/base", { contents: [{ kind: "memories", include: ["memories/*.md"] }] }),
            recipe("acme/library", { contents: [{ kind: "skills", include: ["skills/**"] }] }, "depends"),
        ]);

        manifestsContributor(services(), ["recipes.fetch"]).contribute(config);

        expect(appended["recipes.contents"]).toEqual([
            { recipe: "acme/base", dir: "/store/acme/base", kind: "memories", include: ["memories/*.md"] },
            { recipe: "acme/widget", dir: "/store/acme/widget", kind: "skills", include: ["skills/**"], exclude: ["skills/private/**"] },
        ]);
    });

    /**
     * Every active recipe that requires something, a dependency included, gets one
     * recipes.requirements entry, in recipe-key order.
     */
    it("should add what each active recipe requires to recipes.requirements", () => {
        const { config, appended } = builder([
            recipe("tooling/lint", { requires: { plugins: { "@acme/sous-plugin-lint": "^2.0.0" } } }),
            recipe("acme/base", { requires: { sous: ">=1.0.0" } }, "depends"),
            recipe("acme/plain", {}),
        ]);

        manifestsContributor(services(), []).contribute(config);

        expect(appended["recipes.requirements"]).toEqual([
            { recipe: "acme/base", version: "1.0.0", file: "acme/base/sous.recipe.yaml", sous: ">=1.0.0" },
            { recipe: "tooling/lint", version: "1.0.0", file: "tooling/lint/sous.recipe.yaml", plugins: { "@acme/sous-plugin-lint": "^2.0.0" } },
        ]);
    });

    /**
     * edits:
     *   - file: .claude/settings.json
     *     ensureIncludes: { path: permissions.allow, items: ["Bash(git:*)"] }
     * // editor.edits -> [{ file: ".claude/settings.json", ensureIncludes: {...}, recipe: "acme/widget" }]
     */
    it("should append each edit to editor.edits with the recipe that declared it", () => {
        const edit = { file: ".claude/settings.json", ensureIncludes: { path: "permissions.allow", items: ["Bash(git:*)"] } };
        const { config, appended } = builder([recipe("acme/widget", { edits: [edit] })]);

        manifestsContributor(services(), []).contribute(config);

        expect(appended["editor.edits"]).toEqual([{ ...edit, recipe: "acme/widget" }]);
        expect(appended["recipes.contents"]).toBeUndefined();
    });

    /**
     * Expressions are evaluated by `expressions.evaluator`, as a recipe's config file, with paths
     * relative to the recipe's folder and the recipe's own answers in scope.
     */
    it("should evaluate expressions as config, in the recipe's own scope", () => {
        const calls: Array<{ data: JsonValue; options: Record<string, unknown> }> = [];
        const evaluator = {
            hasExpressions: () => true,
            evaluateLayer(data: JsonValue, options: Record<string, unknown>) {
                calls.push({ data, options });

                return { value: { contents: [{ kind: "skills", include: ["claude/**"] }], edits: [] } };
            },
        };
        const written = [{ $if: { expr: "harness.id == 'claude-code'", then: { kind: "skills", include: ["claude/**"] } } }];
        const { config, appended } = builder([recipe("acme/widget", { contents: written as never })]);

        manifestsContributor(services(evaluator), []).contribute(config);

        expect(calls[0]?.data).toEqual({ contents: written, edits: [] });
        expect(calls[0]?.options).toMatchObject({ file: "acme/widget/sous.recipe.yaml", fromRecipe: true, baseDir: "/store/acme/widget", scopeKey: "acme/widget" });
        expect(appended["recipes.contents"]).toEqual([{ recipe: "acme/widget", dir: "/store/acme/widget", kind: "skills", include: ["claude/**"] }]);
    });
});

describe("the recipes.manifests contributor and $file of a copied file", () => {
    /**
     * A `$file` in a manifest may name a file a copy brings in, at its path in the recipe: the
     * recipe's copies are in the config before its expressions run, and the evaluator is handed a
     * lookup from the path to the real file, listed on its first question.
     *
     * copies: [{ include: [shared/rules.json], destination: refs }]
     * edits: [{ ..., value: { $file: refs/rules.json } }]
     * // virtualFile("/store/acme/widget/refs/rules.json") -> { realPath: "/repo/shared/rules.json", verbatim: false }
     */
    it("should hand the evaluator the recipe's copied files, its copies already in the config", () => {
        const one = { relativeTo: "repo" as const, include: ["shared/rules.json"], destination: "refs", verbatim: false };
        const seen: { copiesWhenListed?: unknown; lookup?: (file: string) => unknown } = {};
        const { config, appended } = builder([recipe("acme/widget", { copies: [one], edits: [{ $file: "refs/rules.json" }] as never })]);
        const copies = {
            ofVersion: (_config: unknown, id: string, dir: string) => {
                seen.copiesWhenListed = appended["recipes.copies"]?.length;

                return id === "acme/widget" && dir === "/store/acme/widget"
                    ? { files: [{ repoPath: "shared/rules.json", source: "/repo/shared/rules.json", path: "refs/rules.json", verbatim: false, copy: 0 }], matched: [], collisions: [] }
                    : { files: [], matched: [], collisions: [] };
            },
        };
        const evaluator = {
            hasExpressions: () => true,
            evaluateLayer(_data: JsonValue, options: { virtualFile?: (file: string) => unknown }) {
                seen.lookup = options.virtualFile;

                return { value: { contents: [], edits: [] } };
            },
        };
        const withCopies = { has: (name: string) => name === "expressions.evaluator" || name === "recipes.copies", get: (name: string) => (name === "recipes.copies" ? copies : evaluator) } as never;

        manifestsContributor(withCopies, []).contribute(config);

        expect(seen.lookup?.(path.join("/store/acme/widget", "refs", "rules.json"))).toEqual({ realPath: "/repo/shared/rules.json", verbatim: false });
        expect(seen.lookup?.("/store/acme/widget/refs/other.json")).toBeUndefined();
        expect(seen.copiesWhenListed).toBe(1);
    });

    /** A recipe without copies gets no lookup, so `$file` reads the disk alone. */
    it("should hand no lookup for a recipe without copies", () => {
        const options: Array<Record<string, unknown>> = [];
        const evaluator = { hasExpressions: () => true, evaluateLayer: (_data: JsonValue, given: Record<string, unknown>) => (options.push(given), { value: { contents: [], edits: [] } }) };
        const { config } = builder([recipe("acme/plain", { edits: [{ $file: "x.json" }] as never })]);

        manifestsContributor(services(evaluator), []).contribute(config);

        expect(options[0]).not.toHaveProperty("virtualFile");
    });
});

describe("the recipes.manifests contributor's copies", () => {
    const docs = { relativeTo: "repo" as const, include: ["docs/**/*"], exclude: ["docs/adrs/**"], destination: "skills/w/references", verbatim: true };

    /**
     * Every active recipe's copies become recipes.copies entries, a recipe held through depends
     * included, in recipe-key order then manifest order, with the recipe's folder and repository.
     *
     * copies: [{ include: [docs/**\/*], destination: skills/w/references, verbatim: true }]
     * // recipes.copies -> [{ recipe: "acme/widget", dir, repository, tracked: false, index: 0, copy: {...} }]
     */
    it("should add one recipes.copies entry per copy of every active recipe, dependencies included", () => {
        const widget = { ...recipe("acme/widget", { copies: [docs, { relativeTo: "recipe", include: ["../shared/*.md"], destination: "partials", verbatim: false }] }), repository: { root: "/plus", recipePath: "recipes/widget" } };
        const library = { ...recipe("acme/library", { copies: [docs] }, "depends"), repository: { root: "/lib", recipePath: "library" } };
        const { config, appended } = builder([widget, library, recipe("acme/plain", {})]);

        manifestsContributor(services(), []).contribute(config);

        expect(appended["recipes.copies"]).toEqual([
            { recipe: "acme/library", dir: "/store/acme/library", version: "1.0.0", repository: { root: "/lib", recipePath: "library" }, tracked: false, index: 0, copy: docs },
            { recipe: "acme/widget", dir: "/store/acme/widget", version: "1.0.0", repository: { root: "/plus", recipePath: "recipes/widget" }, tracked: false, index: 0, copy: docs },
            {
                recipe: "acme/widget",
                dir: "/store/acme/widget",
                version: "1.0.0",
                repository: { root: "/plus", recipePath: "recipes/widget" },
                tracked: false,
                index: 1,
                copy: { relativeTo: "recipe", include: ["../shared/*.md"], destination: "partials", verbatim: false },
            },
        ]);
    });

    /** A recipe without copies adds no recipes.copies entry. */
    it("should add nothing to recipes.copies for recipes without copies", () => {
        const { config, appended } = builder([recipe("acme/plain", { contents: [{ kind: "skills", include: ["skills/**"] }] })]);

        manifestsContributor(services(), []).contribute(config);

        expect(appended["recipes.copies"]).toBeUndefined();
    });
});

describe("copiesEntries()", () => {
    const one = { relativeTo: "repo" as const, include: ["docs/*"], destination: "d", verbatim: false };

    /** A working copy (a project's own recipe, a linked one) takes only tracked files; a store entry everything. */
    it("should take only tracked files for a working copy", () => {
        const base = recipe("acme/widget", { copies: [one] });

        expect(copiesEntries({ ...base, source: "project", repository: { root: "/p", recipePath: ".sous/recipes/widget" } })[0]?.tracked).toBe(true);
        expect(copiesEntries({ ...base, source: "link", repository: { root: "/l", recipePath: "widget" } })[0]?.tracked).toBe(true);
        expect(copiesEntries({ ...base, source: "store" })[0]?.tracked).toBe(false);
        expect(copiesEntries({ ...base, source: "core" })[0]?.tracked).toBe(false);
    });

    /** An installed recipe with no repository (an older release) keeps its entries, with no repository. */
    it("should leave repository out when the recipe has none", () => {
        expect(copiesEntries(recipe("acme/widget", { copies: [one] }))).toEqual([{ recipe: "acme/widget", dir: "/store/acme/widget", version: "1.0.0", tracked: false, index: 0, copy: one }]);
    });

    /** The reason the fetch gives for missing copied files is kept on each entry. */
    it("should keep the reason the store has no copied files", () => {
        const entries = copiesEntries({ ...recipe("acme/widget", { copies: [one] }), copiesUnavailable: { reason: "host-cannot-fetch", host: "gitlab" } } as never);

        expect(entries[0]?.unavailable).toEqual({ reason: "host-cannot-fetch", host: "gitlab" });
    });

    /**
     * Each version pinned for some holders alone gets its own entries, from its own folder,
     * manifest and repository, with its holders; pins sharing one folder share one set, and a pin
     * at the shared version's folder (a linked working copy) adds none.
     *
     * pins: [{ holder: "acme/app", version: "1.0.0", dir: "/store/acme/widget/1.0.0" }, ...]
     * // -> [{ recipe: "acme/widget", dir: "/store/acme/widget/1.0.0", version: "1.0.0", holders: ["acme/app", "acme/tool"], ... }]
     */
    it("should give each pinned version its own entries", () => {
        const old = { relativeTo: "repo" as const, include: ["old/*"], destination: "d", verbatim: false };
        const pin = (holder: string, dir: string, extra: Record<string, unknown> = {}) => ({
            holder,
            version: "1.0.0",
            hash: "sha256-bb",
            dir,
            manifest: { formatVersion: 1, namespace: "acme", name: "widget", version: "1.0.0", contents: [], copies: [old] },
            ...extra,
        });
        const widget = {
            ...recipe("acme/widget", { copies: [one] }),
            version: "2.0.0",
            pins: [
                pin("acme/tool", "/store/acme/widget/1.0.0", { repository: { root: "/store/acme/widget/1.0.0+copies", recipePath: "widget" } }),
                pin("acme/app", "/store/acme/widget/1.0.0", { repository: { root: "/store/acme/widget/1.0.0+copies", recipePath: "widget" } }),
                pin("acme/linked", "/store/acme/widget"),
                pin("acme/gone", "/store/acme/widget/0.9.0", { version: "0.9.0", copiesUnavailable: { reason: "index-unknown" } }),
            ],
        } as ActiveRecipeEntity;

        expect(pinnedCopiesEntries(widget)).toEqual([
            {
                recipe: "acme/widget",
                dir: "/store/acme/widget/1.0.0",
                version: "1.0.0",
                holders: ["acme/app", "acme/tool"],
                repository: { root: "/store/acme/widget/1.0.0+copies", recipePath: "widget" },
                tracked: false,
                index: 0,
                copy: old,
            },
            { recipe: "acme/widget", dir: "/store/acme/widget/0.9.0", version: "0.9.0", holders: ["acme/gone"], tracked: false, unavailable: { reason: "index-unknown" }, index: 0, copy: old },
        ]);
    });

    /** Each copy is checked again, and a bad one names the manifest and the copy. */
    it("should refuse a copy that is not valid, naming it", () => {
        expect(() => copiesEntries(recipe("acme/widget", { copies: [{ include: [], destination: "d" } as never] }))).toThrow("acme/widget/sous.recipe.yaml copies[0]");
    });
});

describe("contentsEntry()", () => {
    /** An evaluated group is checked again: a pattern that escapes the recipe is an error naming it. */
    it("should refuse an evaluated group that is not valid", () => {
        expect(() => contentsEntry({ id: "acme/widget", dir: "/d" }, { kind: "skills", include: ["../x/**"] }, 2)).toThrow(/acme\/widget\/sous\.recipe\.yaml contents\[2\]/);
    });

    /** Inline content is kept as it is. */
    it("should keep inline content", () => {
        const inline = { $inline: "# Hi", path: "skills/hi/SKILL.md" };

        expect(contentsEntry({ id: "a/b", dir: "/d" }, { kind: "skills", include: [inline] }, 0).include).toEqual([inline]);
    });
});

describe("unknownKindsError()", () => {
    /** The four built-in kinds are known. */
    it("should accept every registered kind", () => {
        expect(unknownKindsError([{ recipe: "a/b", kind: "skills" }, { recipe: "a/b", kind: "config" }], BUILT_IN_CONTENT_KINDS)).toBeUndefined();
    });

    /**
     * ```text
     * The recipe acme/widget publishes content of the kind "claude-code-plugn", which no plugin registers.
     *   The plugin that provides the kind may be missing from npm ..., or may ship as part of a recipe ...
     * ```
     */
    it("should name the kind, the recipe and the hint", () => {
        const error = unknownKindsError([{ recipe: "acme/widget", kind: "claude-code-plugn" }], BUILT_IN_CONTENT_KINDS);

        expect(error?.message).toBe('The recipe acme/widget publishes content of the kind "claude-code-plugn", which no plugin registers.');
        expect(error?.details?.[0]).toContain("missing from npm");
        expect(error?.details?.[0]).toContain("ship as part of a recipe");
    });
});

describe("requirementsEntry()", () => {
    /**
     * A recipe that requires something gives one entry with its version and manifest; one that
     * requires nothing gives none.
     *
     * requires: { plugins: { "@acme/sous-plugin-lint": "^2.0.0" } }
     * // -> { recipe: "tooling/lint", version: "1.0.0", file: "tooling/lint/sous.recipe.yaml", plugins: { ... } }
     */
    it("should give an entry only for a recipe that requires something", () => {
        expect(requirementsEntry(recipe("tooling/lint", { requires: { sous: ">=1.9.0", plugins: { "@acme/sous-plugin-lint": "^2.0.0" } } }))).toEqual({
            recipe: "tooling/lint",
            version: "1.0.0",
            file: "tooling/lint/sous.recipe.yaml",
            sous: ">=1.9.0",
            plugins: { "@acme/sous-plugin-lint": "^2.0.0" },
        });
        expect(requirementsEntry(recipe("tooling/lint", {}))).toBeUndefined();
        expect(requirementsEntry(recipe("tooling/lint", { requires: { plugins: {} } }))).toBeUndefined();
    });
});
