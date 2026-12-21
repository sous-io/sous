import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { IndexFile } from "@sous-io/sous-plugin-formats/types";
import { commitAll, git, initRepo, makeTmpDir, writeFile, type TmpDir } from "../../test/support/git-repo.js";
import { realGit, testTools } from "../../test/support/standins.js";
import { RepoGit } from "../shared/git.js";
import { errorsIn, warningsIn } from "../shared/problems.js";
import { validateRepo as validate } from "../shared/repository.js";
import { buildIndex as build_, indexFilePath, readIndexFile as readIndex, type BuildIndexOptions } from "./index-builder.js";

const tools = testTools();
const validateRepo = (dir: string) => validate(tools, dir);
const readIndexFile = (dir: string) => readIndex(tools, dir);
const buildIndex = (options: BuildIndexOptions) => build_(tools, new RepoGit(realGit(), repo), options);

let tmp: TmpDir;
let repo: string;

/** The sous version recorded as the index generator in these tests. */
const GENERATOR = "1.2.3";

/**
 * Per-test timeout: each test drives a real git repository, dozens of git
 * processes, and starting a process is slow enough on Windows to pass the
 * 5 second default when the suite runs in parallel.
 */
const GIT_TIMEOUT = 30_000;

beforeEach(() => {
  tmp = makeTmpDir("sous-release-index-");
  repo = tmp.path;
  initRepo(repo);
  writeFile(
    repo,
    "sous.repo.yaml",
    "formatVersion: 1\nname: test-repo\nnamespaces:\n  core:\n    description: Core recipes.\n" +
      "recipes:\n  - recipes/core/example\n"
  );
  writeRecipe("1.0.0");
  writeFile(repo, "recipes/core/example/skills/one.md", "first\n");
  commitAll(repo, "first commit");
});

afterEach(() => {
  tmp.cleanup();
});

/** Writes the example recipe's manifest at a version. */
function writeRecipe(version: string): void {
  writeFile(
    repo,
    "recipes/core/example/sous.recipe.yaml",
    `formatVersion: 1\nnamespace: core\nname: example\nversion: ${version}\n` +
      "description: An example recipe.\n"
  );
}

/** Regenerates the index from the repository as it stands. */
async function build(existing?: IndexFile) {
  return buildIndex({
    validation: await validateRepo(repo),
    existing,
    sousVersion: GENERATOR,
    now: new Date("2026-09-10T12:00:00.000Z"),
  });
}

/** Writes the regenerated index to the repository, as `sous repo release` would. */
function saveIndex(text: string): void {
  fs.writeFileSync(indexFilePath(repo), text, "utf8");
}

