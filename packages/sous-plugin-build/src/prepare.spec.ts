import { describe, expect, it } from "vitest";
import type { RecipesLock } from "@sous-io/sous-plugin-recipes/types";
import { projectHoldsMatch } from "./prepare.js";

type Lockfile = ReturnType<RecipesLock["read"]>;

const HASH = `sha256-${"d".repeat(64)}` as const;
const holder = "tooling/review-helpers";
const request = (range?: string) => ({
    ref: { kind: "recipe" as const, name: "tasks", namespace: { kind: "namespace" as const, name: "workflow" }, ...(range === undefined ? {} : { range }) },
    requestedBy: holder,
    kind: "subscribes" as const,
});
const lockfile = (requestedBy: string[]): Lockfile => ({
    formatVersion: 1,
    repos: { acme: { url: "https://github.com/acme/r" } },
    recipes: { "workflow/tasks": { repo: "acme", version: "1.2.0", hash: HASH, requestedBy, kind: "subscribes" } },
});

describe("projectHoldsMatch()", () => {
    /**
     * projectHoldsMatch should be true when the lockfile pins each request for its project recipe,
     * within its range.
     *
     * workflow/tasks 1.2.0 held by tooling/review-helpers, asked for ^1 // -> true
     */
    it("should be true when every request is pinned for its project recipe", () => {
        expect(projectHoldsMatch([request("^1.0.0")], lockfile([holder]))).toBe(true);
        expect(projectHoldsMatch([], lockfile(["project"]))).toBe(true);
    });

    /**
     * projectHoldsMatch should be false for a request not pinned, or pinned outside its range.
     *
     * nothing held for tooling/review-helpers // -> false; asked for ^2 // -> false
     */
    it("should be false for a request the lockfile does not satisfy", () => {
        expect(projectHoldsMatch([request()], lockfile(["project"]))).toBe(false);
        expect(projectHoldsMatch([request("^2.0.0")], lockfile([holder]))).toBe(false);
    });

    /**
     * projectHoldsMatch should be false when the lockfile still pins something for a project
     * recipe that no longer asks for it, so the next build drops it.
     *
     * no requests; workflow/tasks held by tooling/review-helpers // -> false
     */
    it("should be false for a hold no project recipe asks for any more", () => {
        expect(projectHoldsMatch([], lockfile([holder]))).toBe(false);
    });
});
