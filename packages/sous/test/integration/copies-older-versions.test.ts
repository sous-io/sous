/**
 * What older versions of Sous see of a recipe with copies, through the real CLI:
 *
 * - Sous 1.2.0 to 1.7.1 drop the unknown top-level key `copies`. The schema rule (see
 *   `formatObject` in sous-plugin-formats) is proven with `expectOlderOutcome`: the manifest with
 *   `copies` removed reads with nothing left out and builds exactly what the full manifest builds,
 *   minus the copied files, every way a project uses a recipe.
 * - Sous 1.7.0 refuses a lockfile or a store entry marker holding a key it does not know, so a
 *   project using a recipe with copies has exactly the keys of one using it without.
 * - A version released by an older Sous, whose index entry records no copies, is built without
 *   them, with a warning. A tags-only repository's version tagged by an older Sous (no
 *   `Sous-Copies-Hash:` line) gets its copies from a checkout of the tag instead.
 */

import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { commitAll, git } from "../utils/git-repo.js";
import { parseRecipeManifest } from "../../../sous-plugin-formats/src/formats/recipe-manifest.js";
import { expectOlderOutcome } from "../../../sous-plugin-formats/test/support/forward-compat.js";
import type { IgnoredItem } from "../../../sous-plugin-formats/src/types.js";
import {
  CopiesWorld,
  INSTALLED_WAYS,
  WAYS,
  flat,
  manifestOf,
  readIndex,
  readLockfile,
  readTextTree,
  skillDir,
  storeEntry,
  writeAt,
  type RecipeSpec,
  type RepoSpec,
  type Way,
} from "../utils/copies-ways.js";

/** Per-test budget: the outcome is computed three times, each booting the real CLI up to six times. */
const CLI_TIMEOUT = 300_000;

const world = new CopiesWorld("sous-copies-older-");

afterAll(() => {
  world.cleanup();
});

const FILES = { "docs/guide.md": "The guide.\n" };

/** The recipe, its manifest with copies. */
const RECIPE: RecipeSpec = {
  name: "example",
  manifest: { copies: [{ include: ["docs/**/*"], destination: "skills/example/references" }] },
  files: { "skills/example/SKILL.md": "# Example\n" },
};

const SPEC: RepoSpec = { files: FILES, recipes: [RECIPE] };

/** The spec with the recipe's manifest replaced by the one given. */
const specWith = (manifest: Record<string, unknown>): RepoSpec => ({ files: FILES, recipes: [{ ...RECIPE, manifest }] });

/** Reads a manifest as the real parser does, with what it left out. */
function read(value: unknown): { value: Record<string, unknown>; ignored: IgnoredItem[] } {
  const ignored: IgnoredItem[] = [];
  const parsed = parseRecipeManifest(value, "recipes/tooling/example/sous.recipe.yaml", undefined, (item) => ignored.push(item));
  return { value: parsed as unknown as Record<string, unknown>, ignored };
}

/** Every key path of a JSON value (`recipes.tooling/example.hash`), values left out. */
function keyPaths(value: unknown, prefix = ""): string[] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return [];
  }
  return Object.entries(value).flatMap(([key, child]) => [`${prefix}${key}`, ...keyPaths(child, `${prefix}${key}.`)]);
}

/** The keys of a store entry's marker. */
function markerKeys(entry: string): string[] {
  return Object.keys(JSON.parse(fs.readFileSync(path.join(entry, ".sous.entry.json"), "utf8")) as object).sort();
}

