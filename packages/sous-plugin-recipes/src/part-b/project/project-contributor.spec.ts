import { describe, expect, it } from "vitest";
import { hostGlobs } from "@sous-io/sous-plugin-host";
import { excludedBy, projectRecipeSettings } from "./project-contributor.js";

const isMatch = (text: string, pattern: string): boolean => hostGlobs.isMatch(text, pattern);

describe("projectRecipeSettings()", () => {
    /**
     * projectRecipeSettings should fill in the defaults, and keep an empty paths list (which turns
     * the project's own recipes off).
     *
     * projectRecipeSettings(undefined); // -> { paths: [".sous/recipes/*"], exclude: [] }
     */
    it("should fill in the defaults and keep an empty list", () => {
        expect(projectRecipeSettings(undefined)).toEqual({ paths: [".sous/recipes/*"], exclude: [] });
        expect(projectRecipeSettings({ paths: [] })).toEqual({ paths: [], exclude: [] });
        expect(projectRecipeSettings({ paths: ["tools/*"], exclude: ["docs"] })).toEqual({ paths: ["tools/*"], exclude: ["docs"] });
    });
});

describe("excludedBy()", () => {
    /**
     * excludedBy should say which entry leaves a recipe out: a bare namespace covers every recipe
     * in it, and keys, globs and regular expressions match keys.
     *
     * excludedBy(["tooling", "docs/draft-*"], isMatch)("tooling/x"); // -> "projectRecipes.exclude[0]"
     */
    it("should match namespaces, keys, globs and regular expressions", () => {
        const by = excludedBy(["tooling", "docs/draft-*", "/^lab\\//", "misc/one"], isMatch);

        expect(by("tooling/review-helpers")).toBe("projectRecipes.exclude[0]");
        expect(by("docs/draft-intro")).toBe("projectRecipes.exclude[1]");
        expect(by("lab/anything")).toBe("projectRecipes.exclude[2]");
        expect(by("misc/one")).toBe("projectRecipes.exclude[3]");
        expect(by("misc/two")).toBeUndefined();
        expect(by("toolingx/a")).toBeUndefined();
    });
});
