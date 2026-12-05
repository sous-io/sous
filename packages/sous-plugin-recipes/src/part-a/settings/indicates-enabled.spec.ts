import { describe, expect, it } from "vitest";
import { indicatesEnabled } from "./indicates-enabled.js";

describe("indicatesEnabled()", () => {
    /**
     * indicatesEnabled should read every common spelling of on and off, whatever the case and
     * surrounding spaces.
     *
     * indicatesEnabled(" Enabled "); // -> true
     * indicatesEnabled("N");         // -> false
     */
    it("should read every common spelling", () => {
        for (const word of ["true", "T", "yes", "Y", "on", "1", "enable", " Enabled "]) {
            expect(indicatesEnabled(word)).toBe(true);
        }

        for (const word of ["false", "F", "no", "N", "off", "0", "disable", "DISABLED"]) {
            expect(indicatesEnabled(word)).toBe(false);
        }
    });

    /**
     * indicatesEnabled should pass booleans through, read the numbers 1 and 0, and give the
     * default for anything else.
     *
     * indicatesEnabled(2, false); // -> false
     * indicatesEnabled("maybe");  // -> undefined
     */
    it("should give the default for anything it does not recognize", () => {
        expect(indicatesEnabled(true)).toBe(true);
        expect(indicatesEnabled(0)).toBe(false);
        expect(indicatesEnabled(2)).toBeUndefined();
        expect(indicatesEnabled(2, false)).toBe(false);
        expect(indicatesEnabled("maybe")).toBeUndefined();
        expect(indicatesEnabled("maybe", null)).toBeNull();
    });
});
