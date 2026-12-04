import { describe, expect, it } from "vitest";
import type { Lockfile } from "@sous-io/sous-plugin-formats/types";
import { plainSubscriptionKey } from "../lock/reachable.js";
import { replacedByProject } from "./fetch-contributor.js";

const HASH = `sha256-${"c".repeat(64)}` as const;
const lockfile: Lockfile = {
    formatVersion: 1,
    repos: { acme: { url: "https://github.com/acme/r" }, "sous-recipes": { url: "https://github.com/sous-io/sous-recipes" } },
    recipes: {
        "tooling/review-helpers": { repo: "acme", version: "1.0.0", hash: HASH, requestedBy: ["project"], kind: "subscribes" },
        "core/sous-skills": { repo: "sous-recipes", version: "1.1.8", hash: HASH, requestedBy: ["project"], kind: "subscribes" },
        "workflow/tasks": { repo: "acme", version: "1.0.0", hash: HASH, requestedBy: ["project"], kind: "subscribes" },
    },
};

describe("replacedByProject()", () => {
    /**
     * replacedByProject should list each locked recipe in force that a project recipe of the same
     * key replaces, with the notice a build prints, and mark one held only by `core` as quiet.
     *
     * projectRecipes: ["tooling/review-helpers", "core/sous-skills"]
     * // -> tooling/review-helpers (a notice), core/sous-skills (quiet)
     */
    it("should list replaced recipes, quietly for core", () => {
        const replaced = replacedByProject({
            lockfile,
            reached: ["core/sous-skills", "tooling/review-helpers", "workflow/tasks"],
            projectRecipes: ["tooling/review-helpers", "core/sous-skills"],
            subscriptions: { tooling: {}, core: { range: "1.1.8", addedBy: "sous" }, workflow: {} },
            keyOf: plainSubscriptionKey,
        });

        expect(replaced).toEqual([
            { key: "core/sous-skills", repo: "sous-recipes", subscriptions: ["core"], quiet: true, message: expect.stringContaining("core/sous-skills") },
            {
                key: "tooling/review-helpers",
                repo: "acme",
                subscriptions: ["tooling"],
                quiet: false,
                message: "Skipped the subscribed acme:tooling/review-helpers: this project's own recipe project:tooling/review-helpers is used instead.",
            },
        ]);
    });
});
