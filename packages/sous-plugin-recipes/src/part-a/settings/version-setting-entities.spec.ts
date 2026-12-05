import { describe, expect, it } from "vitest";
import type { Context } from "@sous-io/sous-plugin-api";
import { parseBoolean, parseRange, splitRangeRef, versionSettingEntities } from "./version-setting-entities.js";
import { describeStored, locationFor } from "./version-settings-change.js";

describe("parseBoolean()", () => {
    /**
     * parseBoolean should read the common spellings and refuse anything else, listing them.
     *
     * parseBoolean("always-pull", "On");    // -> true
     * parseBoolean("always-pull", "maybe"); // throws "'maybe' is not a value the always-pull setting accepts."
     */
    it("should read the common spellings and refuse the rest", () => {
        expect(parseBoolean("always-pull", "On")).toBe(true);
        expect(parseBoolean("always-pull", "disabled")).toBe(false);
        expect(() => parseBoolean("always-pull", "maybe")).toThrow("'maybe' is not a value the always-pull setting accepts.");
    });
});

describe("parseRange()", () => {
    /**
     * parseRange should accept any npm range and the word `any` (stored as `*`), and refuse
     * anything else.
     *
     * parseRange("any");    // -> "*"
     * parseRange("latest"); // throws "'latest' is not a version range."
     */
    it("should accept npm ranges and any", () => {
        expect(parseRange(" ^1.2 ")).toBe("^1.2");
        expect(parseRange("ANY")).toBe("*");
        expect(parseRange(">=1.0.0 <2.0.0")).toBe(">=1.0.0 <2.0.0");
        expect(() => parseRange("latest")).toThrow("'latest' is not a version range.");
    });
});

describe("splitRangeRef()", () => {
    /**
     * splitRangeRef should split a word at its last `@` when what follows is a range.
     *
     * splitRangeRef("workflow/task-files@^1.2"); // -> { ref: "workflow/task-files", value: "^1.2" }
     * splitRangeRef("git@github.com:acme/x");    // -> undefined
     */
    it("should split ref@range words only", () => {
        expect(splitRangeRef("workflow/task-files@^1.2")).toEqual({ ref: "workflow/task-files", value: "^1.2" });
        expect(splitRangeRef("the-pantry:workflow@any")).toEqual({ ref: "the-pantry:workflow", value: "any" });
        expect(splitRangeRef("git@github.com:acme/x")).toBeUndefined();
        expect(splitRangeRef("workflow")).toBeUndefined();
        expect(splitRangeRef("@^1")).toBeUndefined();
    });
});

describe("versionSettingEntities()", () => {
    /**
     * versionSettingEntities should register always-pull, range (with its aliases), prerelease and
     * enabled.
     *
     * versionSettingEntities().map((setting) => setting.id); // -> ["always-pull", "range", "prerelease", "enabled"]
     */
    it("should register the four settings", () => {
        const settings = versionSettingEntities();

        expect(settings.map((setting) => setting.id)).toEqual(["always-pull", "range", "prerelease", "enabled"]);
        expect(settings.find((setting) => setting.id === "range")?.aliases).toEqual(["max-version", "version"]);
    });
});

describe("locationFor()", () => {
    const ctx = {
        config: {
            get: (key: string) => (key === "subscriptions" ? { workflow: { range: "^1" } } : undefined),
        },
    } as unknown as Context;

    /**
     * locationFor should write a repository's entry, a subscribed key's subscription entry, and
     * any other key's `versions` entry; and refuse what does not apply.
     *
     * locationFor(ctx, { kind: "namespace", key: "workflow" }, "alwaysPull", "always-pull"); // -> subscriptions
     * locationFor(ctx, { kind: "recipe", key: "lint/rules" }, "alwaysPull", "always-pull");  // -> versions
     */
    it("should choose where each field is written", () => {
        expect(locationFor(ctx, { kind: "repository", key: "the-pantry" }, "range", "range")).toEqual({ topKey: "repos", key: "the-pantry" });
        expect(locationFor(ctx, { kind: "namespace", key: "workflow" }, "alwaysPull", "always-pull")).toEqual({ topKey: "subscriptions", key: "workflow" });
        expect(locationFor(ctx, { kind: "recipe", key: "lint/rules" }, "alwaysPull", "always-pull")).toEqual({ topKey: "versions", key: "lint/rules" });
        expect(() => locationFor(ctx, { kind: "repository", key: "the-pantry" }, "prerelease", "prerelease")).toThrow("applies to namespaces and recipes, not to a repository");
        expect(() => locationFor(ctx, { kind: "recipe", key: "lint/rules" }, "enabled", "enabled")).toThrow("does not subscribe to 'lint/rules' directly");
    });

    /**
     * describeStored should put each stored value in words.
     *
     * describeStored("range", "*"); // -> "any version"
     */
    it("should describe stored values in words", () => {
        expect(describeStored("range", "*")).toBe("any version");
        expect(describeStored("alwaysPull", true)).toBe("always pulls");
        expect(describeStored("alwaysPull", false)).toBe("keeps its pin");
        expect(describeStored("enabled", false)).toBe("off");
        expect(describeStored("prerelease", undefined)).toBe("not set");
    });
});
