/**
 * A client builds the index of a repository that publishes through its tags alone with the same code
 * a release builds its index with, so the two must agree for the same repository; and it must do so
 * quickly. Both are checked against real git repositories built in temporary directories, read
 * through a `file://` URL, with the real plugins release uses.
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEngine, type Engine } from "@sous-io/sous-lib-core";
import { BufferedReporter, definePlugin, IntentOutputs, jsonSchema, type Context } from "@sous-io/sous-plugin-api";
import formatsPlugin, { hashDirectorySync } from "@sous-io/sous-plugin-formats";
import type { IndexFile } from "@sous-io/sous-plugin-formats/types";
import gitPlugin from "@sous-io/sous-plugin-git";
import hostPlugin from "@sous-io/sous-plugin-host";
import refsPlugin from "@sous-io/sous-plugin-refs";
import variablesPlugin from "@sous-io/sous-plugin-variables";
import { gitTagSource } from "@sous-io/sous-lib-repository-hosts";
import { PublishedData, publishedToolsFrom, TagsIndexBuilder } from "@sous-io/sous-plugin-recipes";
import type { RepositoryHostContext, RepositoryHostEntity } from "@sous-io/sous-plugin-recipes/types";
import { authoringPlugin } from "../src/index.js";
import { buildIndex } from "../src/release/index-builder.js";
import { RepoGit } from "../src/shared/git.js";
import { validateRepo } from "../src/shared/repository.js";
import { toolsFrom } from "../src/tools.js";
import { commitAll, git, initRepo, makeTmpDir, writeFile, type TmpDir } from "./support/git-repo.js";
import packageJson from "../package.json" with { type: "json" };

let tmp: TmpDir;
let repo: string;

beforeEach(() => {
    tmp = makeTmpDir("sous-tags-index-");
    repo = path.join(tmp.path, "repo");
    fs.mkdirSync(repo);
    initRepo(repo);
});

afterEach(() => {
    tmp.cleanup();
});

/** What the test intent is asked to do. */
interface IndexesInput {
    readonly directory: string;
    /** `release`: the index a release would write from scratch; `tags`: the one a client builds from tags. */
    readonly from: "release" | "tags";
    /** Where the client keeps what it read from tags. */
    readonly cache?: string;
}

/** A host reading the repository through its `file://` URL, as the local host plugin does. */
function fileHost(directory: string): RepositoryHostEntity {
    return {
        id: "test-file",
        features: ["fetch"],
        readLocation: () => [],
        formatLocator: () => "",
        matches: () => true,
        canonicalize: () => ({ host: "localhost", owner: path.dirname(directory), name: path.basename(directory), httpsUrl: directory, sshUrl: pathToFileURL(directory).href }),
        readStrategies: [],
        fetchRecipeTree: async () => {},
        tags: gitTagSource({ urls: (repository) => [repository.sshUrl] }),
    } as unknown as RepositoryHostEntity;
}

/**
 * sous-plugin-recipes, stood in: it defines the `repository-host` kind and provides its real
 * `recipes.published` service. A test intent builds either index with the context an intent gets.
 */
const recipesStandIn = definePlugin({
    name: "@sous-io/sous-plugin-recipes",
    version: packageJson.version,
    register(sous) {
        if (!sous.entities.kinds().includes("repository-host")) {
            sous.entities.define("repository-host", { "~standard": { version: 1, vendor: "test", validate: (value: unknown) => ({ value }) } });
        }

        sous.services.add("recipes.published", (_config, ctx) => new PublishedData(publishedToolsFrom(ctx, (reporter) => ({ ...ctx, reporter: reporter ?? sous.reporter }))), {
            lifetime: "config",
        });

        sous.intents.add({
            intent: "test.indexes",
            input: jsonSchema<IndexesInput>({ type: "object", properties: { directory: { type: "string" }, from: { type: "string" }, cache: { type: "string" } }, required: ["directory", "from"] }),
            handle: async (input, ctx) => {
                const started = performance.now();
                const index = input.from === "release" ? await releaseIndex(ctx, input.directory) : await tagsIndex(ctx, input.directory, input.cache!);

                return IntentOutputs.of({ index, elapsedMs: performance.now() - started });
            },
        });
    },
});

/** The index a release writes for the repository, regenerated from scratch (no committed index). */
async function releaseIndex(ctx: Context, directory: string): Promise<IndexFile> {
    const tools = toolsFrom(ctx);
    const validation = await validateRepo(tools, directory);
    const settling = await tools.published.settle(validation);
    const built = await buildIndex(tools, new RepoGit(tools.git, directory), { validation, sousVersion: "test", settled: settling.settled });

    expect(built.problems.filter((problem) => problem.level === "error")).toEqual([]);

    return built.index;
}

/** The index a client builds from the repository's tags. */
async function tagsIndex(ctx: Context, directory: string, cache: string): Promise<IndexFile> {
    const context = { ...ctx, reporter: ctx.reporter } as unknown as RepositoryHostContext;
    const host = fileHost(directory);
    const builder = new TagsIndexBuilder({ directory: cache, tools: () => publishedToolsFrom(ctx, () => context), generator: () => "1.0.0" });
    const built = await builder.build({ identity: `localhost${directory}`, fallbackName: path.basename(directory), host, repository: host.canonicalize(directory), context });

    expect(built.complete).toBe(true);

    return built.index;
}