describe("buildIndex()", { timeout: GIT_TIMEOUT }, () => {
  /**
   * A version with no tag is not published, and the index schema requires a tag
   * on every version entry, so the version is left out of the index and
   * reported as pending instead.
   *
   * buildIndex(...); // -> { pending: [{ version: "1.0.0", tag: "core/example@1.0.0" }] }
   */
  it("should leave an untagged version out of the index and report it as pending", async () => {
    const result = await build();

    expect(result.index.recipes).toEqual({});
    expect(result.pending).toHaveLength(1);
    expect(result.pending[0]).toMatchObject({
      key: "core/example",
      version: "1.0.0",
      tag: "core/example@1.0.0",
      path: "recipes/core/example",
    });
    expect(result.pending[0]!.hash).toMatch(/^sha256-[0-9a-f]{64}$/);
    expect(result.problems).toEqual([]);
    expect(result.stale).toBe(true);
  });

  /**
   * Once the version is tagged it becomes a published version: the index
   * records the hash of the TAGGED tree, the tag that carries it, whether it is
   * a prerelease, and when it was released.
   */
  it("should publish a tagged version, with its hash, tag and release date", async () => {
    git(repo, "tag", "--annotate", "core/example@1.0.0", "--message", "release");

    const result = await build();

    expect(result.pending).toEqual([]);
    // The first published data that records contents says which sous reads them (ADR 0052).
    expect(result.problems.map((problem) => [problem.level, problem.where])).toEqual([["warning", "sous.index.json"]]);
    const entry = result.index.recipes["core/example"]!;
    expect(entry.path).toBe("recipes/core/example");
    expect(entry.description).toBe("An example recipe.");
    expect(entry.versions["1.0.0"]).toMatchObject({
      tag: "core/example@1.0.0",
      prerelease: false,
    });
    expect(entry.versions["1.0.0"]!.releasedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  /**
   * A published version records its manifest's `requires` block unchanged, so a consumer can tell
   * without a download whether its Sous can use it. A manifest in Recipe Manifest Format Version 1
   * records no manifestFormatVersion (absent means 1), and a manifest with no `requires` records none.
   *
   * 1.0.0 (no requires) and 1.1.0 (requires sous >=1.0.0), both tagged
   * // -> 1.0.0 has neither field; 1.1.0 has requires { sous: ">=1.0.0" } and no manifestFormatVersion
   */
  it("should record a version's requirements, and its manifest format version only above 1", async () => {
    git(repo, "tag", "--annotate", "core/example@1.0.0", "--message", "release");
    writeFile(
      repo,
      "recipes/core/example/sous.recipe.yaml",
      "formatVersion: 1\nnamespace: core\nname: example\nversion: 1.1.0\n" +
        "description: An example recipe.\nrequires:\n  sous: '>=1.0.0'\n"
    );
    commitAll(repo, "second version");
    git(repo, "tag", "--annotate", "core/example@1.1.0", "--message", "release");

    const versions = (await build()).index.recipes["core/example"]!.versions;

    expect(versions["1.0.0"]!.requires).toBeUndefined();
    expect(versions["1.0.0"]!.manifestFormatVersion).toBeUndefined();
    expect(versions["1.1.0"]!.requires).toEqual({ sous: ">=1.0.0" });
    expect(versions["1.1.0"]!.manifestFormatVersion).toBeUndefined();
  });

  /**
   * Each version records what it installs, item by item, with a hash per item: a tagged version
   * rebuilt from its tag and a new version read from the working tree describe the same files the
   * same way, so an unchanged item keeps its hash. The warning about which sous reads contents is
   * given once, the first time the published data records them.
   *
   * 1.0.0 tagged with skills/hello; 1.1.0 adds skills/extra
   * // -> 1.0.0 contents [skills hello]; 1.1.0 contents [skills extra, skills hello (same hash)]
   */
  it("should record each version's contents, and warn once which sous reads them", async () => {
    const manifest = (version: string) =>
      `formatVersion: 1\nnamespace: core\nname: example\nversion: ${version}\ndescription: An example recipe.\n` +
      "contents:\n  - kind: skills\n    include:\n      - skills/**/*\n";

    writeFile(repo, "recipes/core/example/sous.recipe.yaml", manifest("1.0.0"));
    writeFile(repo, "recipes/core/example/skills/hello/SKILL.md", "# Hello\n");
    commitAll(repo, "1.0.0");
    git(repo, "tag", "--annotate", "core/example@1.0.0", "--message", "release");
    const first = await build();

    writeFile(repo, "recipes/core/example/sous.recipe.yaml", manifest("1.1.0"));
    writeFile(repo, "recipes/core/example/skills/extra/SKILL.md", "# Extra\n");
    commitAll(repo, "1.1.0");

    const second = await buildIndex({
      validation: await validateRepo(repo),
      existing: first.index,
      sousVersion: GENERATOR,
      publishing: { "core/example": "1.1.0" },
    });
    const versions = second.index.recipes["core/example"]!.versions;
    const names = (version: string) => versions[version]!.contents!.map((item) => `${item.kind}:${item.name}`);
    const hashOf = (version: string, name: string) => versions[version]!.contents!.find((item) => item.name === name)!.hash;

    expect(first.problems.filter((problem) => problem.message.includes("only sous 1.6.0"))).toHaveLength(1);
    expect(names("1.0.0")).toEqual(["skills:hello", "skills:one"]);
    expect(names("1.1.0")).toEqual(["skills:extra", "skills:hello", "skills:one"]);
    expect(hashOf("1.1.0", "hello")).toBe(hashOf("1.0.0", "hello"));
    expect(second.problems.filter((problem) => problem.message.includes("only sous 1.6.0"))).toEqual([]);
  });

  /**
   * A prerelease version is marked as one, so a range that has not opted in
   * skips it.
   */
  it("should mark a prerelease version as a prerelease", async () => {
    writeRecipe("2.0.0-beta.1");
    commitAll(repo, "prerelease");
    git(repo, "tag", "--annotate", "core/example@2.0.0-beta.1", "--message", "beta");

    const result = await build();

    expect(result.index.recipes["core/example"]!.versions["2.0.0-beta.1"]!.prerelease).toBe(
      true
    );
  });

  /**
   * Regenerating an index that is already current changes nothing, including
   * the generated-at stamp: otherwise `--check` would call every index stale the
   * moment it looked at one.
   */
  it("should report a current index as unchanged, keeping its generated-at stamp", async () => {
    git(repo, "tag", "--annotate", "core/example@1.0.0", "--message", "release");
    const first = await build();
    saveIndex(first.text);

    const second = await buildIndex({
      validation: await validateRepo(repo),
      existing: readIndexFile(repo),
      sousVersion: GENERATOR,
      now: new Date("2026-12-31T23:59:59.000Z"),
    });

    expect(second.stale).toBe(false);
    expect(second.text).toBe(first.text);
    expect(second.index.generatedAt).toBe(first.index.generatedAt);
  });

  /**
   * Editing a recipe whose current version is already published is the mistake
   * the hash exists to catch: the version must be bumped, not republished.
   */
  it("should report content that changed after its version was published", async () => {
    git(repo, "tag", "--annotate", "core/example@1.0.0", "--message", "release");
    writeFile(repo, "recipes/core/example/skills/one.md", "edited\n");
    commitAll(repo, "edit without bumping");

    const result = await build();

    expect(errorsIn(result.problems)[0]!.message).toMatch(
      /no longer match what that tag carries/
    );
  });

  /**
   * A tag whose manifest declares a different version disagrees with the
   * metadata that is the source of truth, and that is an error naming the tag.
   */
  it("should report a tag whose recipe manifest declares another version", async () => {
    // The tag names 1.1.0, but the commit it points at still declares 1.0.0.
    git(repo, "tag", "--annotate", "core/example@1.1.0", "--message", "mistagged");
    writeRecipe("1.1.0");
    commitAll(repo, "bump");

    const result = await build();

    expect(errorsIn(result.problems).map((problem) => problem.message).join("\n")).toMatch(
      /carries a manifest declaring version 1\.0\.0, not 1\.1\.0/
    );
  });

  /**
   * The version a manifest declares right now is the one a release is in the
   * middle of publishing: the index is committed first and the tag is cut on
   * that commit, so an index recording it without a tag is expected.
   */
  it("should keep the current version an index records while its tag is pending", async () => {
    const existing: IndexFile = {
      formatVersion: 1,
      name: "test-repo",
      generatedAt: "2026-01-01T00:00:00.000Z",
      generator: GENERATOR,
      namespaces: { core: {} },
      recipes: {
        "core/example": {
          path: "recipes/core/example",
          versions: {
            "1.0.0": {
              hash: `sha256-${"0".repeat(64)}`,
              tag: "core/example@1.0.0",
              prerelease: false,
            },
          },
        },
      },
    };

    const result = await build(existing);

    // A release writes the index, commits it, and tags that commit, so between
    // the two the index describes a version whose tag is about to exist. That
    // is the version the manifest declares, and only that one.
    expect(errorsIn(result.problems)).toEqual([]);
    expect(Object.keys(result.index.recipes["core/example"]!.versions)).toEqual(["1.0.0"]);
    expect(result.pending.map((entry) => entry.tag)).toEqual(["core/example@1.0.0"]);
  });

  /**
   * An OLDER version the index publishes is history, and history with no tag is
   * a published version nothing can fetch.
   */
  it("should report an older index version whose tag does not exist", async () => {
    writeRecipe("1.1.0");
    commitAll(repo, "raise the version");

    const existing: IndexFile = {
      formatVersion: 1,
      name: "test-repo",
      generatedAt: "2026-01-01T00:00:00.000Z",
      generator: GENERATOR,
      namespaces: { core: {} },
      recipes: {
        "core/example": {
          path: "recipes/core/example",
          versions: {
            "1.0.0": {
              hash: `sha256-${"0".repeat(64)}`,
              tag: "core/example@1.0.0",
              prerelease: false,
            },
          },
        },
      },
    };

    const result = await build(existing);

    expect(errorsIn(result.problems)[0]!.message).toMatch(
      /does not exist in this repository/
    );
  });

  /**
   * The tags are the backstop: deleting the index and regenerating it restores
   * the same catalog, because every tagged version is rebuilt from its tag.
   */
  it("should rebuild a lost index from the tags alone", async () => {
    git(repo, "tag", "--annotate", "core/example@1.0.0", "--message", "release");
    const first = await build();
    saveIndex(first.text);

    fs.rmSync(indexFilePath(repo));
    const rebuilt = await build();

    expect(rebuilt.index.recipes).toEqual(first.index.recipes);
  });

  /**
   * Each published version records the range each dependency may take, never
   * an exact version: the consuming project's lockfile is the only lock. A
   * sibling named with no range may take the same major as the version
   * released alongside it.
   *
   * example@1.0.0 depends [core/partials], partials released at 2.0.0
   * // -> { "core/partials": { range: "^2.0.0" } }
   */
  it("should record a sibling with no range as the same major as its release", async () => {
    writeFile(
      repo,
      "sous.repo.yaml",
      "formatVersion: 1\nname: test-repo\nnamespaces:\n  core:\n    description: Core recipes.\n" +
        "recipes:\n  - recipes/core/example\n  - recipes/core/partials\n"
    );
    writeFile(
      repo,
      "recipes/core/partials/sous.recipe.yaml",
      "formatVersion: 1\nnamespace: core\nname: partials\nversion: 2.0.0\n"
    );
    writeFile(repo, "recipes/core/partials/one.md", "partial\n");
    writeFile(
      repo,
      "recipes/core/example/sous.recipe.yaml",
      "formatVersion: 1\nnamespace: core\nname: example\nversion: 1.0.0\n" +
        "description: An example recipe.\ndepends:\n  - core/partials\n"
    );
    commitAll(repo, "add a sibling dependency");
    git(repo, "tag", "--annotate", "core/example@1.0.0", "--message", "release");
    git(repo, "tag", "--annotate", "core/partials@2.0.0", "--message", "release");

    const result = await build();

    expect(
      result.index.recipes["core/example"]!.versions["1.0.0"]!.dependencies
    ).toEqual({
      "core/partials": { range: "^2.0.0", declared: "core/partials", kind: "depends" },
    });
  });

  /**
   * A dependency in another repository carries that repository's identity,
   * which is what a consumer needs in order to add it and find the recipe; its
   * exact version belongs to that repository's own index.
   */
  it("should record a cross-repository dependency by identity", async () => {
    writeFile(
      repo,
      "recipes/core/example/sous.recipe.yaml",
      "formatVersion: 1\nnamespace: core\nname: example\nversion: 1.0.0\n" +
        "description: An example recipe.\n" +
        "depends:\n  - github://sous-io/sous-recipes/workflow/task-files@^1.1\n"
    );
    commitAll(repo, "depend on another repository");
    git(repo, "tag", "--annotate", "core/example@1.0.0", "--message", "release");

    const result = await build();

    expect(
      result.index.recipes["core/example"]!.versions["1.0.0"]!.dependencies
    ).toEqual({
      "workflow/task-files": {
        repo: "github.com/sous-io/sous-recipes",
        range: "^1.1",
        declared: "github://sous-io/sous-recipes/workflow/task-files@^1.1",
        kind: "depends",
      },
    });
  });

  /**
   * A dependency that reads more than one way is recorded as the release
   * settled it: under every key it reached, with the repository it settled on,
   * so a consumer reads the answer instead of probing. One that reads one way
   * and names a whole namespace elsewhere records nothing, because the
   * consumer reads that namespace from the other repository's own index.
   *
   * settled: { "gitlab://a/b/c/d" -> gitlab.com/a/b/c, keys ["d/x", "d/y"] }
   * // -> dependencies { "d/x": { repo, range: "*" }, "d/y": { repo, range: "*" } }
   */
  it("should record a settled dependency under every key it reached", async () => {
    writeFile(
      repo,
      "recipes/core/example/sous.recipe.yaml",
      "formatVersion: 1\nnamespace: core\nname: example\nversion: 1.0.0\n" +
        "description: An example recipe.\n" +
        "depends:\n  - gitlab://a/b/c/d\n  - github://o/r/workflow\n"
    );
    commitAll(repo, "depend on a nested group");
    git(repo, "tag", "--annotate", "core/example@1.0.0", "--message", "release");

    const settledEntry = {
      repo: "gitlab.com/a/b/c",
      range: "*",
      declared: "gitlab://a/b/c/d",
      kind: "depends",
    };
    const result = await buildIndex({
      validation: await validateRepo(repo),
      sousVersion: GENERATOR,
      now: new Date("2026-09-10T12:00:00.000Z"),
      settled: new Map([
        ["gitlab://a/b/c/d", { identity: "gitlab.com/a/b/c", keys: ["d/x", "d/y"] }],
      ]),
    });

    expect(
      result.index.recipes["core/example"]!.versions["1.0.0"]!.dependencies
    ).toEqual({
      "d/x": { ...settledEntry },
      "d/y": { ...settledEntry },
    });
    // The namespace in another repository has no key to record under, so the
    // version's own lists are what carries it to a consumer.
    expect(result.index.recipes["core/example"]!.versions["1.0.0"]!.depends).toEqual([
      "gitlab://a/b/c/d",
      "github://o/r/workflow",
    ]);
  });

  /**
   * A tag for a recipe whose folder the repository never listed at that tag
   * cannot be rebuilt: nothing says where its files are. The version is left
   * out of the index, and the release says so.
   */
  it("should leave out a tagged version whose folder the tag does not hold", async () => {
    git(repo, "tag", "--annotate", "core/retired@1.0.0", "--message", "old");

    const result = await build();

    expect(result.index.retired).toBeUndefined();
    expect(warningsIn(result.problems)[0]!.message).toMatch(
      /version 1\.0\.0 is left out of the index, because sous could not find the recipe's folder at the tag 'core\/retired@1\.0\.0'/
    );
  });
});

/** Adds `core/old` beside the example recipe, publishes both at 1.0.0, then retires `core/old`. */
async function publishThenRetireOld(retiredBlock = ""): Promise<IndexFile> {
  writeFile(
    repo,
    "sous.repo.yaml",
    "formatVersion: 1\nname: test-repo\nnamespaces:\n  core:\n    description: Core recipes.\n" +
      "recipes:\n  - recipes/core/example\n  - recipes/core/old\n"
  );
  writeFile(
    repo,
    "recipes/core/old/sous.recipe.yaml",
    "formatVersion: 1\nnamespace: core\nname: old\nversion: 1.0.0\ndescription: The old recipe.\n"
  );
  writeFile(repo, "recipes/core/old/skills/old.md", "old\n");
  commitAll(repo, "add core/old");

  const published = await buildIndex({
    validation: await validateRepo(repo),
    sousVersion: GENERATOR,
    now: new Date("2026-09-10T12:00:00.000Z"),
    publishing: { "core/example": "1.0.0", "core/old": "1.0.0" },
  });
  saveIndex(published.text);
  commitAll(repo, "release");
  git(repo, "tag", "--annotate", "core/example@1.0.0", "--message", "release");
  git(repo, "tag", "--annotate", "core/old@1.0.0", "--message", "release");

  fs.rmSync(path.join(repo, "recipes/core/old"), { recursive: true });
  writeFile(
    repo,
    "sous.repo.yaml",
    "formatVersion: 1\nname: test-repo\nnamespaces:\n  core:\n    description: Core recipes.\n" +
      "recipes:\n  - recipes/core/example\n" +
      retiredBlock
  );
  commitAll(repo, "retire core/old");

  return published.index;
}

describe("buildIndex() and retired recipes", { timeout: GIT_TIMEOUT }, () => {
  /**
   * A recipe the repository stops listing is retired, never dropped: every
   * version it published moves to `retired`, unchanged, so a project whose
   * lockfile pins one still restores it on a fresh machine.
   *
   * recipes: [core/example]   (core/old removed, tagged core/old@1.0.0)
   * // -> retired["core/old"].versions["1.0.0"] as it was published
   */
  it("should keep every published version of a removed recipe under retired", async () => {
    const published = await publishThenRetireOld();

    const result = await buildIndex({
      validation: await validateRepo(repo),
      existing: readIndexFile(repo),
      sousVersion: GENERATOR,
      now: new Date("2026-09-11T12:00:00.000Z"),
    });

    expect(errorsIn(result.problems)).toEqual([]);
    expect(warningsIn(result.problems)).toEqual([]);
    expect(result.index.recipes["core/old"]).toBeUndefined();
    expect(result.index.retired).toEqual({
      "core/old": {
        path: "recipes/core/old",
        description: "The old recipe.",
        versions: published.recipes["core/old"]!.versions,
      },
    });
    expect(result.stale).toBe(true);
  });

  /**
   * A recipe retired before the index recorded retired recipes was dropped
   * from it. Its tags still carry every version, so the next release rebuilds
   * it from them, folder and description included.
   */
  it("should rebuild a retired recipe the index lost from its tags", async () => {
    const published = await publishThenRetireOld();

    const result = await buildIndex({
      validation: await validateRepo(repo),
      sousVersion: GENERATOR,
      now: new Date("2026-09-11T12:00:00.000Z"),
    });

    expect(errorsIn(result.problems)).toEqual([]);
    expect(result.index.retired?.["core/old"]).toMatchObject({
      path: "recipes/core/old",
      description: "The old recipe.",
      versions: { "1.0.0": { hash: published.recipes["core/old"]!.versions["1.0.0"]!.hash, tag: "core/old@1.0.0" } },
    });
  });

  /**
   * `sous.repo.yaml` may name replacements for a retired recipe: one in this
   * repository by its key, one in another repository by a locator. The index
   * records each with the repository it lives in, in the order written.
   */
  it("should record the replacements sous.repo.yaml names, in order", async () => {
    await publishThenRetireOld(
      "retired:\n  core/old:\n    replacements:\n      - core/example\n" +
        "      - github://acme/recipes/tools/widget\n"
    );

    const result = await regenerate();

    expect(errorsIn(result.problems)).toEqual([]);
    expect(result.index.retired?.["core/old"]?.replacements).toEqual([
      { key: "core/example", declared: "core/example" },
      { key: "tools/widget", repo: "github.com/acme/recipes", declared: "github://acme/recipes/tools/widget" },
    ]);
  });

  /**
   * A replacement in this repository must be a recipe it publishes, and a
   * replacement names one recipe, never a namespace.
   */
  it("should refuse a replacement this repository does not publish, or a namespace", async () => {
    await publishThenRetireOld(
      "retired:\n  core/old:\n    replacements:\n      - core/missing\n      - core\n"
    );

    const errors = errorsIn((await regenerate()).problems);

    expect(errors.map((problem) => problem.where)).toEqual([
      "sous.repo.yaml retired['core/old'].replacements[0]",
      "sous.repo.yaml retired['core/old'].replacements[1]",
    ]);
    expect(errors[0]!.message).toMatch(/names a recipe this repository does not publish/);
    expect(errors[1]!.message).toMatch(/names a namespace, and a replacement names one recipe/);
  });

  /**
   * A recipe is either published or retired: an entry under `retired` for a
   * recipe `recipes` still lists is an error naming both ways out.
   */
  it("should refuse a retired entry for a recipe that is still listed", async () => {
    writeFile(
      repo,
      "sous.repo.yaml",
      "formatVersion: 1\nname: test-repo\nnamespaces:\n  core: {}\n" +
        "recipes:\n  - recipes/core/example\nretired:\n  core/example: {}\n"
    );
    commitAll(repo, "retire and keep");

    const errors = errorsIn((await build()).problems);

    expect(errors).toHaveLength(1);
    expect(errors[0]!.message).toMatch(/is listed as retired, and 'recipes' still lists its folder/);
  });

  /**
   * An entry under `retired` for a recipe this repository never published has
   * nothing to keep: the index records nothing, and the release says so.
   */
  it("should warn about a retired entry for a recipe never published", async () => {
    writeFile(
      repo,
      "sous.repo.yaml",
      "formatVersion: 1\nname: test-repo\nnamespaces:\n  core: {}\n" +
        "recipes:\n  - recipes/core/example\nretired:\n  core/never: {}\n"
    );
    commitAll(repo, "retire something unpublished");

    const result = await build();

    expect(result.index.retired).toBeUndefined();
    expect(warningsIn(result.problems)[0]!.message).toMatch(/this repository never published it/);
  });

  /**
   * Regenerating an index that already records the retired recipe changes
   * nothing, so `--check` calls it current.
   */
  it("should leave an index that records the retired recipe unchanged", async () => {
    await publishThenRetireOld("retired:\n  core/old:\n    replacements: [core/example]\n");
    saveIndex((await regenerate()).text);
    commitAll(repo, "record the retirement");

    const again = await regenerate();

    expect(again.stale).toBe(false);
  });
});

/**
 * The repository the frozen-dependency tests release: a preset set,
 * `omakase/house`, that subscribes to the whole `workflow` namespace and to
 * `tools/gamma`, beside the recipes it names.
 */
function writeSetRepository(recipes: string[]): void {
  writeFile(
    repo,
    "sous.repo.yaml",
    "formatVersion: 1\nname: test-repo\nnamespaces:\n  omakase: {}\n  workflow: {}\n" +
      "  tools: {}\nrecipes:\n" +
      recipes.map((key) => `  - recipes/${key}\n`).join("")
  );
}

/** Writes one recipe of the set repository, with a file so it has content. */
function writeSetRecipe(key: string, version: string, extra = ""): void {
  const [namespace, name] = key.split("/");
  writeFile(
    repo,
    `recipes/${key}/sous.recipe.yaml`,
    `formatVersion: 1\nnamespace: ${namespace}\nname: ${name}\nversion: ${version}\n${extra}`
  );
  writeFile(repo, `recipes/${key}/skills/${name}.md`, `${key} ${version}\n`);
}

/**
 * Publishes the given versions the way `sous repo release` does: regenerate the
 * index against the committed one, write it, commit, then tag. Fails the test
 * on any error the regeneration reports.
 */
async function publish(versions: Record<string, string>): Promise<IndexFile> {
  const result = await buildIndex({
    validation: await validateRepo(repo),
    existing: readIndexFile(repo),
    sousVersion: GENERATOR,
    now: new Date("2026-09-10T12:00:00.000Z"),
    publishing: versions,
  });
  expect(errorsIn(result.problems)).toEqual([]);
  saveIndex(result.text);
  commitAll(repo, `release ${Object.keys(versions).join(", ")}`);
  for (const [key, version] of Object.entries(versions)) {
    git(repo, "tag", "--annotate", `${key}@${version}`, "--message", "release");
  }
  return result.index;
}

/** The index entry of `omakase/house@0.1.0`, exactly as it is written to disk. */
function houseEntryText(): string {
  const index = readIndexFile(repo)!;
  return JSON.stringify(index.recipes["omakase/house"]!.versions["0.1.0"]);
}

/** Regenerates the index against the committed one, publishing nothing new. */
async function regenerate() {
  return buildIndex({
    validation: await validateRepo(repo),
    existing: readIndexFile(repo),
    sousVersion: GENERATOR,
    now: new Date("2026-09-11T12:00:00.000Z"),
  });
}

/** Rewrites the committed index through a function, and commits it. */
function editIndex(edit: (index: Record<string, any>) => void): void {
  const index = JSON.parse(fs.readFileSync(indexFilePath(repo), "utf8"));
  edit(index);
  saveIndex(`${JSON.stringify(index, null, 2)}\n`);
  commitAll(repo, "edit the index");
}

describe("buildIndex() and published dependencies", { timeout: GIT_TIMEOUT }, () => {
  const HOUSE = "subscribes:\n  - workflow\n  - tools/gamma\n";

  /** What each member of the set records: the range, and the entry naming it. */
  const member = (range: string, declared: string) => ({
    range,
    declared,
    kind: "subscribes",
  });

  /** What an entry written before ADR 0023 records: the exact version, and the entry naming it. */
  const exactMember = (version: string, declared: string) => ({
    version,
    declared,
    kind: "subscribes",
  });

  beforeEach(async () => {
    writeSetRepository(["omakase/house", "workflow/alpha", "workflow/beta", "tools/gamma"]);
    fs.rmSync(path.join(repo, "recipes/core"), { recursive: true, force: true });
    writeSetRecipe("omakase/house", "0.1.0", HOUSE);
    writeSetRecipe("workflow/alpha", "0.1.0");
    writeSetRecipe("workflow/beta", "0.1.0");
    writeSetRecipe("tools/gamma", "0.1.0");
    commitAll(repo, "the set and its recipes");
    await publish({
      "omakase/house": "0.1.0",
      "workflow/alpha": "0.1.0",
      "workflow/beta": "0.1.0",
      "tools/gamma": "0.1.0",
    });
  });

  /**
   * A version being published resolves its dependencies once: a whole
   * namespace expands to the recipes it holds, and a sibling with no range may
   * take the same major as the version released alongside it.
   *
   * house subscribes [workflow, tools/gamma]
   * // -> { tools/gamma: ^0.1.0, workflow/alpha: ^0.1.0, workflow/beta: ^0.1.0 }
   */
  it("should resolve a new version's dependencies when it is first published", async () => {
    expect(readIndexFile(repo)!.recipes["omakase/house"]!.versions["0.1.0"]!.dependencies).toEqual({
      "tools/gamma": member("^0.1.0", "tools/gamma"),
      "workflow/alpha": member("^0.1.0", "workflow"),
      "workflow/beta": member("^0.1.0", "workflow"),
    });
  });

  /**
   * A version being published is described in full: each dependency carries
   * the manifest entry that brings it in and its kind, and the version carries
   * the variable definitions its manifest publishes. A recipe with neither
   * records both as empty, so "none" reads differently from "not recorded".
   *
   * house@0.2.0 depends [workflow/alpha], subscribes [workflow], asks houseName
   * // -> alpha declared "workflow/alpha" (subscribes, through the namespace);
   * //    beta declared "workflow" (subscribes); variables [houseName]
   */
  it("should describe how each dependency is declared and what the version asks", async () => {
    writeSetRecipe(
      "omakase/house",
      "0.2.0",
      "depends:\n  - workflow/alpha\nsubscribes:\n  - workflow\n" +
        "variables:\n  - name: houseName\n    type: string\n" +
        "    prompt: What is the house called?\n" +
        "    description: The name every skill in the set signs with.\n" +
        "    example: Harbor\n"
    );
    commitAll(repo, "describe the set");
    const index = await publish({ "omakase/house": "0.2.0" });

    const house = index.recipes["omakase/house"]!.versions["0.2.0"]!;
    expect(house.dependencies).toEqual({
      "workflow/alpha": member("^0.1.0", "workflow/alpha"),
      "workflow/beta": member("^0.1.0", "workflow"),
    });
    expect(house.depends).toEqual(["workflow/alpha"]);
    expect(house.subscribes).toEqual(["workflow"]);
    expect(house.variables).toEqual([
      {
        name: "houseName",
        type: "string",
        prompt: "What is the house called?",
        description: "The name every skill in the set signs with.",
        example: "Harbor",
        required: true,
        secret: false,
        scope: "shared",
      },
    ]);

    const gamma = index.recipes["tools/gamma"]!.versions["0.1.0"]!;
    expect(gamma.dependencies).toEqual({});
    expect(gamma.depends).toEqual([]);
    expect(gamma.subscribes).toEqual([]);
    expect(gamma.variables).toEqual([]);
  });

  /**
   * The lists a published version records are copied from its manifest, so a
   * recorded list that differs from the manifest means the index was edited,
   * and it is an error like any other disagreement.
   *
   * recorded subscribes [workflow], manifest subscribes [workflow, tools/gamma] // -> error
   */
  it("should report recorded lists that disagree with the manifest", async () => {
    editIndex((index) => {
      index.recipes["omakase/house"].versions["0.1.0"].subscribes = ["workflow"];
    });

    const result = await regenerate();

    expect(errorsIn(result.problems).map((problem) => problem.message).join("\n")).toContain(
      "'subscribes': the index records [workflow], and the manifest declares " +
        "[workflow, tools/gamma]"
    );
  });

  /**
   * A version published before sous described recipes in the index records no
   * declaration, kind or variables. Its entry is carried forward exactly as it
   * is, without an error, and nothing fills the new fields in afterwards.
   */
  it("should leave an entry published before descriptions were recorded as it is", async () => {
    editIndex((index) => {
      const entry = index.recipes["omakase/house"].versions["0.1.0"];
      delete entry.variables;
      delete entry.depends;
      delete entry.subscribes;
      for (const dependency of Object.values(entry.dependencies) as Array<Record<string, unknown>>) {
        delete dependency.declared;
        delete dependency.kind;
      }
    });
    const before = houseEntryText();

    const result = await regenerate();

    expect(errorsIn(result.problems)).toEqual([]);
    expect(result.stale).toBe(false);
    expect(JSON.stringify(result.index.recipes["omakase/house"]!.versions["0.1.0"])).toBe(before);
  });

  /**
   * A recorded declaration or kind that disagrees with the manifest of the
   * version it describes is an error, like any other disagreement.
   *
   * recorded { tools/gamma: kind "depends" }, manifest subscribes [tools/gamma] // -> error
   */
  it("should report a recorded kind that disagrees with the manifest", async () => {
    editIndex((index) => {
      index.recipes["omakase/house"].versions["0.1.0"].dependencies["tools/gamma"].kind =
        "depends";
    });

    const result = await regenerate();

    expect(errorsIn(result.problems).map((problem) => problem.message).join("\n")).toContain(
      "'tools/gamma': the index records the range '^0.1.0', through the entry 'tools/gamma' as a " +
        "build dependency, and the manifest declares it with no range, through the entry " +
        "'tools/gamma' as a co-subscription"
    );
  });

  /**
   * Releasing other recipes never changes a published version's entry: not a
   * recipe its namespace gains, and not a newer version of a sibling it names.
   * The entry stays byte for byte what it was, with no error.
   *
   * publish(workflow/epsilon@0.1.0); publish(tools/gamma@0.2.0);
   * // -> omakase/house@0.1.0 unchanged
   */
  it("should leave a published version's entry unchanged while other recipes release", async () => {
    const before = houseEntryText();

    writeSetRepository([
      "omakase/house",
      "workflow/alpha",
      "workflow/beta",
      "tools/gamma",
      "workflow/epsilon",
    ]);
    writeSetRecipe("workflow/epsilon", "0.1.0");
    commitAll(repo, "add epsilon");
    await publish({ "workflow/epsilon": "0.1.0" });
    expect(houseEntryText()).toBe(before);

    writeSetRecipe("tools/gamma", "0.2.0");
    commitAll(repo, "raise gamma");
    await publish({ "tools/gamma": "0.2.0" });
    expect(houseEntryText()).toBe(before);

    const check = await regenerate();
    expect(errorsIn(check.problems)).toEqual([]);
    expect(check.stale).toBe(false);
  });

  /**
   * A new version of the set resolves afresh, against what is published when it
   * is released, while the older version keeps what it recorded.
   */
  it("should resolve a newly published version against the repository as it stands", async () => {
    writeSetRecipe("tools/gamma", "0.2.0");
    commitAll(repo, "raise gamma");
    await publish({ "tools/gamma": "0.2.0" });
    writeSetRecipe("omakase/house", "0.2.0", HOUSE);
    commitAll(repo, "raise the set");
    const index = await publish({ "omakase/house": "0.2.0" });

    const versions = index.recipes["omakase/house"]!.versions;
    expect(versions["0.1.0"]!.dependencies!["tools/gamma"]).toEqual(
      member("^0.1.0", "tools/gamma")
    );
    expect(versions["0.2.0"]!.dependencies!["tools/gamma"]).toEqual(
      member("^0.2.0", "tools/gamma")
    );
  });

  /**
   * A lost index is rebuilt from the tags, and each tagged version records the
   * dependencies it was released against: the repository as it stood at its
   * tag, not as it stands now.
   *
   * rm sous.index.json; buildIndex(...)
   * // -> house@0.1.0 still records tools/gamma ^0.1.0, with no workflow/epsilon
   */
  it("should rebuild each tagged version's dependencies from its tag", async () => {
    writeSetRepository([
      "omakase/house",
      "workflow/alpha",
      "workflow/beta",
      "tools/gamma",
      "workflow/epsilon",
    ]);
    writeSetRecipe("workflow/epsilon", "0.1.0");
    writeSetRecipe("tools/gamma", "0.2.0");
    commitAll(repo, "add epsilon, raise gamma");
    await publish({ "workflow/epsilon": "0.1.0", "tools/gamma": "0.2.0" });
    writeSetRecipe("omakase/house", "0.2.0", HOUSE);
    commitAll(repo, "raise the set");
    const published = await publish({ "omakase/house": "0.2.0" });

    fs.rmSync(indexFilePath(repo));
    const rebuilt = await buildIndex({
      validation: await validateRepo(repo),
      sousVersion: GENERATOR,
      now: new Date("2026-09-12T12:00:00.000Z"),
    });

    expect(errorsIn(rebuilt.problems)).toEqual([]);
    const house = rebuilt.index.recipes["omakase/house"]!.versions;
    expect(house["0.1.0"]!.dependencies).toEqual({
      "tools/gamma": member("^0.1.0", "tools/gamma"),
      "workflow/alpha": member("^0.1.0", "workflow"),
      "workflow/beta": member("^0.1.0", "workflow"),
    });
    for (const [key, recipe] of Object.entries(published.recipes)) {
      for (const [version, entry] of Object.entries(recipe.versions)) {
        const again = rebuilt.index.recipes[key]!.versions[version]!;
        expect(again.dependencies).toEqual(entry.dependencies);
        expect(again.variables).toEqual(entry.variables);
        expect(again.subscribes).toEqual(entry.subscribes);
      }
    }
  });

  /**
   * An index whose published entry names a recipe the manifest names, or lists
   * one it does not declare, disagrees with the version it describes. That is an
   * error naming the recipe, the version and each difference, and telling the
   * author to bump rather than republish.
   */
  it("should report recorded dependencies that disagree with the manifest", async () => {
    editIndex((index) => {
      const dependencies = index.recipes["omakase/house"].versions["0.1.0"].dependencies;
      delete dependencies["tools/gamma"];
      dependencies["tools/ghost"] = { version: "1.0.0" };
    });

    const result = await regenerate();

    const errors = errorsIn(result.problems);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.where).toBe(
      "sous.index.json recipes['omakase/house'].versions['0.1.0'].dependencies"
    );
    expect(errors[0]!.message).toContain("version 0.1.0 of 'omakase/house' is already published");
    expect(errors[0]!.message).toContain(
      "'tools/gamma': the manifest declares it with no range, through the entry " +
        "'tools/gamma' as a co-subscription, and the index records nothing for it"
    );
    expect(errors[0]!.message).toContain(
      "'tools/ghost': the index records version 1.0.0, and the manifest does not declare it"
    );
    expect(errors[0]!.message).toContain("'sous repo release --bump patch'");
    // The recorded list is still carried forward, never rewritten.
    expect(
      result.index.recipes["omakase/house"]!.versions["0.1.0"]!.dependencies!["tools/ghost"]
    ).toEqual({ version: "1.0.0" });
  });

  /**
   * A sibling the manifest constrains with a range must be recorded at a
   * version inside it.
   *
   * subscribes: [tools/gamma@^0.1.0], recorded { tools/gamma: 0.2.0 } // -> error
   */
  it("should report a recorded sibling outside its declared range", async () => {
    writeSetRecipe("omakase/house", "0.1.0", "subscribes:\n  - tools/gamma@^0.1.0\n");
    git(repo, "tag", "--delete", "omakase/house@0.1.0");
    fs.rmSync(indexFilePath(repo));
    commitAll(repo, "republish the set with a range");
    await publish({ "omakase/house": "0.1.0" });
    editIndex((index) => {
      index.recipes["omakase/house"].versions["0.1.0"].dependencies["tools/gamma"] = {
        version: "0.2.0",
        declared: "tools/gamma@^0.1.0",
        kind: "subscribes",
      };
    });

    const result = await regenerate();

    expect(errorsIn(result.problems).map((problem) => problem.message).join("\n")).toContain(
      "'tools/gamma': the index records version 0.2.0, through the entry " +
        "'tools/gamma@^0.1.0' as a co-subscription, and the manifest declares the range '^0.1.0'"
    );
  });

  /**
   * A sibling the manifest constrains with a range is recorded with that range,
   * exactly as written.
   *
   * subscribes: [tools/gamma@^0.1.0] // -> { tools/gamma: { range: "^0.1.0" } }
   */
  it("should record a declared sibling range as written", async () => {
    writeSetRecipe("omakase/house", "0.2.0", "subscribes:\n  - tools/gamma@~0.1.0\n");
    commitAll(repo, "constrain gamma");
    const index = await publish({ "omakase/house": "0.2.0" });

    expect(index.recipes["omakase/house"]!.versions["0.2.0"]!.dependencies).toEqual({
      "tools/gamma": member("~0.1.0", "tools/gamma@~0.1.0"),
    });
  });

  /**
   * An entry written before ADR 0023 records exact versions. It still honours
   * its manifest, so it is carried forward without an error.
   *
   * recorded { tools/gamma: { version: "0.1.0" } }, manifest subscribes [tools/gamma] // -> no error
   */
  it("should accept an entry that records exact versions", async () => {
    editIndex((index) => {
      index.recipes["omakase/house"].versions["0.1.0"].dependencies = {
        "tools/gamma": exactMember("0.1.0", "tools/gamma"),
        "workflow/alpha": exactMember("0.1.0", "workflow"),
        "workflow/beta": exactMember("0.1.0", "workflow"),
      };
    });
    const before = houseEntryText();

    const result = await regenerate();

    expect(errorsIn(result.problems)).toEqual([]);
    expect(JSON.stringify(result.index.recipes["omakase/house"]!.versions["0.1.0"])).toBe(before);
  });

  /**
   * A recorded range must be the one the manifest implies: the declared range,
   * or `^<version>` for a sibling named with no range. Anything else means the
   * index was edited.
   *
   * recorded { tools/gamma: { range: ">=0.0.1" } }, manifest subscribes [tools/gamma] // -> error
   */
  it("should report a recorded range the manifest does not imply", async () => {
    editIndex((index) => {
      index.recipes["omakase/house"].versions["0.1.0"].dependencies["tools/gamma"].range = ">=0.0.1";
    });

    const result = await regenerate();

    expect(errorsIn(result.problems).map((problem) => problem.message).join("\n")).toContain(
      "'tools/gamma': the index records the range '>=0.0.1', through the entry 'tools/gamma' as a " +
        "co-subscription, and the manifest declares it with no range"
    );
  });

  /**
   * A recipe the declared namespace held when the version was published, and
   * has since been retired, stays in that version's entry without an error: it
   * is history, not a disagreement.
   */
  it("should keep a retired namespace member without reporting it", async () => {
    writeSetRepository(["omakase/house", "workflow/alpha", "tools/gamma"]);
    commitAll(repo, "retire beta");
    const before = houseEntryText();

    const result = await regenerate();

    expect(errorsIn(result.problems)).toEqual([]);
    expect(
      JSON.stringify(result.index.recipes["omakase/house"]!.versions["0.1.0"])
    ).toBe(before);
  });

  /**
   * An entry recorded before sous wrote dependencies at all carries none, and a
   * consumer resolves that version's ranges instead. It is left exactly as it
   * is, and it is not an error.
   */
  it("should carry forward an entry published before dependencies were recorded", async () => {
    editIndex((index) => {
      delete index.recipes["omakase/house"].versions["0.1.0"].dependencies;
    });

    const result = await regenerate();

    expect(errorsIn(result.problems)).toEqual([]);
    expect(result.index.recipes["omakase/house"]!.versions["0.1.0"]!.dependencies).toBeUndefined();
  });

  /**
   * A field a later sous wrote into a published entry is carried forward with
   * it, so a release run by an older sous never strips it.
   */
  it("should carry forward fields this sous does not define", async () => {
    editIndex((index) => {
      const entry = index.recipes["omakase/house"].versions["0.1.0"];
      entry.futureVersionField = [{ name: "board" }];
      entry.dependencies["tools/gamma"].futureDependencyField = "tools/gamma";
    });

    const result = await regenerate();

    expect(errorsIn(result.problems)).toEqual([]);
    expect(result.stale).toBe(false);
    expect(result.text).toContain('"futureDependencyField": "tools/gamma"');
    expect(result.text).toContain('"futureVersionField"');
  });
});

describe("buildIndex() and recommendations", { timeout: GIT_TIMEOUT }, () => {
  const REASON = "Flags untested changes more precisely.";
  const RECOMMENDS =
    "recommends:\n" +
    "  - workflow/alpha\n" +
    "  - ref: tools/gamma@^0.1\n" +
    `    reason: ${REASON}\n` +
    "  - ref: workflow\n" +
    "    reason: The whole workflow set.\n" +
    "  - github://o/r/review/lint@^2\n" +
    "  - github://o/r/review\n";

  beforeEach(async () => {
    writeSetRepository(["omakase/house", "workflow/alpha", "workflow/beta", "tools/gamma"]);
    fs.rmSync(path.join(repo, "recipes/core"), { recursive: true, force: true });
    writeSetRecipe("omakase/house", "0.1.0", RECOMMENDS);
    writeSetRecipe("workflow/alpha", "0.1.0");
    writeSetRecipe("workflow/beta", "0.1.0");
    writeSetRecipe("tools/gamma", "0.1.0");
    commitAll(repo, "the set and its recipes");
    await publish({
      "omakase/house": "0.1.0",
      "workflow/alpha": "0.1.0",
      "workflow/beta": "0.1.0",
      "tools/gamma": "0.1.0",
    });
  });

  /**
   * A version records its `recommends` list in the manifest's order, each entry
   * settled: a sibling recipe written with no range takes `^<its version>`, a
   * written range is kept, a namespace records its bare name and no range,
   * another repository is recorded by identity, and each reason is kept as
   * written. None of it enters `dependencies`.
   *
   * recommends [workflow/alpha, { ref: tools/gamma@^0.1, reason }, ...]
   * // -> [{ key: "workflow/alpha", range: "^0.1.0" }, { key: "tools/gamma", range: "^0.1", reason }, ...]
   */
  it("should record each recommendation settled, with its reason, outside the dependencies", async () => {
    const house = readIndexFile(repo)!.recipes["omakase/house"]!.versions["0.1.0"]!;

    expect(house.recommends).toEqual([
      { key: "workflow/alpha", declared: "workflow/alpha", range: "^0.1.0" },
      { key: "tools/gamma", declared: "tools/gamma@^0.1", range: "^0.1", reason: REASON },
      { key: "workflow", declared: "workflow", reason: "The whole workflow set." },
      { key: "review/lint", repo: "github.com/o/r", declared: "github://o/r/review/lint@^2", range: "^2" },
      { key: "review", repo: "github.com/o/r", declared: "github://o/r/review" },
    ]);
    expect(house.dependencies).toEqual({});
    expect(readIndexFile(repo)!.recipes["tools/gamma"]!.versions["0.1.0"]!.recommends).toEqual([]);
  });

  /**
   * An entry that reads more than one way is recorded as the release settled
   * it: a namespace by its bare name, a recipe under its key with its range.
   *
   * settled: { "gitlab://a/b/c/d" -> namespace d in gitlab.com/a/b/c }
   * // -> { key: "d", repo: "gitlab.com/a/b/c", declared: "gitlab://a/b/c/d" }
   */
  it("should record a settled recommendation as the release settled it", async () => {
    writeSetRecipe("omakase/house", "0.2.0", "recommends:\n  - gitlab://a/b/c/d\n  - ref: gitlab://e/f/g/h\n    reason: One recipe.\n");
    commitAll(repo, "recommend nested groups");

    const result = await buildIndex({
      validation: await validateRepo(repo),
      existing: readIndexFile(repo),
      sousVersion: GENERATOR,
      publishing: { "omakase/house": "0.2.0" },
      settled: new Map([
        ["gitlab://a/b/c/d", { identity: "gitlab.com/a/b/c", keys: ["d/x", "d/y"], namespace: "d" }],
        ["gitlab://e/f/g/h", { identity: "gitlab.com/e/f", keys: ["g/h"] }],
      ]),
    });

    expect(errorsIn(result.problems)).toEqual([]);
    expect(result.index.recipes["omakase/house"]!.versions["0.2.0"]!.recommends).toEqual([
      { key: "d", repo: "gitlab.com/a/b/c", declared: "gitlab://a/b/c/d" },
      { key: "g/h", repo: "gitlab.com/e/f", declared: "gitlab://e/f/g/h", range: "*", reason: "One recipe." },
    ]);
    expect(result.index.recipes["omakase/house"]!.versions["0.2.0"]!.dependencies).toEqual({});
  });

  /**
   * A published version's recommendations are frozen, reasons included: a
   * reason edited in the index is an error, as an edited list is.
   *
   * recorded reason "Edited.", manifest reason REASON // -> error naming 'recommends'
   */
  it("should report a recorded reason that disagrees with the manifest", async () => {
    editIndex((index) => {
      index.recipes["omakase/house"].versions["0.1.0"].recommends[1].reason = "Edited.";
    });

    const result = await regenerate();

    const messages = errorsIn(result.problems).map((problem) => problem.message).join("\n");
    expect(messages).toContain("'recommends': the index records");
    expect(messages).toContain('(reason: "Edited.")');
  });

  /**
   * The settled part of a recorded recommendation is frozen too: an edited
   * repository or range is an error.
   *
   * recorded review/lint at ^3, manifest ^2 // -> error under .recommends
   */
  it("should report a recorded recommendation that disagrees with the manifest", async () => {
    editIndex((index) => {
      index.recipes["omakase/house"].versions["0.1.0"].recommends[3].range = "^3";
    });

    const result = await regenerate();

    const errors = errorsIn(result.problems);
    expect(errors.map((problem) => problem.where)).toContain("sous.index.json recipes['omakase/house'].versions['0.1.0'].recommends");
    expect(errors.map((problem) => problem.message).join("\n")).toContain(
      "the index records 'review/lint' at the range '^3' from github.com/o/r"
    );
  });

  /**
   * A sibling recommended with no range was recorded as `^<its version then>`;
   * after the sibling releases a later version, the recorded range still
   * stands, and the published version is carried forward unchanged.
   */
  it("should keep a sibling recommendation's recorded range after the sibling releases", async () => {
    writeSetRecipe("workflow/alpha", "0.2.0");
    commitAll(repo, "alpha moves on");
    await publish({ "workflow/alpha": "0.2.0" });

    const result = await regenerate();

    expect(errorsIn(result.problems)).toEqual([]);
    expect(result.index.recipes["omakase/house"]!.versions["0.1.0"]!.recommends![0]).toEqual({
      key: "workflow/alpha",
      declared: "workflow/alpha",
      range: "^0.1.0",
    });
  });

  /**
   * A version published before sous recorded recommendations has no
   * `recommends` field; it is carried forward without one, and without an error.
   */
  it("should carry forward an entry published before recommendations were recorded", async () => {
    editIndex((index) => {
      delete index.recipes["omakase/house"].versions["0.1.0"].recommends;
    });

    const result = await regenerate();

    expect(errorsIn(result.problems)).toEqual([]);
    expect(result.index.recipes["omakase/house"]!.versions["0.1.0"]!.recommends).toBeUndefined();
  });
});

describe("readIndexFile()", () => {
  /**
   * A repository with no index yet reads back as undefined rather than failing,
   * which is what a freshly scaffolded repository looks like before its first
   * release.
   */
  it("should return undefined when the repository has no index", async () => {
    fs.rmSync(indexFilePath(repo), { force: true });
    expect(readIndexFile(repo)).toBeUndefined();
  });

  /**
   * An index that is present but not valid is a readable ConfigError naming the
   * file, not a raw JSON or schema failure.
   */
  it("should throw a readable error for an index that does not validate", async () => {
    fs.writeFileSync(path.join(repo, "sous.index.json"), '{"formatVersion": 2}\n', "utf8");
    expect(() => readIndexFile(repo)).toThrow(/sous\.index\.json/);
  });
});
