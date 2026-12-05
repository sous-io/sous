import { describe, expect, it } from "vitest";
import { colorizeJson, renderJson } from "../views/json.js";
import { Layout, valueText, withErrorPrefix } from "./layout.js";
import { colorEnabled, createStyle } from "../views/style.js";
import { DEFAULT_WRAP_COLUMNS, indent, stripAnsi, terminalColumns, wrapText } from "../views/text.js";



describe("text helpers (ported from formatting.spec.ts)", () => {
    it("should indent each line, by 2 spaces by default", () => {
        expect(indent("a")).toBe("  a");
        expect(indent("a\nb", 4)).toBe("    a\n    b");
        expect(indent("a", 2, "-")).toBe("--a");
        expect(indent("")).toBe("  ");
    });

    it("should wrap a paragraph on spaces, hanging continuation lines two spaces by default", () => {
        expect(wrapText("one two three", 7, { hangingIndent: 0 })).toEqual(["one two", "three"]);
        expect(wrapText("one two three", 7)).toEqual(["one two", "  three"]);
        expect(wrapText("    one two three", 11)).toEqual(["    one two", "      three"]);
        expect(wrapText("a b\nc d", 3)).toEqual(["a b", "c d"]);
    });

    /**
     * Runs of spaces inside a line are kept, so columns padded to line up (a read failure's
     * attempts) stay lined up (#204 bug 42).
     *
     * wrapText("  HTTP with token      401: the token was refused", 100)
     * // -> ["  HTTP with token      401: the token was refused"]
     */
    it("should keep the spaces that line up columns", () => {
        const attempts = ["could not read gitlab.com/acme/recipes.", "  HTTP with token      401: the token was refused", "  git                  Permission denied (publickey)"].join("\n");

        expect(wrapText(attempts, 100)).toEqual(attempts.split("\n"));
        expect(wrapText("  git                  Permission denied (publickey)", 40)).toEqual(["  git                  Permission denied", "    (publickey)"]);
    });

    it("should leave a word longer than the width whole, and measure without color", () => {
        expect(wrapText("see https://example.com/a/very/long/path now", 10, { hangingIndent: 0 })).toEqual(["see", "https://example.com/a/very/long/path", "now"]);

        const colored = "\u001b[36mone\u001b[39m two";

        expect(wrapText(colored, 7, { hangingIndent: 0 })).toEqual([colored]);
    });

    it("should use the stream width when there is one and the default otherwise", () => {
        expect(terminalColumns({ columns: 60 })).toBe(60);
        expect(terminalColumns({})).toBe(DEFAULT_WRAP_COLUMNS);
        expect(terminalColumns({ columns: 0 })).toBe(DEFAULT_WRAP_COLUMNS);
    });

    it("should add the error prefix once", () => {
        expect(withErrorPrefix("Something broke.")).toBe("Error: Something broke.");
        expect(withErrorPrefix("Error: Something broke.")).toBe("Error: Something broke.");
    });
});