/** sous-plugin-config-files and sous-plugin-init, stood in: release never reaches them. */
const configFilesStandIn = definePlugin({ name: "@sous-io/sous-plugin-config-files", version: packageJson.version, register() {} });
const initStandIn = definePlugin({ name: "@sous-io/sous-plugin-init", version: packageJson.version, register() {} });

/** An engine with the real plugins release uses. */
let reporter: BufferedReporter;

async function engineFor(): Promise<Engine> {
    reporter = new BufferedReporter();

    const engine = createEngine({
        builtIns: [hostPlugin, gitPlugin, refsPlugin, formatsPlugin, variablesPlugin, recipesStandIn, configFilesStandIn, initStandIn, authoringPlugin],
        reporter,
        env: { HOME: tmp.path, SOUS_HOME: path.join(tmp.path, ".sous-home"), PATH: process.env.PATH },
        app: { name: "sous", version: "1.0.0-test" },
    });

    await engine.buildConfig();

    return engine;
}

/** Runs the test intent. */
async function indexes(engine: Engine, input: IndexesInput): Promise<{ index: IndexFile; elapsedMs: number }> {
    return (await engine.handle.submit({ intent: "test.indexes", input })).toPlain() as { index: IndexFile; elapsedMs: number };
}

/** An index without what only says when and by what it was written. */
function facts(index: IndexFile): Omit<IndexFile, "generatedAt" | "generator"> {
    const { generatedAt: _at, generator: _by, ...rest } = index;

    return rest;
}

describe("an index built from tags", () => {
    /**
     * For the same repository, the index a client builds from tags equals the one a release writes:
     * every version with its hash, tag, release date, dependency ranges, lists and variables; the
     * recipes' paths and descriptions; the namespaces; and a retired recipe with its replacements. A
     * tag whose message carries `Sous-Hash` and a tag made by hand (none) give the same hash.
     */
    it("should equal the index a release writes for the same repository", { timeout: 60_000 }, async () => {
        writeFile(repo, "sous.repo.yaml", "formatVersion: 1\nname: test-repo\nnamespaces:\n  core:\n    description: The core.\n  tools: {}\nrecipes:\n  - recipes/core/user\n  - recipes/core/base\n  - recipes/tools/x\n");
        writeFile(repo, "recipes/core/user/sous.recipe.yaml", "formatVersion: 1\nnamespace: core\nname: user\nversion: 1.0.0\ndescription: Uses base.\ndepends:\n  - core/base@^2\n");
        writeFile(repo, "recipes/core/user/skills/user.md", "user\n");
        writeFile(repo, "recipes/core/base/sous.recipe.yaml", "formatVersion: 1\nnamespace: core\nname: base\nversion: 2.0.0\nvariables:\n  - name: baseLevel\n    prompt: How deep should the base go?\n    description: How deep the base goes.\n    type: string\n    example: low\n");
        writeFile(repo, "recipes/core/base/skills/base.md", "base\n");
        writeFile(repo, "recipes/tools/x/sous.recipe.yaml", "formatVersion: 1\nnamespace: tools\nname: x\nversion: 0.1.0\nsubscribes:\n  - core\n");
        writeFile(repo, "recipes/tools/x/skills/x.md", "x\n");
        commitAll(repo, "three recipes");

        const engine = await engineFor();
        const release = async (extra: Record<string, unknown> = {}) => {
            try {
                return (await engine.handle.submit({ intent: "repo.release", input: { directory: repo, yes: true, ...extra } })).toPlain() as { tagged: string[] };
            } catch (error) {
                throw new Error(`${String(error)}\n${JSON.stringify(reporter.at("error"))}`);
            }
        };

        expect((await release()).tagged).toEqual(["core/base@2.0.0", "core/user@1.0.0", "tools/x@0.1.0"]);

        writeFile(repo, "recipes/core/base/skills/base.md", "edited\n");
        commitAll(repo, "edit base");
        expect((await release({ bump: "minor" })).tagged).toEqual(["core/base@2.1.0"]);

        // Retire tools/x in favour of core/user, publishing a new core/user with it.
        writeFile(repo, "sous.repo.yaml", "formatVersion: 1\nname: test-repo\nnamespaces:\n  core:\n    description: The core.\n  tools: {}\nrecipes:\n  - recipes/core/user\n  - recipes/core/base\nretired:\n  tools/x:\n    replacements:\n      - core/user\n");
        fs.rmSync(path.join(repo, "recipes", "tools"), { recursive: true });
        writeFile(repo, "recipes/core/user/skills/user.md", "user, edited\n");
        commitAll(repo, "retire tools/x");
        expect((await release()).tagged).toEqual(["core/user@1.0.1"]);

        // An unreleased version's description shows in both, as the repository says it now.
        writeFile(repo, "recipes/core/base/sous.recipe.yaml", fs.readFileSync(path.join(repo, "recipes/core/base/sous.recipe.yaml"), "utf8").replace("version: 2.1.0\n", "version: 2.2.0\ndescription: The base, described.\n"));
        commitAll(repo, "describe base");

        // One tag carries its hash, as a release that writes it would; the rest were made without.
        const released = JSON.parse(fs.readFileSync(path.join(repo, "sous.index.json"), "utf8")) as IndexFile;
        const baseHash = released.recipes["core/base"]!.versions["2.0.0"]!.hash;

        git(repo, "tag", "--force", "--annotate", "core/base@2.0.0", "--message", `Release core/base@2.0.0\n\nSous-Hash: ${baseHash}`, "core/base@2.0.0^{commit}");

        const fromRelease = (await indexes(engine, { directory: repo, from: "release" })).index;
        const fromTags = (await indexes(engine, { directory: repo, from: "tags", cache: path.join(tmp.path, "tags-cache") })).index;

        expect(Object.keys(fromRelease.recipes).sort()).toEqual(["core/base", "core/user"]);
        expect(fromRelease.recipes["core/base"]!.description).toBe("The base, described.");
        expect(Object.keys(fromRelease.recipes["core/base"]!.versions)).toEqual(["2.0.0", "2.1.0"]);
        expect(Object.keys(fromRelease.retired ?? {})).toEqual(["tools/x"]);
        expect(fromRelease.retired?.["tools/x"]?.replacements).toEqual([{ key: "core/user", declared: "core/user" }]);
        expect(fromRelease.recipes["core/user"]!.versions["1.0.0"]!.dependencies).toEqual({ "core/base": { range: "^2", declared: "core/base@^2", kind: "depends" } });
        expect(facts(fromTags)).toEqual(facts(fromRelease));
    });
});

