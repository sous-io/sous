import { describe, expect, it } from "vitest";

import { BOOLEAN_SPELLINGS, inContinuousIntegration, indicatesEnabled } from "./booleans.js";

describe("indicatesEnabled()", () => {
    /**
     * indicatesEnabled should read every "on" spelling as true, whatever its case.
     *
     * indicatesEnabled("Enabled");
     * // -> true
     */
    it.each(["true", "t", "yes", "y", "on", "1", "enable", "enabled", "TRUE", "Yes", "ON", "Enabled"])("should read %j as true", (word) => {
        expect(indicatesEnabled(word)).toBe(true);
    });

    /**
     * indicatesEnabled should read every "off" spelling as false, whatever its case.
     *
     * indicatesEnabled("OFF");
     * // -> false
     */
    it.each(["false", "f", "no", "n", "off", "0", "disable", "disabled", "FALSE", "No", "OFF", "Disabled"])("should read %j as false", (word) => {
        expect(indicatesEnabled(word)).toBe(false);
    });

    /**
     * indicatesEnabled should trim spaces around a word before reading it.
     *
     * indicatesEnabled("  no\n");
     * // -> false
     */
    it("should trim spaces around a word", () => {
        expect(indicatesEnabled("  no\n")).toBe(false);
        expect(indicatesEnabled("\tyes ")).toBe(true);
    });

    /**
     * indicatesEnabled should read the numbers 1 and 0, and return the default for any other number.
     *
     * indicatesEnabled(1);  // -> true
     * indicatesEnabled(2);  // -> undefined
     */
    it("should read the numbers 1 and 0 and return the default for any other number", () => {
        expect(indicatesEnabled(1)).toBe(true);
        expect(indicatesEnabled(0)).toBe(false);
        expect(indicatesEnabled(2)).toBeUndefined();
        expect(indicatesEnabled(Number.NaN, true)).toBe(true);
    });

    /**
     * indicatesEnabled should return a boolean as it is, whatever the default.
     *
     * indicatesEnabled(false, true);
     * // -> false
     */
    it("should return a boolean as it is", () => {
        expect(indicatesEnabled(true)).toBe(true);
        expect(indicatesEnabled(false, true)).toBe(false);
    });

    /**
     * indicatesEnabled should return the default (`undefined` unless given) for anything it does
     * not recognize, an empty string included.
     *
     * indicatesEnabled("maybe");        // -> undefined
     * indicatesEnabled("maybe", null);  // -> null
     * indicatesEnabled("", true);       // -> true
     */
    it("should return the default for a value it does not recognize", () => {
        expect(indicatesEnabled("maybe")).toBeUndefined();
        expect(indicatesEnabled("maybe", null)).toBeNull();
        expect(indicatesEnabled("maybe", false)).toBe(false);
        expect(indicatesEnabled("", true)).toBe(true);
        expect(indicatesEnabled("yess", true)).toBe(true);
    });
});

describe("BOOLEAN_SPELLINGS", () => {
    /**
     * BOOLEAN_SPELLINGS should list only pairs that indicatesEnabled reads, true first.
     *
     * BOOLEAN_SPELLINGS.split(", ")[2];
     * // -> "yes/no"
     */
    it("should list only pairs that indicatesEnabled reads as true and false", () => {
        for (const pair of BOOLEAN_SPELLINGS.split(", ")) {
            const [on, off] = pair.split("/");

            expect(indicatesEnabled(on!)).toBe(true);
            expect(indicatesEnabled(off!)).toBe(false);
        }
    });
});

describe("inContinuousIntegration()", () => {
    /**
     * inContinuousIntegration should read a "CI" set to an "on" spelling, or to a word it does not
     * recognize (a CI system's name), as a run in CI.
     *
     * inContinuousIntegration({ CI: "github" });
     * // -> true
     */
    it.each(["true", "1", "yes", "github"])("should read CI=%j as a run in CI", (value) => {
        expect(inContinuousIntegration({ CI: value })).toBe(true);
    });

    /**
     * inContinuousIntegration should read a "CI" that is unset, empty or an "off" spelling as a run
     * outside CI.
     *
     * inContinuousIntegration({ CI: "off" });
     * // -> false
     */
    it("should read an unset, empty or off CI as a run outside CI", () => {
        expect(inContinuousIntegration({})).toBe(false);
        expect(inContinuousIntegration({ CI: "" })).toBe(false);
        expect(inContinuousIntegration({ CI: "  " })).toBe(false);
        expect(inContinuousIntegration({ CI: "false" })).toBe(false);
        expect(inContinuousIntegration({ CI: "no" })).toBe(false);
    });
});