describe("Layout", () => {
    const plain = () => new Layout(createStyle(false), 100);

    /** Headings carry a symbol and a colon unless the text ends with a period. */
    it("should write headings with a symbol and a colon", () => {
        expect(plain().heading("Compiling targets")).toBe("▶ Compiling targets:");
        expect(plain().heading("Config is valid.")).toBe("▶ Config is valid.");
        expect(plain().heading("Already ends with a colon:")).toBe("▶ Already ends with a colon:");
        expect(plain().subheading("Target 1")).toBe("➔ Target 1:");
        expect(plain().subheading("Command Variables", "$")).toBe("$ Command Variables:");
    });

    it("should indent key and value pairs by four and line their colons up", () => {
        const out = plain();

        expect(out.formatVariable({ label: "Repo", value: "qa" }, { labelWidth: 8 })).toEqual(["    Repo    : qa"]);
        expect(out.formatVariable({ label: "required-by", value: "core/sous-skills", detail: "https://example.com/x" }, { labelWidth: 11 })).toEqual([
            "    required-by: core/sous-skills https://example.com/x",
        ]);
        expect(out.formatVariable({ label: "", value: "second" }, { labelWidth: 5 })).toEqual(["           second"]);

        const wrapped = out.formatVariable({ label: "About", value: "one two three four five six" }, { labelWidth: 5, width: 30 });

        expect(wrapped[0]).toBe("    About: one two three four");
        expect(wrapped[1]).toBe("           five six");
        expect(plain().variableLines([{ label: "Config", value: "./my-config.js" }, { label: "Strict", value: "false" }])).toEqual(["    Config: ./my-config.js", "    Strict: false"]);
    });

    /**
     * An entry's facts are their own block under it, four columns further in, their labels lined up
     * with each other and not with the entry's.
     *
     * variableLines([{ label: "a/b", value: "1.2.0", facts: [{ label: "Added", value: "the skill x" }, ...] }]);
     * // -> ["    a/b: 1.2.0", "        Added:     the skill x", "        Variables: asks ..."]
     */
    it("should line up an entry's facts as their own block under it", () => {
        expect(
            plain().variableLines([
                { label: "a/b", value: "1.2.0", facts: [{ label: "Added", value: "the skill x" }, { label: "Variables", value: "asks one new question, y" }] },
                { label: "c/longer", value: "2.0.0" },
            ]),
        ).toEqual(["    a/b     : 1.2.0", "        Added    : the skill x", "        Variables: asks one new question, y", "    c/longer: 2.0.0"]);
        expect(plain().factLines(undefined, 8)).toEqual([]);
    });

    it("should write counts, errors, dry-run notices and warnings", () => {
        expect(plain().countLine(5, "tokens")).toBe("Found [5] tokens");
        expect(plain().countLine(5, "tokens", "Deleted")).toBe("Deleted [5] tokens");
        expect(plain().errorLines("Something broke.\nTry again.")).toEqual(["Error: Something broke.", "Try again."]);
        expect(plain().dryRunLines("File will not be written.")).toEqual(["    [Dry Run] File will not be written."]);
        expect(plain().warningLines("This is RISKY.")).toEqual(["   WARNING:   ", "  This is RISKY."]);
    });

    /**
     * A warning keeps each line's own indentation and inner padding, so a read failure's attempts
     * sit under their heading, lined up (#204 bug 42).
     *
     * warningLines("acme could not be checked upstream: could not read x.\n  git   Permission denied")
     * // -> ["   WARNING:   ", "  acme could not be ...", "    git   Permission denied"]
     */
    it("should keep the indentation and columns of a warning's lines", () => {
        const text = ["acme could not be checked upstream: could not read gitlab.com/acme/recipes.", "  HTTP without token   could not connect", "  git                  Permission denied (publickey)"].join("\n");

        expect(plain().warningLines(text)).toEqual([
            "   WARNING:   ",
            "  acme could not be checked upstream: could not read gitlab.com/acme/recipes.",
            "    HTTP without token   could not connect",
            "    git                  Permission denied (publickey)",
        ]);
    });

    it("should color through the style, and only when it is on", () => {
        expect(new Layout(createStyle(true), 100).heading("Building")).toBe("\u001b[93m▶ Building:\u001b[39m");
        expect(stripAnsi(new Layout(createStyle(true), 100).warningLines("A RISK").join("\n"))).toBe(plain().warningLines("A RISK").join("\n"));
    });

    it("should indent every line of a table, row notes included", () => {
        const lines = plain().tableLines([{ key: "name", header: "Name" }], [{ name: "a" }], { indent: 2, rowNote: () => "  one\n  two" });

        expect(lines).toEqual(["  Name", "  ----", "  a", "    one", "    two"]);
    });

    it("should show an array of scalars on one line and an object as JSON", () => {
        expect(valueText(["a", "b"])).toBe("a, b");
        expect(valueText({ a: 1 })).toBe('{\n  "a": 1\n}');
        expect(valueText(undefined)).toBe("");
    });
});

describe("colors and JSON", () => {
    it("should color a terminal, and honor NO_COLOR and FORCE_COLOR", () => {
        expect(colorEnabled({ isTTY: true }, {})).toBe(true);
        expect(colorEnabled({ isTTY: false }, {})).toBe(false);
        expect(colorEnabled({ isTTY: true }, { NO_COLOR: "1" })).toBe(false);
        expect(colorEnabled({ isTTY: false }, { FORCE_COLOR: "1" })).toBe(true);
        expect(colorEnabled({ isTTY: true }, { FORCE_COLOR: "0" })).toBe(false);
    });

    /**
     * FORCE_COLOR's color levels turn color on; any other value is read with indicatesEnabled, and
     * one it does not recognize turns color on.
     *
     * FORCE_COLOR=3 on a pipe -> colored; FORCE_COLOR=off in a terminal -> not colored
     */
    it("should read FORCE_COLOR's color levels and every boolean spelling", () => {
        expect(colorEnabled({ isTTY: false }, { FORCE_COLOR: "2" })).toBe(true);
        expect(colorEnabled({ isTTY: false }, { FORCE_COLOR: "3" })).toBe(true);
        expect(colorEnabled({ isTTY: false }, { FORCE_COLOR: "yes" })).toBe(true);
        expect(colorEnabled({ isTTY: false }, { FORCE_COLOR: "always" })).toBe(true);
        expect(colorEnabled({ isTTY: true }, { FORCE_COLOR: "off" })).toBe(false);
        expect(colorEnabled({ isTTY: true }, { FORCE_COLOR: "No" })).toBe(false);
        expect(colorEnabled({ isTTY: true }, { FORCE_COLOR: "false" })).toBe(false);
    });

    /** Keys cyan, strings green, numbers yellow, booleans and null magenta (config-inspect.ts). */
    it("should color JSON by token without changing it", () => {
        const style = createStyle(true);
        const json = JSON.stringify({ a: "x", n: 1, b: true, z: null }, null, 2);
        const colored = colorizeJson(json, style);

        expect(colored).toContain('\u001b[36m"a"\u001b[39m');
        expect(colored).toContain('\u001b[32m"x"\u001b[39m');
        expect(colored).toContain("\u001b[33m1\u001b[39m");
        expect(colored).toContain("\u001b[35mtrue\u001b[39m");
        expect(stripAnsi(colored)).toBe(json);
        expect(renderJson({ a: 1 }, createStyle(false))).toBe('{\n  "a": 1\n}');
    });
});
