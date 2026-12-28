/**
 * A release against the real plugins authoring depends on (host, git, refs, formats, variables),
 * with only sous-plugin-recipes stood in: the stand-ins in `support/` must not hide a difference from the
 * real owners.
 */

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEngine } from "@sous-io/sous-lib-core";
import { BufferedReporter, definePlugin } from "@sous-io/sous-plugin-api";
import type { IndexFile } from "@sous-io/sous-plugin-formats/types";
import formatsPlugin from "@sous-io/sous-plugin-formats";
import gitPlugin from "@sous-io/sous-plugin-git";
import hostPlugin from "@sous-io/sous-plugin-host";
import refsPlugin from "@sous-io/sous-plugin-refs";
import variablesPlugin from "@sous-io/sous-plugin-variables";
import { PublishedData, publishedToolsFrom, RecipeFinder } from "@sous-io/sous-plugin-recipes";
import { authoringPlugin } from "../src/index.js";
import { commitAll, git, initRepo, makeTmpDir, writeFile, type TmpDir } from "./support/git-repo.js";
import packageJson from "../package.json" with { type: "json" };

let tmp: TmpDir;
let repo: string;

beforeEach(() => {
    tmp = makeTmpDir("sous-authoring-real-");
    repo = tmp.path;
    initRepo(repo);
});

afterEach(() => {
    tmp.cleanup();
});

/**
 * sous-plugin-recipes, stood in: it defines the `repository-host` kind, and provides its real
 * `recipes.published` and `recipes.finder` services.
 */
const recipesStandIn = definePlugin({
    name: "@sous-io/sous-plugin-recipes",
    version: packageJson.version,
    register(sous) {
        if (!sous.entities.kinds().includes("repository-host")) {
            sous.entities.define("repository-host", { "~standard": { version: 1, vendor: "test", validate: (value: unknown) => ({ value }) } });
        }

        sous.services.add(
            "recipes.finder",
            () =>
                new RecipeFinder({
                    manifests: sous.services.get("formats.manifests"),
                    recipeManifest: sous.services.get("formats.recipe-manifest"),
                    namespaceManifest: sous.services.get("formats.namespace-manifest"),
                    globs: sous.services.get("host.globs"),
                }),
            { lifetime: "singleton" },
        );
        sous.services.add("recipes.published", (_config, ctx) => new PublishedData(publishedToolsFrom(ctx, (reporter) => ({ ...ctx, reporter: reporter ?? sous.reporter }))), {
            lifetime: "config",
        });
    },
});

/** sous-plugin-config-files and sous-plugin-init, stood in: release never reaches them. */
const configFilesStandIn = definePlugin({ name: "@sous-io/sous-plugin-config-files", version: packageJson.version, register() {} });
const initStandIn = definePlugin({ name: "@sous-io/sous-plugin-init", version: packageJson.version, register() {} });

