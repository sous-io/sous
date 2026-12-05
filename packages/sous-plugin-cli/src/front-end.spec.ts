import { describe, expect, it } from "vitest";
import { debugRequested } from "./front-end.js";

describe("debugRequested()", () => {
    /**
     * debugRequested should be off when `SOUS_DEBUG` is unset, empty or an "off" spelling.
     *
     * debugRequested({ SOUS_DEBUG: "disabled" });
     * // -> false
     */
    it("should be off for an unset, empty or off value", () => {
        expect(debugRequested({})).toBe(false);
        expect(debugRequested({ SOUS_DEBUG: "" })).toBe(false);
        expect(debugRequested({ SOUS_DEBUG: " " })).toBe(false);

        for (const off of ["0", "false", "no", "off", "f", "n", "disable", "Disabled"]) {
            expect(debugRequested({ SOUS_DEBUG: off })).toBe(false);
        }
    });

    /**
     * debugRequested should be on for an "on" spelling and for any value that is not a boolean word.
     *
     * debugRequested({ SOUS_DEBUG: "verbose" });
     * // -> true
     */
    it("should be on for an on value and for any value it does not recognize", () => {
        for (const on of ["1", "true", "yes", "on", "enabled", "verbose"]) {
            expect(debugRequested({ SOUS_DEBUG: on })).toBe(true);
        }
    });
});
