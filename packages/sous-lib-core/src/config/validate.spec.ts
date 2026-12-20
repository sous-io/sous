import { describe, expect, it } from "vitest";
import { ignoredKeyWarning, unknownTopLevelKeys } from "./validate.js";

describe("unknownTopLevelKeys()", () => {
    /**
     * unknownTopLevelKeys should return the top-level keys no config-key id starts with, in the
     * config's order; a nested id makes its first segment known.
     *
     * unknownTopLevelKeys({ zeta: 1, tools: {}, alpha: 2 }, ["tools.claude"]);
     * // -> ["zeta", "alpha"]
     */
    it("should return the keys no config-key id starts with, in the config's order", () => {
        expect(unknownTopLevelKeys({ zeta: 1, tools: {}, alpha: 2 }, ["tools.claude"])).toEqual(["zeta", "alpha"]);
    });

    /**
     * unknownTopLevelKeys should return an empty list when every key is known.
     *
     * unknownTopLevelKeys({ compilation: {} }, ["compilation"]);
     * // -> []
     */
    it("should return an empty list when every key is known", () => {
        expect(unknownTopLevelKeys({ compilation: {} }, ["compilation"])).toEqual([]);
    });
});

describe("ignoredKeyWarning()", () => {
    /**
     * ignoredKeyWarning should leave out who set the key when that is not known.
     *
     * ignoredKeyWarning({ key: "mystery", setBy: undefined }, "1.2.3");
     * // -> 'Sous ignored the config key "mystery" because Sous 1.2.3 does not know it. ...'
     */
    it("should leave out who set the key when that is not known", () => {
        expect(ignoredKeyWarning({ key: "mystery", setBy: undefined }, "1.2.3")).toBe(
            'Sous ignored the config key "mystery" because Sous 1.2.3 does not know it. ' +
                "It may be a typo, it may belong to a plugin that is not installed or is switched off in this project, " +
                "or it may be a key that a newer version of Sous reads.",
        );
    });
});
