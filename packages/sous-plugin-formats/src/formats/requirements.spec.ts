import { describe, expect, it } from "vitest";
import { readRequirementRange, requirementsSchema, satisfiesRequirement, unmetRequirements } from "./requirements.js";

describe("readRequirementRange()", () => {
    /**
     * A bare version means that version or newer, and is stored as the range; any npm range is
     * kept as written; anything else is not a range.
     *
     * readRequirementRange("1.2.0");  // -> ">=1.2.0"
     */
    it("should read a bare version as that version or newer", () => {
        expect(readRequirementRange("1.2.0")).toBe(">=1.2.0");
        expect(readRequirementRange(" 1.2.0-beta.1 ")).toBe(">=1.2.0-beta.1");
        expect(readRequirementRange("^1.2.0")).toBe("^1.2.0");
        expect(readRequirementRange(">=1.0.0 <2.0.0")).toBe(">=1.0.0 <2.0.0");
        expect(readRequirementRange("soon")).toBeUndefined();
        expect(readRequirementRange("  ")).toBeUndefined();
    });
});

describe("satisfiesRequirement()", () => {
    /**
     * Prerelease versions count, as the engine's own plugin checks count them.
     *
     * satisfiesRequirement("1.8.0-beta.1", ">=1.7.0");  // -> true
     */
    it("should include prereleases", () => {
        expect(satisfiesRequirement("1.8.0-beta.1", ">=1.7.0")).toBe(true);
        expect(satisfiesRequirement("1.6.0", ">=1.7.0")).toBe(false);
    });
});

describe("requirementsSchema", () => {
    /**
     * The `requires` block stores every range in its read form, and refuses one that is not a
     * range.
     */
    it("should store ranges in their read form and refuse a bad one", () => {
        expect(requirementsSchema.parse({ sous: "1.8.0", plugins: { x: "2.0.0", y: "^1.0.0" } })).toEqual({
            sous: ">=1.8.0",
            plugins: { x: ">=2.0.0", y: "^1.0.0" },
        });
        expect(requirementsSchema.safeParse({ sous: "later" }).success).toBe(false);
    });
});

describe("unmetRequirements()", () => {
    const running = { sous: "1.7.0", plugins: [{ name: "x", version: "1.0.0" }, { name: "unversioned", version: undefined }] };

    /**
     * Each requirement outside what is running is returned: the Sous range with the running
     * version, a plugin outside its range with the version loaded, and a plugin not loaded.
     *
     * unmetRequirements({ sous: ">=1.8.0", plugins: { x: "^2.0.0" } }, running);
     * // -> [{ kind: "sous", ... }, { kind: "plugin", plugin: "x", installed: "1.0.0", ... }]
     */
    it("should return every unmet requirement, Sous first", () => {
        expect(unmetRequirements({ sous: ">=1.8.0", plugins: { x: "^2.0.0", missing: "^1.0.0" } }, running)).toEqual([
            { kind: "sous", range: ">=1.8.0", running: "1.7.0" },
            { kind: "plugin", plugin: "x", range: "^2.0.0", installed: "1.0.0" },
            { kind: "plugin", plugin: "missing", range: "^1.0.0" },
        ]);
    });

    /** Met requirements, and a loaded plugin that declares no version, give nothing. */
    it("should return nothing when every requirement is met", () => {
        expect(unmetRequirements({ sous: ">=1.0.0", plugins: { x: "^1.0.0", unversioned: "^9.0.0" } }, running)).toEqual([]);
        expect(unmetRequirements({}, running)).toEqual([]);
    });
});