/** Builds a repository of `recipes` recipes over `commits` commits, each commit releasing `perCommit` of them with annotated tags. */
function largeRepository(recipes: number, commits: number, perCommit: number): void {
    const names = Array.from({ length: recipes }, (_, index) => `r${String(index).padStart(2, "0")}`);
    const versions = new Map(names.map((name) => [name, 0]));
    const manifest = (name: string, minor: number) =>
        `formatVersion: 1\nnamespace: bulk\nname: ${name}\nversion: 1.${minor}.0\ndescription: Recipe ${name}.\n${name === names[0] ? "" : `depends:\n  - bulk/${names[0]}@^1\n`}`;

    writeFile(repo, "sous.repo.yaml", `formatVersion: 1\nname: bulk-repo\nnamespaces:\n  bulk: {}\nrecipes:\n${names.map((name) => `  - recipes/bulk/${name}\n`).join("")}`);

    for (const name of names) {
        writeFile(repo, `recipes/bulk/${name}/sous.recipe.yaml`, manifest(name, 0));
        writeFile(repo, `recipes/bulk/${name}/skills/${name}.md`, `${name} 0\n`);
    }

    for (let commit = 0; commit < commits; commit += 1) {
        const releasing = Array.from({ length: perCommit }, (_, offset) => names[(commit * perCommit + offset) % recipes]!);

        for (const name of releasing) {
            const minor = versions.get(name)! + 1;

            versions.set(name, minor);
            writeFile(repo, `recipes/bulk/${name}/sous.recipe.yaml`, manifest(name, minor));
            writeFile(repo, `recipes/bulk/${name}/skills/${name}.md`, `${name} ${minor}\n`);
        }

        commitAll(repo, `release ${commit}`);

        for (const name of releasing) {
            const tag = `bulk/${name}@1.${versions.get(name)}.0`;

            git(repo, "tag", "--annotate", tag, "--message", `Release ${tag}\n\nSous-Hash: ${hashDirectorySync(path.join(repo, "recipes", "bulk", name))}`);
        }
    }
}

describe("reading a large repository from its tags", () => {
    /**
     * 50 recipes and 500 tags load in under 10 seconds with nothing cached, and in under 2 seconds
     * once each tag has been read (a new `ls-remote`, and nothing fetched).
     */
    it("should load 50 recipes and 500 tags in under 10 s cold and under 2 s cached", { timeout: 120_000 }, async () => {
        largeRepository(50, 50, 10);

        const engine = await engineFor();
        const cache = path.join(tmp.path, "tags-cache");
        const cold = await indexes(engine, { directory: repo, from: "tags", cache });
        const cached = await indexes(engine, { directory: repo, from: "tags", cache });
        const versions = Object.values(cold.index.recipes).reduce((total, recipe) => total + Object.keys(recipe.versions).length, 0);

        process.stderr.write(`tags index: ${versions} versions; cold ${Math.round(cold.elapsedMs)} ms, cached ${Math.round(cached.elapsedMs)} ms\n`);

        expect(Object.keys(cold.index.recipes)).toHaveLength(50);
        expect(versions).toBe(500);
        expect(facts(cached.index)).toEqual(facts(cold.index));
        expect(cold.elapsedMs).toBeLessThan(10_000);
        expect(cached.elapsedMs).toBeLessThan(2_000);
    });
});
