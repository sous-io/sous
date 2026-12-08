import { describe, expect, it } from "vitest";
import { chosenOverrideScope, overrideScopeFlags } from "./index.js";

describe("chosenOverrideScope()", () => {
    /**
     * chosenOverrideScope should return the one flag given, or the fallback when none is.
     *
     * chosenOverrideScope({ forMe: true }, "everyone", "x");   // -> "me"
     * chosenOverrideScope({}, "everyone", "x");                // -> "everyone"
     */
    it("should return the flag given, or the fallback", () => {
        expect(chosenOverrideScope({ forMe: true }, "everyone", "x")).toBe("me");
        expect(chosenOverrideScope({ forThisCheckout: true }, "me", "x")).toBe("this-checkout");
        expect(chosenOverrideScope({}, "everyone", "x")).toBe("everyone");
        expect(chosenOverrideScope({ forMe: false }, undefined, "x")).toBeUndefined();
    });

    /**
     * chosenOverrideScope should refuse two flags, naming both.
     *
     * chosenOverrideScope({ forMe: true, forEveryone: true }, "everyone", "x");
     * // throws: --for-everyone and --for-me cannot be used together ...
     */
    it("should refuse two flags at once, naming both", () => {
        expect(() => chosenOverrideScope({ forMe: true, forEveryone: true }, "everyone", "config.set")).toThrow(/input to "config.set"/);

        try {
            chosenOverrideScope({ forMe: true, forEveryone: true }, "everyone", "config.set");
        } catch (error) {
            expect((error as { details: string[] }).details[0]).toContain("--for-everyone and --for-me cannot be used together");
        }
    });
});

describe("overrideScopeFlags()", () => {
    /**
     * overrideScopeFlags should declare the four flags, the default's help saying so.
     *
     * overrideScopeFlags("me").forMe.description;   // -> "... (the default)"
     */
    it("should name the default in its flag's help", () => {
        const flags = overrideScopeFlags("me");

        expect(Object.keys(flags)).toEqual(["forEveryone", "forMe", "forMeEverywhere", "forThisCheckout"]);
        expect(flags.forMe.description).toMatch(/\(the default\)$/);
        expect(flags.forEveryone.description).not.toContain("default");
    });
});
