/**
 * Building the config of a project whose machine-written files are in a newer format version than
 * this Sous reads: a newer links map or a newer lockfile stops the build, naming the file, and
 * neither file is changed. A build that stops while the config is built compiles, and so prunes,
 * nothing.
 */

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NeedsNewerSousError, type JsonObject } from "@sous-io/sous-plugin-api";
import { cleanTemp, fakeHost, fakeUrl, hashOf, indexFile, startEngine, tempDir, writeLockfile, writeRecipe, type FakeHostCalls, type FakeRepo } from "./helpers.js";

const URL = fakeUrl("acme", "recipes");
const IDENTITY = "fake.test/acme/recipes";

let home: string;
let root: string;
let repo: FakeRepo;
let calls: FakeHostCalls;

/** The config the user's files would give: one subscription, workflow/alpha. */
function config(): JsonObject {
    return { repos: { acme: { url: URL }, "the-pantry": { enabled: false } }, subscriptions: { core: { enabled: false }, "workflow/alpha": {} } };
}

beforeEach(() => {
    home = tempDir();
    root = tempDir();

    const source = writeRecipe(path.join(tempDir(), "alpha"), { namespace: "workflow", name: "alpha", version: "1.0.0" }, { "skills/alpha/SKILL.md": "# alpha\n" });

    repo = { url: URL, index: indexFile("acme", { "workflow/alpha": { versions: { "1.0.0": { hash: hashOf(source) } } } }), trees: { "recipes/workflow/alpha@workflow/alpha@1.0.0": source } };
    calls = { reads: [], fetches: [] };
    writeLockfile(
        { root, sousDir: path.join(root, ".sous"), configPath: undefined, confDir: "" },
        {
            formatVersion: 1,
            repos: { acme: { url: URL, identity: IDENTITY } },
            recipes: { "workflow/alpha": { repo: "acme", version: "1.0.0", hash: hashOf(source), requestedBy: ["project"], kind: "subscribes" } },
        },
    );
});

afterEach(() => cleanTemp());

describe("building the config with a machine-written file in a newer format version", () => {
    /**
     * A project links map in a newer format version stops the config build with
     * `NeedsNewerSousError` naming the file, and the map is left as it was.
     *
     * .sous/sous.links.json: { "formatVersion": 99, ... }
     * // the build stops: "The file <root>/.sous/sous.links.json is written in Links Map Format Version 99, ..."
     */
    it("should stop at a links map in a newer format version, naming it", async () => {
        const file = path.join(root, ".sous", "sous.links.json");
        const newer = `${JSON.stringify({ formatVersion: 99, links: {} })}\n`;

        fs.writeFileSync(file, newer, "utf8");

        const started = startEngine({ root, home, data: config, hosts: [fakeHost([repo], calls)] });

        await expect(started).rejects.toThrow(NeedsNewerSousError);
        await expect(startEngine({ root, home, data: config, hosts: [fakeHost([repo], calls)] })).rejects.toThrow(file);
        expect(fs.readFileSync(file, "utf8")).toBe(newer);
    });

    /**
     * A lockfile in a newer format version stops the config build with `NeedsNewerSousError`
     * naming the file, rather than building with no recipes active (which would remove every
     * recipe's output), and the lockfile is left as it was.
     *
     * .sous/sous.lock.json: { "formatVersion": 99, ... }
     * // the build stops: "The file <root>/.sous/sous.lock.json is written in Lockfile Format Version 99, ..."
     */
    it("should stop at a lockfile in a newer format version, naming it, before any recipe output is removed", async () => {
        const file = path.join(root, ".sous", "sous.lock.json");
        const newer = `${JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), formatVersion: 99 })}\n`;

        fs.writeFileSync(file, newer, "utf8");

        await expect(startEngine({ root, home, data: config, hosts: [fakeHost([repo], calls)] })).rejects.toThrow(NeedsNewerSousError);
        expect(fs.readFileSync(file, "utf8")).toBe(newer);
        expect(calls.fetches).toEqual([]);
    });
});
