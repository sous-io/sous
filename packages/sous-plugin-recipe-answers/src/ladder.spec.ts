import { describe, expect, it } from "vitest";
import { ladder, variable } from "../test/stand-ins.js";
import { describeSource, layersFrom } from "./ladder.js";

describe("Ladder.candidates()", () => {
    /**
     * candidates should return every environment name that could answer a variable, most
     * specific rung first.
     *
     * ladder({}, { TEAM_API: "misc/stuff/apiUrl" }).candidates(apiUrl);
     * // -> TEAM_API, SOUS_VAR_MISC_STUFF_API_URL, SOUS_VAR_MISC_API_URL, SOUS_VAR_API_URL
     */
    it("should list the rungs most specific first", () => {
        const candidates = ladder({}, { TEAM_API: "misc/stuff/apiUrl" }).candidates(variable());

        expect(candidates.map((candidate) => candidate.envName)).toEqual(["TEAM_API", "SOUS_VAR_MISC_STUFF_API_URL", "SOUS_VAR_MISC_API_URL", "SOUS_VAR_API_URL"]);
        expect(candidates.map((candidate) => candidate.rung)).toEqual(["mapping", "recipe", "namespace", "shared"]);
    });

    /**
     * candidates should add the declared name as its own last rung when the definition names
     * one, and not repeat the shared name when it names none.
     */
    it("should add the declared name as the last rung", () => {
        const candidates = ladder().candidates(variable({ env: "GITHUB_TOKEN" }));

        expect(candidates.at(-1)).toEqual({ rung: "bare", envName: "GITHUB_TOKEN" });
        expect(candidates).toHaveLength(4);
    });
});

describe("Ladder.resolve()", () => {
    /**
     * resolve should prefer the more specific rung: a recipe-scoped name beats a shared one even
     * when the shared one is set in a layer that wins.
     */
    it("should prefer the more specific rung", () => {
        const resolved = ladder({ shell: { SOUS_VAR_API_URL: "https://shared.example.com" }, shared: { SOUS_VAR_MISC_STUFF_API_URL: "https://recipe.example.com" } }).resolve(variable());

        expect(resolved?.value).toBe("https://recipe.example.com");
        expect(resolved?.source.rung).toBe("recipe");
        expect(resolved?.source.file).toBe("shared");
    });

    /**
     * resolve should prefer the shell over `.env.local`, and `.env.local` over `.env`, for one name
     * set in several layers.
     */
    it("should prefer the shell, then .env.local, then .env", () => {
        expect(ladder({ shell: { SOUS_VAR_API_URL: "a" }, local: { SOUS_VAR_API_URL: "b" }, shared: { SOUS_VAR_API_URL: "c" } }).resolve(variable())?.source.file).toBe("shell");
        expect(ladder({ local: { SOUS_VAR_API_URL: "b" }, shared: { SOUS_VAR_API_URL: "c" } }).resolve(variable())?.source.file).toBe("local");
        expect(ladder({ shared: { SOUS_VAR_API_URL: "c" } }).resolve(variable())?.source.file).toBe("shared");
    });

    /**
     * resolve should return undefined when no rung is set, which is what makes a variable
     * unanswered.
     */
    it("should return undefined when nothing answers", () => {
        expect(ladder().resolve(variable())).toBeUndefined();
    });

    /** A mapping record should win over every generated name. */
    it("should let a mapping record win", () => {
        const resolved = ladder({ local: { TEAM_API: "mapped", SOUS_VAR_MISC_STUFF_API_URL: "generated" } }, { TEAM_API: "sous-recipes:misc/stuff/apiUrl" }).resolve(variable());

        expect(resolved?.value).toBe("mapped");
        expect(resolved?.source.rung).toBe("mapping");
    });
});

describe("Ladder.diagnose()", () => {
    /** diagnose should return the winning answer and every candidate it tried. */
    it("should report the winner and every candidate", () => {
        const diagnosis = ladder({ shared: { SOUS_VAR_API_URL: "https://example.com" } }).diagnose(variable());

        expect(diagnosis.resolved?.source.envName).toBe("SOUS_VAR_API_URL");
        expect(diagnosis.candidates).toHaveLength(3);
    });
});

describe("Ladder.record() and Ladder.lookup()", () => {
    /**
     * record should place a stored answer in the layer it was written to, so later lookups in the
     * same run see it as the next run would.
     */
    it("should make a stored answer visible to later lookups", () => {
        const subject = ladder();

        subject.record("local", "SOUS_VAR_API_URL", "https://example.com");

        expect(subject.lookup("SOUS_VAR_API_URL")).toEqual({ value: "https://example.com", file: "local" });
        expect(subject.lookupIn("shared", "SOUS_VAR_API_URL")).toBeUndefined();
    });

    /** addMapping should make a new record a rung at once. */
    it("should read a mapping added in the same run", () => {
        const subject = ladder({ local: { MINE: "x" } });

        subject.addMapping("MINE", "misc/stuff/apiUrl");

        expect(subject.resolve(variable())?.source).toEqual({ rung: "mapping", envName: "MINE", file: "local" });
    });
});

