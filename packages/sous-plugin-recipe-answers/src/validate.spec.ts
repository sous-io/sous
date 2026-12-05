import { describe, expect, it } from "vitest";
import type { VariableDefinition } from "@sous-io/sous-plugin-formats/types";
import { constraintBullets, constraintHints, validateAnswer } from "./validate.js";

/** Builds a variable definition with the defaults the schema applies. */
function definition(overrides: Partial<VariableDefinition> = {}): VariableDefinition {
    return {
        name: "apiUrl",
        type: "string",
        prompt: "Which API?",
        description: "The service every request this recipe generates is sent to.",
        example: "https://api.example.com",
        required: true,
        secret: false,
        scope: "shared",
        ...overrides,
    } as VariableDefinition;
}

describe("validateAnswer()", () => {
    /**
     * validateAnswer should accept an answer that satisfies the definition and
     * return the coerced value, trimmed.
     *
     * validateAnswer(stringDefinition, "  hello  ");
     * // -> { ok: true, value: "hello" }
     */
    it("should accept a valid string answer and trim it", () => {
        expect(validateAnswer(definition(), "  hello  ")).toEqual({ ok: true, value: "hello" });
    });

    /**
     * validateAnswer should refuse an empty answer to a required variable, with a
     * message naming the variable and the constraint.
     */
    it("should refuse an empty answer to a required variable", () => {
        const result = validateAnswer(definition(), "   ");
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.message).toBe("apiUrl must not be empty.");
    });

    /**
     * validateAnswer should refuse an empty answer to an optional variable that does
     * not set `allowEmpty: true`, saying to leave it unanswered instead (gh-320).
     *
     * validateAnswer(optional, "");
     * // -> { ok: false, message: "apiUrl must not be empty; it is optional, so leave it unanswered instead." }
     */
    it("should refuse an empty answer to an optional variable that does not allow it", () => {
        for (const overrides of [{ required: false }, { required: false, allowEmpty: false }]) {
            expect(validateAnswer(definition(overrides), "")).toEqual({
                ok: false,
                message: "apiUrl must not be empty; it is optional, so leave it unanswered instead.",
            });
        }
    });

    /**
     * validateAnswer should accept an empty answer, spaces included, when the definition
     * sets `allowEmpty: true`, required or not, before any other rule runs.
     *
     * validateAnswer({ ...numeric, allowEmpty: true }, "  ");  // -> { ok: true, value: "" }
     */
    it("should accept an empty answer when the definition allows it", () => {
        expect(validateAnswer(definition({ required: false, allowEmpty: true }), "")).toEqual({ ok: true, value: "" });
        expect(validateAnswer(definition({ allowEmpty: true, validate: { minLength: 3, pattern: "^x" } }), "  ")).toEqual({ ok: true, value: "" });
        expect(validateAnswer(definition({ type: "number", allowEmpty: true }), "")).toEqual({ ok: true, value: "" });
    });

    /**
     * An empty answer to a number that does not allow it says it must not be empty,
     * not that it must be a number.
     */
    it("should say an empty number must not be empty", () => {
        expect(validateAnswer(definition({ type: "number" }), "")).toEqual({ ok: false, message: "apiUrl must not be empty." });
    });

    /**
     * validateAnswer should coerce a numeric answer and enforce its bounds,
     * naming the bound that was violated.
     *
     * validateAnswer(numberDefinition, "42");   // -> { ok: true, value: 42 }
     * validateAnswer(numberDefinition, "500");  // -> { ok: false, message: "... at most 100." }
     */
    it("should coerce a number and enforce its bounds", () => {
        const numeric = definition({ type: "number", validate: { min: 1, max: 100 } });
        expect(validateAnswer(numeric, "42")).toEqual({ ok: true, value: 42 });

        const tooBig = validateAnswer(numeric, "500");
        expect(tooBig.ok === false && tooBig.message).toBe("apiUrl must be at most 100.");

        const notANumber = validateAnswer(numeric, "twelve");
        expect(notANumber.ok === false && notANumber.message).toBe("apiUrl must be a number.");
    });

    /**
     * validateAnswer should read every spelling `indicatesEnabled` accepts for a boolean,
     * coerce it to true or false, and list the spellings when the answer is none of them.
     *
     * validateAnswer(booleanDefinition, "yes");
     * // -> { ok: true, value: true }
     */
    it("should coerce the usual words for a boolean", () => {
        const flag = definition({ type: "boolean" });
        expect(validateAnswer(flag, "yes")).toEqual({ ok: true, value: true });
        expect(validateAnswer(flag, "OFF")).toEqual({ ok: true, value: false });
        expect(validateAnswer(flag, "Enabled")).toEqual({ ok: true, value: true });
        expect(validateAnswer(flag, "disable")).toEqual({ ok: true, value: false });

        const nonsense = validateAnswer(flag, "maybe");
        expect(nonsense.ok === false && nonsense.message).toBe(
            "apiUrl must be true or false, written as one of true/false, t/f, yes/no, y/n, on/off, 1/0, enable/disable, enabled/disabled.",
        );
    });

    /**
     * validateAnswer should enforce an enum's options and list them when the
     * answer is not one of them.
     */
    it("should enforce the options of an enum", () => {
        const choice = definition({ type: "enum", validate: { enum: ["red", "blue"] } });
        expect(validateAnswer(choice, "red")).toEqual({ ok: true, value: "red" });

        const wrong = validateAnswer(choice, "green");
        expect(wrong.ok === false && wrong.message).toBe("apiUrl must be one of: red, blue.");
    });

    /**
     * validateAnswer should require a scheme on a url answer, since a bare
     * hostname is not something sous can hand to a fetch.
     */
    it("should require a scheme on a url", () => {
        const url = definition({ type: "url" });
        expect(validateAnswer(url, "https://example.com")).toEqual({
            ok: true,
            value: "https://example.com",
        });

        const bare = validateAnswer(url, "example.com");
        expect(bare.ok === false && bare.message).toMatch(/must be a URL/);
    });

    /**
     * validateAnswer should enforce a declared pattern and name it, so the person
     * answering can see what shape is expected.
     */
    it("should enforce a declared pattern", () => {
        const token = definition({ validate: { pattern: "^ghp_[A-Za-z0-9]+$" } });
        expect(validateAnswer(token, "ghp_abc123").ok).toBe(true);

        const wrong = validateAnswer(token, "nope");
        expect(wrong.ok === false && wrong.message).toBe(
            "apiUrl must match the pattern ^ghp_[A-Za-z0-9]+$."
        );
    });

    /**
     * validateAnswer should stop waiting for a pattern that cannot finish, and
     * refuse the answer with a message that names the variable, the recipe and
     * the pattern, and blames the pattern rather than the answer.
     *
     * validateAnswer(slowDefinition, "aaa...!", { recipe: "acme/web-app" });
     * // -> { ok: false, message: "apiUrl could not be checked: the pattern ..." }
     */
    it("should refuse an answer whose pattern runs out of time", () => {
        const slow = definition({ validate: { pattern: "^(a+)+$" } });
        const result = validateAnswer(slow, "a".repeat(39) + "!", {
            recipe: "acme/web-app",
            patternBudgetMs: 50,
        });

        expect(result.ok).toBe(false);
        const message = result.ok === false ? result.message : "";
        expect(message).toContain("apiUrl could not be checked");
        expect(message).toContain("the pattern ^(a+)+$");
        expect(message).toContain("published by the recipe acme/web-app");
        expect(message).toContain("took longer than 50 milliseconds to run");
        expect(message).toContain("the answer was not the problem");
    });

    /**
     * validateAnswer should still name a slow pattern usefully when the caller
     * does not know which recipe published it.
     */
    it("should describe the publisher in words when the recipe is unknown", () => {
        const slow = definition({ validate: { pattern: "^(a+)+$" } });
        const result = validateAnswer(slow, "a".repeat(39) + "!", { patternBudgetMs: 50 });

        expect(result.ok === false && result.message).toContain(
            "published by the recipe that defines it"
        );
    });

    /**
     * validateAnswer should enforce declared string lengths.
     */
    it("should enforce declared string lengths", () => {
        const short = definition({ validate: { minLength: 4, maxLength: 6 } });
        expect(validateAnswer(short, "abcde").ok).toBe(true);

        const tooShort = validateAnswer(short, "abc");
        expect(tooShort.ok === false && tooShort.message).toBe(
            "apiUrl must be at least 4 characters long."
        );
    });
});