describe("older versions of Sous and recipes with copies", () => {
  /**
   * The manifest without `copies` (what Sous 1.2.0 to 1.7.1 keep of it) builds what the full
   * manifest builds, minus the copied files; with `copies`, the copied files are there.
   *
   * copies removed -> .claude/skills/example: SKILL.md
   * copies kept    -> .claude/skills/example: SKILL.md, references/guide.md
   */
  it.each(WAYS)(
    "should build the manifest without copies as the full one, minus the copied files (%s)",
    (way: Way) => {
      const outcome = (manifest: Record<string, unknown>) => readTextTree(skillDir(world.setUp(way, specWith(manifest)).project, "example"));
      const full = outcome(manifestOf(RECIPE));

      expect(full["references/guide.md"]).toBe("The guide.\n");
      expectOlderOutcome({
        content: manifestOf(RECIPE),
        newContent: [["copies"]],
        read,
        outcome,
        olderOutcome: Object.fromEntries(Object.entries(full).filter(([file]) => !file.startsWith("references/"))),
      });
    },
    CLI_TIMEOUT
  );

  /**
   * A project using a recipe with copies has a lockfile and a recipe store entry marker with
   * exactly the keys of a project using the same recipe without copies.
   *
   * keyPaths(lockfile with copies) === keyPaths(lockfile without); the same for 1.0.0/.sous.entry.json
   */
  it.each(INSTALLED_WAYS)(
    "should add no key to the lockfile or the recipe's store entry marker (%s)",
    (way) => {
      const { copies: _copies, ...withoutCopies } = RECIPE.manifest;
      const withCopies = world.setUp(way, SPEC);
      const without = world.setUp(way, specWith(withoutCopies));

      expect(keyPaths(readLockfile(withCopies.project)).sort()).toEqual(keyPaths(readLockfile(without.project)).sort());
      expect(markerKeys(storeEntry(withCopies.home, withCopies.project, "tooling/example", "1.0.0"))).toEqual(
        markerKeys(storeEntry(without.home, without.project, "tooling/example", "1.0.0"))
      );
    },
    CLI_TIMEOUT
  );

  /**
   * A version whose index entry records no copies, as an older Sous wrote it, is built without
   * the copied files, and the build says why.
   *
   * sous.index.json without versions["1.0.0"].copies; sous subscription add; sous build
   * // -> references/ missing; "The recipe tooling/example 1.0.0 declares copies, but it was released by ..."
   */
  it(
    "should build a version released without its copies without them, and warn",
    () => {
      const home = world.dir("home");
      const repo = world.repository(SPEC, "sous.index.json");
      world.sousOk(repo, home, "repo", "release", "--yes");

      const index = readIndex(repo) as unknown as { recipes: Record<string, { versions: Record<string, Record<string, unknown>> }> };
      delete index.recipes["tooling/example"]!.versions["1.0.0"]!.copies;
      writeAt(repo, "sous.index.json", `${JSON.stringify(index, null, 2)}\n`);
      commitAll(repo, "the index an older Sous wrote");

      const project = world.subscriber(repo, home, ["tooling/example"], false);
      const built = world.sousOk(project, home, "build");

      expect(readTextTree(skillDir(project, "example"))).toEqual({ "SKILL.md": "# Example\n" });
      expect(flat(built.stderr)).toContain(
        "The recipe tooling/example 1.0.0 declares copies, but it was released by a version of Sous older than 1.8.0, which recorded no copied files, so it is built without them. Releasing the recipe again with Sous 1.8.0 or later records them."
      );
    },
    CLI_TIMEOUT
  );

  /**
   * In a tags-only repository, a tag an older Sous made carries no `Sous-Copies-Hash:` line; the
   * index built from the tags hashes the copies from a checkout of the tag, so the version is built
   * with them and nothing is warned.
   *
   * git tag -f -a tooling/example@1.0.0 -m "Release ...\n\nSous-Hash: ..."; sous subscription add; sous build
   * // -> references/guide.md
   */
  it(
    "should build a tags-only version tagged without a copies hash with its copies",
    () => {
      const home = world.dir("home");
      const repo = world.repository(SPEC, "tags");
      world.sousOk(repo, home, "repo", "release", "--yes");

      const tag = "tooling/example@1.0.0";
      const message = git(repo, "tag", "-l", "--format=%(contents)", tag).replace(/^Sous-Copies-Hash: .*\n?/m, "").trimEnd();
      git(repo, "tag", "--force", "--annotate", tag, "--message", message, `${tag}^{commit}`);

      const project = world.subscriber(repo, home, ["tooling/example"], false);
      const built = world.sousOk(project, home, "build");

      expect(readTextTree(skillDir(project, "example"))).toEqual({ "SKILL.md": "# Example\n", "references/guide.md": "The guide.\n" });
      expect(flat(built.stderr)).not.toContain("declares copies");
    },
    CLI_TIMEOUT
  );
});
