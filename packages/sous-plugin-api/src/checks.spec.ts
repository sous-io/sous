import { describe, expect, it } from "vitest";
import { skipsPluginChecks, skipsSousVersionChecks } from "./checks.js";

describe("skipsSousVersionChecks()", () => {
    /**
     * The flag is read from a chain's globals and from the config build's plan, and the variable
     * from the environment; an unset, empty or "off" variable is off.
     *
     * skipsSousVersionChecks({ env: {}, globals: { "skip-sous-version-checks": true } });  // -> true
     */
    it("should read the flag from globals or the plan, and the variable from the environment", () => {
        expect(skipsSousVersionChecks({ env: {}, globals: { "skip-sous-version-checks": true } })).toBe(true);
        expect(skipsSousVersionChecks({ env: {}, plan: { intent: undefined, globals: { "skip-sous-version-checks": true } } })).toBe(true);
        expect(skipsSousVersionChecks({ env: { SOUS_SKIP_SOUS_VERSION_CHECKS: "yes" } })).toBe(true);
        expect(skipsSousVersionChecks({ env: { SOUS_SKIP_SOUS_VERSION_CHECKS: "anything" } })).toBe(true);
        expect(skipsSousVersionChecks({ env: { SOUS_SKIP_SOUS_VERSION_CHECKS: "off" } })).toBe(false);
        expect(skipsSousVersionChecks({ env: { SOUS_SKIP_SOUS_VERSION_CHECKS: " " } })).toBe(false);
        expect(skipsSousVersionChecks({ env: {}, globals: { "skip-plugin-checks": true } })).toBe(false);
    });
});

describe("skipsPluginChecks()", () => {
    /**
     * The plugin switch reads its own flag and variable, never the Sous version ones.
     *
     * skipsPluginChecks({ env: { SOUS_SKIP_PLUGIN_CHECKS: "1" } });  // -> true
     */
    it("should read its own flag and variable", () => {
        expect(skipsPluginChecks({ env: { SOUS_SKIP_PLUGIN_CHECKS: "1" } })).toBe(true);
        expect(skipsPluginChecks({ env: {}, globals: { "skip-plugin-checks": true } })).toBe(true);
        expect(skipsPluginChecks({ env: { SOUS_SKIP_SOUS_VERSION_CHECKS: "1" }, globals: { "skip-sous-version-checks": true } })).toBe(false);
    });
});
