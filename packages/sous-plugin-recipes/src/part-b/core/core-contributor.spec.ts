import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanTemp, startEngine, tempDir } from "../../../test/part-b/helpers.js";
import { CORE_RECIPE_KEY, PANTRY_REPO_URL, SOUS_REPO_IDENTITY, SOUS_REPO_URL } from "../constants.js";

const VERSION = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "../../../../sous/package.json"), "utf8")).version as string;

afterEach(() => cleanTemp());

describe("recipes.core", () => {
    /**
     * The contributor should add both built-in repositories (`sous`, which publishes core, and
     * `the-pantry`, the official recipe repository), neither naming a provider, and subscribe
     * `core` at exactly the running version.
     *
     * engine.config.get("repos.sous");       // -> { url: "https://github.com/sous-io/sous", addedBy: "sous" }
     * engine.config.get("subscriptions.core"); // -> { range: "1.2.0", addedBy: "sous" }
     */
    it("should add the sous and the-pantry repositories and the core subscription at exactly the running version", async () => {
        const { engine } = await startEngine({ root: tempDir(), home: tempDir() });

        expect(engine.config.get("repos.sous")).toEqual({ url: SOUS_REPO_URL, addedBy: "sous" });
        expect(engine.config.get("repos.the-pantry")).toEqual({ url: PANTRY_REPO_URL, addedBy: "sous" });
        expect(engine.config.get("repos.sous-recipes")).toBeUndefined();
        expect(engine.config.get("subscriptions.core")).toEqual({ range: VERSION, addedBy: "sous" });
    });

    /**
     * Building the config should copy the packaged core recipe into the store under the sous
     * repository's identity, and write a stand-in index for it marked `seeded`.
     *
     * <home>/cache/github.com/sous-io/sous/core/sous-skills/<version>/sous.recipe.yaml
     * <home>/cache/_indexes/github.com/sous-io/sous.json
     */
    it("should seed the store with the packaged recipe while the config is built", async () => {
        const home = tempDir();

        await startEngine({ root: tempDir(), home });

        expect(fs.existsSync(path.join(home, "cache", ...SOUS_REPO_IDENTITY.split("/"), "core", "sous-skills", VERSION, "sous.recipe.yaml"))).toBe(true);

        const index = JSON.parse(fs.readFileSync(path.join(home, "cache", "_indexes", "github.com", "sous-io", "sous.json"), "utf8"));

        expect(index.recipes[CORE_RECIPE_KEY].versions[VERSION].seeded).toBe(true);
    });

    /**
     * Switching the official recipe repository off should leave the core subscription in place:
     * core comes from `sous`, which cannot be switched off.
     *
     * { "repos": { "the-pantry": { "enabled": false } } }
     * // -> subscriptions.core is still { range: <version>, addedBy: "sous" }
     */
    it("should keep the core subscription when the project switches the-pantry off", async () => {
        const { engine } = await startEngine({ root: tempDir(), home: tempDir(), data: () => ({ repos: { "the-pantry": { enabled: false } } }) });

        expect(engine.config.get("repos.the-pantry")).toMatchObject({ enabled: false, url: PANTRY_REPO_URL });
        expect(engine.config.get("subscriptions.core")).toEqual({ range: VERSION, addedBy: "sous" });
    });

    /**
     * The project's entries should merge over the built-in ones field by field: a mirror URL for
     * the-pantry replaces the URL and gains no provider, and `enabled: false` on core keeps the
     * built-in range beside it.
     *
     * { "repos": { "the-pantry": { "url": "https://github.com/acme/mirror" } }, "subscriptions": { "core": { "enabled": false } } }
     * // -> repos.the-pantry: { url: "https://github.com/acme/mirror", addedBy: "sous" }
     */
    it("should let the project's own fields win, field by field", async () => {
        const { engine } = await startEngine({
            root: tempDir(),
            home: tempDir(),
            data: () => ({ repos: { "the-pantry": { url: "https://github.com/acme/mirror" } }, subscriptions: { core: { enabled: false } } }),
        });

        expect(engine.config.get("repos.the-pantry")).toEqual({ url: "https://github.com/acme/mirror", addedBy: "sous" });
        expect(engine.config.get("subscriptions.core")).toEqual({ range: VERSION, addedBy: "sous", enabled: false });
    });
});
