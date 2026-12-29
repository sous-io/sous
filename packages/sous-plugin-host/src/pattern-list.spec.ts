import { describe, expect, it } from "vitest";
import { minimatch } from "minimatch";
import { ConfigError } from "@sous-io/sous-plugin-api";
import { compilePatternFinder, compilePatternList, compileRegexSpelling, isRegexSpelling, readRegexSpelling } from "./pattern-list.js";

const isMatch = (key: string, pattern: string) => minimatch(key, pattern);

describe("isRegexSpelling()", () => {
    /**
     * Only a string written between two slashes, with something between them, is a regular expression.
     *
     * isRegexSpelling("/^a/"); // -> true
     * isRegexSpelling("a/b");  // -> false
     * isRegexSpelling("//");   // -> false
     */
    it("should recognise only the /.../ spelling", () => {
        expect(isRegexSpelling("/^a/")).toBe(true);
        expect(isRegexSpelling("a/b")).toBe(false);
        expect(isRegexSpelling("//")).toBe(false);
        expect(isRegexSpelling("/a")).toBe(false);
    });

    /**
     * A pattern list takes no flags: a string with letters after its closing slash is a glob.
     *
     * isRegexSpelling("/a/i"); // -> false
     */
    it("should not read flags as part of the /.../ spelling", () => {
        expect(isRegexSpelling("/a/i")).toBe(false);
        expect(isRegexSpelling("/a/i/")).toBe(true);
    });
});

describe("readRegexSpelling()", () => {
    /**
     * A string between two slashes, with optional flag letters after the closing one, is taken
     * apart into its expression and its flags.
     *
     * readRegexSpelling("/-draft/g");  // -> { source: "-draft", flags: "g" }
     * readRegexSpelling("/^a/");       // -> { source: "^a", flags: "" }
     */
    it("should take a regular expression apart into its source and its flags", () => {
        expect(readRegexSpelling("/-draft/g")).toEqual({ source: "-draft", flags: "g" });
        expect(readRegexSpelling("/^a/")).toEqual({ source: "^a", flags: "" });
        expect(readRegexSpelling("/^DOCS\\//dgimsuy")).toEqual({ source: "^DOCS\\/", flags: "dgimsuy" });
    });

    /**
     * The last slash closes the expression, so a slash inside it needs no escape.
     *
     * readRegexSpelling("/a/b/i");  // -> { source: "a/b", flags: "i" }
     */
    it("should close the expression at the last slash", () => {
        expect(readRegexSpelling("/a/b/i")).toEqual({ source: "a/b", flags: "i" });
        expect(readRegexSpelling("/a/b/")).toEqual({ source: "a/b", flags: "" });
    });

    /**
     * A string not written that way gives `undefined`: no leading slash, nothing between the
     * slashes, or a letter after the closing slash that is not a flag.
     *
     * readRegexSpelling("docs/");  // -> undefined
     * readRegexSpelling("/a/z");   // -> undefined
     */
    it("should give undefined for a string that is not written as a regular expression", () => {
        expect(readRegexSpelling("docs/")).toBeUndefined();
        expect(readRegexSpelling("//")).toBeUndefined();
        expect(readRegexSpelling("//g")).toBeUndefined();
        expect(readRegexSpelling("/a")).toBeUndefined();
        expect(readRegexSpelling("/a/z")).toBeUndefined();
        expect(readRegexSpelling("a/b/")).toBeUndefined();
        expect(readRegexSpelling("")).toBeUndefined();
    });

    /**
     * Taking a string apart never compiles it, so an expression that would not compile still
     * comes back in parts.
     *
     * readRegexSpelling("/(/");  // -> { source: "(", flags: "" }
     */
    it("should not check that the expression compiles", () => {
        expect(readRegexSpelling("/(/")).toEqual({ source: "(", flags: "" });
    });
});

