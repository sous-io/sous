import { describe, expect, it } from "vitest";
import { exceedsRequirement, readRequirementRange, requirementsSchema, satisfiesRequirement, unmetRequirements } from "./requirements.js";

describe("readRequirementRange()", () => {
    /**
     * A range keeps its plain npm meaning and is kept as written, without surrounding spaces: a bare
     * version means exactly that version, and anything else that is not a range is refused.
     *
     * readRequirementRange("1.2.0");  // -> "1.2.0"
     */
    it("should keep every npm range as written, a bare version included", () => {
        expect(readRequirementRange("1.2.0")).toBe("1.2.0");
        expect(readRequirementRange(" 1.2.0-beta.1 ")).toBe("1.2.0-beta.1");
        expect(readRequirementRange("1.9")).toBe("1.9");
        expect(readRequirementRange("^1.2.0")).toBe("^1.2.0");
        expect(readRequirementRange(">=1.0.0 <2.0.0")).toBe(">=1.0.0 <2.0.0");
        expect(readRequirementRange("soon")).toBeUndefined();
        expect(readRequirementRange("  ")).toBeUndefined();
    });

    /**
     * A bare version means exactly that version, as npm reads it, and `1.9` means `>=1.9.0 <1.10.0`.
     *
     * satisfiesRequirement("1.9.1", readRequirementRange("1.9.0")!);  // -> false
     */
    it("should give a bare version and a partial version their npm meaning", () => {
        expect(satisfiesRequirement("1.9.0", readRequirementRange("1.9.0")!)).toBe(true);
        expect(satisfiesRequirement("1.9.1", readRequirementRange("1.9.0")!)).toBe(false);
        expect(satisfiesRequirement("1.9.4", readRequirementRange("1.9")!)).toBe(true);
        expect(satisfiesRequirement("1.10.0", readRequirementRange("1.9")!)).toBe(false);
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

describe("exceedsRequirement()", () => {
    /**
     * A version is past a range only when it is newer than every version in it.
     *
     * exceedsRequirement("1.8.3", "1.7.x");  // -> true
     */
    it("should be true only for a version newer than the whole range", () => {
        expect(exceedsRequirement("1.8.3", "1.7.x")).toBe(true);
        expect(exceedsRequirement("1.8.3", "1.8.2")).toBe(true);
        expect(exceedsRequirement("1.8.3", ">=1.9.0")).toBe(false);
        expect(exceedsRequirement("1.8.3", "^1.8.0")).toBe(false);
    });
});

describe("requirementsSchema", () => {
    /**
     * The `requires` block keeps every range as written, and refuses one that is not a range with a
     * message that says what a bare version means.
     */
    it("should keep ranges as written and refuse a bad one", () => {
        expect(requirementsSchema.parse({ sous: "1.8.0", plugins: { x: "2.0.0", y: "^1.0.0" } })).toEqual({
            sous: "1.8.0",
            plugins: { x: "2.0.0", y: "^1.0.0" },
        });

        const refused = requirementsSchema.safeParse({ sous: "later" });

        expect(refused.success).toBe(false);
        expect(refused.error?.issues[0]?.message).toBe(
            "must be a semantic version range, such as '>=1.8.0' or '^1.8.0' (a bare version, such as '1.8.0', means exactly that version)",
        );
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