describe("layersFrom()", () => {
    /**
     * layersFrom should keep the shell apart from the env files, taking a value equal to a file's
     * to come from the file, since the files may already be in the environment.
     */
    it("should keep the shell apart from the files", () => {
        const layers = layersFrom({ shared: { A: "1" }, local: { B: "2" } }, { A: "1", B: "changed", C: "3", D: undefined });

        expect(layers).toEqual({ shell: { B: "changed", C: "3" }, local: { B: "2" }, override: {}, shared: { A: "1" } });
    });

    /**
     * layersFrom should take a value equal to an env override's to come from the override, not
     * the shell, so a report says "an env override file".
     *
     * layersFrom({ shared: {}, local: {} }, { TOKEN: "o" }, { TOKEN: "o" });
     * // -> { shell: {}, local: {}, override: { TOKEN: "o" }, shared: {} }
     */
    it("should keep the env overrides apart from the shell", () => {
        const layers = layersFrom({ shared: {}, local: {} }, { TOKEN: "o", OTHER: "shell" }, { TOKEN: "o" });

        expect(layers).toEqual({ shell: { OTHER: "shell" }, local: {}, override: { TOKEN: "o" }, shared: {} });
    });
});

describe("Ladder.lookup()", () => {
    /**
     * An env override should lose to `.sous/.env.local` and win over `.sous/.env`, the order the
     * files are loaded in.
     *
     * ladder({ local: { A: "l" }, override: { A: "o", B: "o" }, shared: { B: "s" } }).lookup("B");
     * // -> { value: "o", file: "override" }
     */
    it("should place the env overrides between .env.local and .env", () => {
        const layered = ladder({ local: { A: "l" }, override: { A: "o", B: "o" }, shared: { B: "s" } });

        expect(layered.lookup("A")).toEqual({ value: "l", file: "local" });
        expect(layered.lookup("B")).toEqual({ value: "o", file: "override" });
    });
});

describe("describeSource()", () => {
    /**
     * describeSource should name the rung, the name and the layer in one phrase.
     *
     * describeSource({ rung: "shared", envName: "SOUS_VAR_API_URL", file: "shared" });
     * // -> "the shared scope name SOUS_VAR_API_URL, from the .env file"
     */
    it("should describe the rung, the name and the layer in plain language", () => {
        expect(describeSource({ rung: "shared", envName: "SOUS_VAR_API_URL", file: "shared" })).toBe("the shared scope name SOUS_VAR_API_URL, from the .env file");
    });

    /**
     * The declared-name rung should not say "name" twice (gh-204 bug 48).
     *
     * describeSource({ rung: "bare", envName: "MEMORY_ROOT", file: "shared" });
     * // -> "the declared name MEMORY_ROOT, from the .env file"
     */
    it("should say 'name' once for the declared name", () => {
        expect(describeSource({ rung: "bare", envName: "MEMORY_ROOT", file: "shared" })).toBe("the declared name MEMORY_ROOT, from the .env file");
    });
});

describe("Ladder.diagnose() with empty values (gh-320)", () => {
    /**
     * An empty value answers only a definition with `allowEmpty: true`. For any other it is passed
     * over, a less specific name may answer instead, and the diagnosis lists the empty one.
     *
     * ladder({ shared: { SOUS_VAR_MISC_STUFF_API_URL: "", SOUS_VAR_API_URL: "https://x" } }).diagnose(apiUrl);
     * // -> resolved from SOUS_VAR_API_URL; ignoredEmpty: [SOUS_VAR_MISC_STUFF_API_URL in .env]
     */
    it("should pass over an empty value the definition does not allow, and list it", () => {
        const subject = ladder({ shared: { SOUS_VAR_MISC_STUFF_API_URL: "", SOUS_VAR_API_URL: "https://x" } });
        const diagnosis = subject.diagnose(variable({ required: false }));

        expect(diagnosis.resolved?.source.envName).toBe("SOUS_VAR_API_URL");
        expect(diagnosis.ignoredEmpty).toEqual([{ rung: "recipe", envName: "SOUS_VAR_MISC_STUFF_API_URL", file: "shared" }]);
        expect(ladder({ shared: { SOUS_VAR_API_URL: "  " } }).resolve(variable())).toBeUndefined();
    });

    /** A definition that allows an empty answer is answered by it, and nothing is listed. */
    it("should take an empty value when the definition allows it", () => {
        const diagnosis = ladder({ shared: { SOUS_VAR_API_URL: "" } }).diagnose(variable({ required: false, allowEmpty: true }));

        expect(diagnosis.resolved?.value).toBe("");
        expect(diagnosis).not.toHaveProperty("ignoredEmpty");
    });
});