describe("sous-plugin-authoring with the real plugins", () => {
    /** Validation, the plan, the bump, the dependency-first tags and the resolved index, end to end. */
    it("should release a repository with a sibling dependency", async () => {
        writeFile(repo, "sous.repo.yaml", "formatVersion: 1\nname: test-repo\nindex: sous.index.json\nnamespaces:\n  core: {}\nrecipes:\n  - recipes/core/user\n  - recipes/core/base\n");
        writeFile(repo, "recipes/core/user/sous.recipe.yaml", "formatVersion: 1\nnamespace: core\nname: user\nversion: 1.0.0\ndepends:\n  - core/base@^2\n");
        writeFile(repo, "recipes/core/user/skills/user.md", "user\n");
        writeFile(repo, "recipes/core/base/sous.recipe.yaml", "formatVersion: 1\nnamespace: core\nname: base\nversion: 2.0.0\n");
        writeFile(repo, "recipes/core/base/skills/base.md", "base\n");
        commitAll(repo, "two recipes");

        const engine = createEngine({
            builtIns: [hostPlugin, gitPlugin, refsPlugin, formatsPlugin, variablesPlugin, recipesStandIn, configFilesStandIn, initStandIn, authoringPlugin],
            reporter: new BufferedReporter(),
            env: { HOME: tmp.path, SOUS_HOME: path.join(tmp.path, ".sous-home"), PATH: process.env.PATH },
            app: { name: "sous", version: "1.0.0-test" },
        });

        await engine.buildConfig();

        const first = (await engine.handle.submit({ intent: "repo.release", input: { directory: repo, yes: true } })).toPlain();

        expect(first.tagged).toEqual(["core/base@2.0.0", "core/user@1.0.0"]);

        const index = JSON.parse(fs.readFileSync(path.join(repo, "sous.index.json"), "utf8")) as IndexFile;

        expect(index.recipes["core/user"]!.versions["1.0.0"]!.dependencies).toEqual({
            "core/base": { range: "^2", declared: "core/base@^2", kind: "depends" },
        });

        writeFile(repo, "recipes/core/base/skills/base.md", "edited\n");
        commitAll(repo, "edit base");

        const second = (await engine.handle.submit({ intent: "repo.release", input: { directory: repo, yes: true, bump: "minor" } })).toPlain();

        expect(second.tagged).toEqual(["core/base@2.1.0"]);
        expect(git(repo, "status", "--porcelain")).toBe("");

        const check = (await engine.handle.submit({ intent: "repo.release", input: { directory: repo, check: true } })).toPlain();

        expect(check.indexChanged).toBe(false);
    });

    /**
     * A release by this Sous keeps what a newer Sous wrote into the committed index: a key at the
     * top level, a key in a published version, and a published version this Sous cannot read.
     */
    it("should keep what this Sous does not know in the index it rewrites", async () => {
        writeFile(repo, "sous.repo.yaml", "formatVersion: 1\nname: test-repo\nindex: sous.index.json\nnamespaces:\n  core: {}\nrecipes:\n  - recipes/core/base\n");
        writeFile(repo, "recipes/core/base/sous.recipe.yaml", "formatVersion: 1\nnamespace: core\nname: base\nversion: 2.0.0\n");
        writeFile(repo, "recipes/core/base/skills/base.md", "base\n");
        commitAll(repo, "one recipe");

        const engine = createEngine({
            builtIns: [hostPlugin, gitPlugin, refsPlugin, formatsPlugin, variablesPlugin, recipesStandIn, configFilesStandIn, initStandIn, authoringPlugin],
            reporter: new BufferedReporter(),
            env: { HOME: tmp.path, SOUS_HOME: path.join(tmp.path, ".sous-home"), PATH: process.env.PATH },
            app: { name: "sous", version: "1.0.0-test" },
        });

        await engine.buildConfig();
        await engine.handle.submit({ intent: "repo.release", input: { directory: repo, yes: true } });

        const indexPath = path.join(repo, "sous.index.json");
        const newer = JSON.parse(fs.readFileSync(indexPath, "utf8")) as Record<string, any>;
        const versions = newer.recipes["core/base"].versions;

        newer.laterTopLevel = { any: "thing" };
        versions["2.0.0"].laterField = [1, 2];
        versions["1.9.0"] = { ...versions["2.0.0"], tag: "core/base@1.9.0", prerelease: "a later kind of flag" };
        fs.writeFileSync(indexPath, `${JSON.stringify(newer, null, 2)}\n`, "utf8");
        writeFile(repo, "recipes/core/base/skills/base.md", "edited\n");
        commitAll(repo, "a newer Sous wrote the index; edit base");

        const second = (await engine.handle.submit({ intent: "repo.release", input: { directory: repo, yes: true, bump: "minor" } })).toPlain();
        const written = JSON.parse(fs.readFileSync(indexPath, "utf8")) as Record<string, any>;

        expect(second.tagged).toEqual(["core/base@2.1.0"]);
        expect(written.laterTopLevel).toEqual({ any: "thing" });
        expect(written.recipes["core/base"].versions["2.0.0"].laterField).toEqual([1, 2]);
        expect(written.recipes["core/base"].versions["1.9.0"]).toEqual(versions["1.9.0"]);
        expect(Object.keys(written.recipes["core/base"].versions).sort()).toEqual(["1.9.0", "2.0.0", "2.1.0"]);
    });

    /**
     * A key this Sous does not know in a recipe the release publishes is listed once, as a release
     * problem: reporting what was left out after the command does not say it again.
     *
     * // warning: core/base: the key "laterKey" is not known to this version of Sous (1.0.0-test). ...
     */
    it("should list an unknown recipe manifest key once", async () => {
        writeFile(repo, "sous.repo.yaml", "formatVersion: 1\nname: test-repo\nindex: sous.index.json\nnamespaces:\n  core: {}\nrecipes:\n  - recipes/core/base\n");
        writeFile(repo, "recipes/core/base/sous.recipe.yaml", "formatVersion: 1\nnamespace: core\nname: base\nversion: 2.0.0\nlaterKey: true\n");
        writeFile(repo, "recipes/core/base/skills/base.md", "base\n");
        commitAll(repo, "one recipe");

        const reporter = new BufferedReporter();
        const engine = createEngine({
            builtIns: [hostPlugin, gitPlugin, refsPlugin, formatsPlugin, variablesPlugin, recipesStandIn, configFilesStandIn, initStandIn, authoringPlugin],
            reporter,
            env: { HOME: tmp.path, SOUS_HOME: path.join(tmp.path, ".sous-home"), PATH: process.env.PATH },
            app: { name: "sous", version: "1.0.0-test" },
        });

        await engine.buildConfig();

        const result = (await engine.handle.submit({ intent: "repo.release", input: { directory: repo, yes: true } }, { reporter })).toPlain();

        expect(result.tagged).toEqual(["core/base@2.0.0"]);
        expect(reporter.messages.map((entry) => String(entry.message)).filter((line) => line.includes("laterKey"))).toEqual([
            'the key "laterKey" is not known to this version of Sous (1.0.0-test). It is a typo, or a key a newer Sous reads.',
        ]);
    });
});