describe("constraintHints()", () => {
    /**
     * constraintHints should accept a definition and return short, plain-language
     * hints to show beside the question.
     *
     * constraintHints({ type: "enum", validate: { enum: ["red", "blue"] }, ... });
     * // -> ["type: enum", "one of: red, blue"]
     */
    it("should summarize the declared constraints", () => {
        const hints = constraintHints(
            definition({ type: "enum", validate: { enum: ["red", "blue"] }, required: false })
        );
        expect(hints).toEqual(["type: enum", "one of: red, blue", "optional"]);
    });

    /**
     * A definition that allows an empty answer says so last.
     *
     * constraintHints({ type: "string", required: false, allowEmpty: true, ... });
     * // -> ["type: string", "optional", "may be empty"]
     */
    it("should say when an empty answer is allowed", () => {
        expect(constraintHints(definition({ required: false, allowEmpty: true }))).toEqual(["type: string", "optional", "may be empty"]);
    });
});

describe("constraintBullets()", () => {
    /**
     * constraintBullets should describe an enum by the options it allows, so no
     * sentence ever puts an article in front of a type name ("a enum").
     *
     * constraintBullets({ type: "enum", validate: { enum: ["red", "blue"] }, ... });
     * // -> ["must be one of: red, blue (type: enum)"]
     */
    it("should describe an enum by its options rather than by its type name", () => {
        const bullets = constraintBullets(
            definition({ type: "enum", validate: { enum: ["red", "blue"] } })
        );

        expect(bullets).toEqual(["must be one of: red, blue (type: enum)"]);
    });

    /**
     * Every other type is named without an article in front of it, for the same
     * reason: the article would have to change with the type name.
     */
    it("should name every other type without an article in front of it", () => {
        expect(constraintBullets(definition({ type: "url" }))).toEqual([
            "must be a value of the type url (type: url)",
        ]);
        expect(constraintBullets(definition({ type: "number" }))).toEqual([
            "must be a value of the type number (type: number)",
        ]);
    });
    /**
     * A definition that allows an empty answer says so, with the field that allows it.
     *
     * constraintBullets({ type: "url", allowEmpty: true, ... });
     * // -> ["must be a value of the type url (type: url)", "may be empty (allowEmpty: true)"]
     */
    it("should say when an empty answer is allowed", () => {
        expect(constraintBullets(definition({ type: "url", allowEmpty: true }))).toEqual([
            "must be a value of the type url (type: url)",
            "may be empty (allowEmpty: true)",
        ]);
    });
});