describe("compileRegexSpelling()", () => {
    /**
     * A string written as a regular expression compiles, with its flags.
     *
     * compileRegexSpelling("/^docs\\//i")!.test("DOCS/x");  // -> true
     */
    it("should compile the expression with its flags", () => {
        const expression = compileRegexSpelling("/^docs\\//i")!;

        expect(expression.source).toBe("^docs\\/");
        expect(expression.flags).toBe("i");
        expect(expression.test("DOCS/x")).toBe(true);
        expect(compileRegexSpelling("/-draft/g")!.global).toBe(true);
    });

    /**
     * A string not written as a regular expression gives `undefined`, never a pattern built from
     * the text.
     *
     * compileRegexSpelling("docs/");  // -> undefined
     */
    it("should give undefined for a string that is not written as a regular expression", () => {
        expect(compileRegexSpelling("docs/")).toBeUndefined();
        expect(compileRegexSpelling("^a")).toBeUndefined();
    });

    /**
     * An expression that does not compile throws the engine's SyntaxError, and so do repeated or
     * conflicting flags.
     *
     * compileRegexSpelling("/(/");   // throws SyntaxError
     * compileRegexSpelling("/a/gg"); // throws SyntaxError
     */
    it("should throw a SyntaxError for an expression or flags that do not compile", () => {
        expect(() => compileRegexSpelling("/(/")).toThrow(SyntaxError);
        expect(() => compileRegexSpelling("/a/gg")).toThrow(SyntaxError);
        expect(() => compileRegexSpelling("/a/uv")).toThrow(SyntaxError);
    });
});

describe("compilePatternList()", () => {
    /**
     * A glob entry matches a recipe key the way a path glob does.
     *
     * compilePatternList(["communication/*"], "k", isMatch)("communication/tone"); // -> true
     */
    it("should match globs against recipe keys", () => {
        const matches = compilePatternList(["communication/*"], "recipes.memories.first", isMatch);

        expect(matches("communication/tone")).toBe(true);
        expect(matches("workflow/tone")).toBe(false);
    });

    /**
     * An entry written /.../ is read as a regular expression.
     *
     * compilePatternList(["/^tool-usage\\//"], "k", isMatch)("tool-usage/browser"); // -> true
     */
    it("should read a /.../ entry as a regular expression", () => {
        const matches = compilePatternList(["/^tool-usage\\//"], "recipes.memories.exclude", isMatch);

        expect(matches("tool-usage/browser")).toBe(true);
        expect(matches("communication/tool-usage/x")).toBe(false);
    });

    /**
     * The matcher is true when any entry matches; an empty or missing list matches nothing.
     *
     * compilePatternList(undefined, "k", isMatch)("a/b"); // -> false
     */
    it("should match when any entry matches, and nothing for no entries", () => {
        const matches = compilePatternList(["a/*", "/^b\\//"], "k", isMatch);

        expect(matches("a/x")).toBe(true);
        expect(matches("b/x")).toBe(true);
        expect(matches("c/x")).toBe(false);
        expect(compilePatternList(undefined, "k", isMatch)("a/b")).toBe(false);
        expect(compilePatternList([], "k", isMatch)("a/b")).toBe(false);
    });

    /**
     * An invalid regular expression is a ConfigError naming the key and the value.
     *
     * compilePatternList(["/(/"], "recipes.memories.first", isMatch);
     * // -> throws: The value "/(/" in 'recipes.memories.first' ...
     */
    it("should throw a ConfigError naming the key and value for a bad regular expression", () => {
        const build = () => compilePatternList(["/(/"], "recipes.memories.first", isMatch);

        expect(build).toThrow(ConfigError);
        expect(build).toThrow("'recipes.memories.first'");
        expect(build).toThrow('"/(/"');
    });
});

describe("compilePatternFinder()", () => {
    /**
     * The finder names the first entry that matched, as a config path.
     *
     * compilePatternFinder(["a/*", "b/*"], "recipes.memories.exclude", isMatch)("b/x");
     * // -> "recipes.memories.exclude[1]"
     */
    it("should name the entry that matched", () => {
        const find = compilePatternFinder(["a/*", "b/*"], "recipes.memories.exclude", isMatch);

        expect(find("b/x")).toBe("recipes.memories.exclude[1]");
        expect(find("c/x")).toBeUndefined();
    });
});
