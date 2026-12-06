/**
 * `recipes.index-cache` reads the repositories trusted by the config it was got from (#347).
 *
 * `subscription add` trusts a repository the user agreed to only in a "what if" config, and writes
 * the trust with the subscription once everything has passed. The index cache of that config must
 * read the repository; the index cache of the real config must still refuse it.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanTemp, fakeHost, fakeUrl, indexFile, startEngine, tempDir, type FakeRepo } from "./helpers.js";

const TRUSTED_URL = fakeUrl("acme", "recipes");
const NEW_URL = fakeUrl("vendor", "recipes");

let home: string;
let root: string;
let trusted: FakeRepo;
let added: FakeRepo;

beforeEach(() => {
    home = tempDir();
    root = tempDir();
    trusted = { url: TRUSTED_URL, index: indexFile("acme", {}, ["workflow"]), trees: {} };
    added = { url: NEW_URL, index: indexFile("vendor", {}, ["tools"]), trees: {} };
});

afterEach(() => cleanTemp());

describe("recipes.index-cache in a what-if config", () => {
    it("should read a repository only the what-if config trusts, and keep refusing it in the real config", async () => {
        const { engine } = await startEngine({
            root,
            home,
            data: () => ({ repos: { acme: { url: TRUSTED_URL }, "the-pantry": { enabled: false } }, subscriptions: { core: { enabled: false } } }),
            hosts: [fakeHost([trusted, added])],
        });
        const whatIf = await engine.buildConfig({
            extraContributors: [
                {
                    id: "test/pending-trust",
                    contribute: (config) => {
                        config.atPath(["repos", "vendor"]).set({ url: NEW_URL });
                    },
                },
            ],
        });

        const read = await whatIf.services.get("recipes.index-cache").get("vendor");

        expect(read.index.name).toBe("vendor");
        expect((await whatIf.services.get("recipes.index-cache").getAll()).indexes.map((index) => index.repo).sort()).toEqual(["acme", "vendor"]);
        await expect(engine.config.services.get("recipes.index-cache").get("vendor")).rejects.toThrow(/does not trust a repository named 'vendor'/);
    });
});
