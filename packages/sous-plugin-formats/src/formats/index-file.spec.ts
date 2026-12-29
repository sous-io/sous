import { describe, it, expect } from "vitest";
import { indexFileSchema, parseIndexFile, stringifyIndexFile } from "./index-file.js";
import { NeedsNewerSousError } from "@sous-io/sous-plugin-api";
import type { IgnoredItem } from "./common.js";
import { isConfigError } from "../../test/errors.js";
import { expectIgnoredSurviveRewrite, expectOlderOutcome } from "../../test/support/forward-compat.js";
import { VariablePriority } from "../types.js";

/**
 * Unit tests for the repo index (`sous.index.json`), the machine-written file
 * that every provider hands back and that sous resolves refs against.
 */

const SOURCE = "/repo/sous.index.json";
const HASH = `sha256-${"a".repeat(64)}`;

/** A valid index, used as the base for rejection cases. */
function validIndex() {
  return {
    formatVersion: 1,
    name: "sous-recipes",
    generatedAt: "2026-09-09T14:03:11.482Z",
    generator: "0.2.0",
    namespaces: {
      core: { description: "Skills that teach agents about sous itself." },
      workflow: {},
    },
    recipes: {
      "workflow/task-files": {
        path: "recipes/workflow/task-files",
        description: "Per-branch task file workflow.",
        versions: {
          "1.0.0": {
            hash: HASH,
            tag: "workflow/task-files@1.0.0",
            prerelease: false,
            releasedAt: "2026-08-01T09:00:00.000Z",
          },
          "1.1.0-beta.1": {
            hash: HASH,
            tag: "workflow/task-files@1.1.0-beta.1",
            prerelease: true,
          },
        },
      },
    },
  };
}

/** Runs parseIndexFile and returns the ConfigError message, or fails. */
function expectRejectMessage(value: unknown): string {
  try {
    parseIndexFile(value, SOURCE);
  } catch (error) {
    expect(isConfigError(error)).toBe(true);
    return (error as Error).message;
  }
  throw new Error("expected parseIndexFile to throw, but it returned");
}

/** Runs parseIndexFile, returning the value and what it left out. */
function readIndex(value: unknown) {
  const ignored: IgnoredItem[] = [];
  const index = parseIndexFile(value, SOURCE, (item) => ignored.push(item));
  return { value: index, ignored };
}

/** What reading left out, as `kind path` lines, and the reason of each. */
function ignoredBy(value: unknown): { items: string[]; reasons: string } {
  const { ignored } = readIndex(value);
  return { items: ignored.map((item) => `${item.kind} ${item.path}`), reasons: ignored.map((item) => item.reason).join("\n") };
}

const VERSION_PATH = "recipes.workflow/task-files.versions.1.0.0";

describe("parseIndexFile()", () => {
  /**
   * A complete index parses and is returned intact.
   */
  it("should accept an index using every field", () => {
    const index = validIndex();
    expect(parseIndexFile(index, SOURCE)).toEqual(index);
  });

  /**
   * A later Sous may publish an index carrying fields this one does not
   * define. They are left out at every level and reported, so an older Sous
   * still reads the index, and a release it runs, given the index's text as it
   * was read, writes them back unchanged.
   *
   * parseIndexFile({ ...index, futureTopLevel: 1, ... });  // -> the index without them, each reported
   * stringifyIndexFile(parsed, text);                      // -> every unknown field back in place
   */
  it("should drop a field it does not define at every level, and keep it on a rewrite", () => {
    const index = validIndex() as Record<string, any>;
    index.futureTopLevel = { anything: true };
    index.namespaces.workflow.futureNamespaceField = "kept";
    const recipe = index.recipes["workflow/task-files"];
    recipe.futureRecipeField = ["kept"];
    const version = recipe.versions["1.0.0"];
    version.futureVersionField = [{ name: "board" }];
    version.dependencies = {
      "workflow/partials": { version: "1.0.0", futureDependencyField: "workflow" },
    };
    version.variables = [
      {
        name: "board",
        type: "string",
        prompt: "Which board?",
        description: "The board the task files link to.",
        example: "Sous",
        required: true,
        secret: false,
        scope: "shared",
        futureVariableField: "kept",
        validate: { minLength: 1, futureRuleField: "kept" },
      },
    ];

    expect(ignoredBy(index).items).toEqual(
      expect.arrayContaining([
        "key futureTopLevel",
        "key namespaces.workflow.futureNamespaceField",
        "key recipes.workflow/task-files.futureRecipeField",
        `key ${VERSION_PATH}.futureVersionField`,
        `key ${VERSION_PATH}.dependencies.workflow/partials.futureDependencyField`,
        `key ${VERSION_PATH}.variables[0].futureVariableField`,
        `key ${VERSION_PATH}.variables[0].validate.futureRuleField`,
      ])
    );
    expect(parseIndexFile(index, SOURCE)).not.toHaveProperty("futureTopLevel");

    expectIgnoredSurviveRewrite({
      text: JSON.stringify(index),
      read: (text) => readIndex(JSON.parse(text)),
      write: (value, previous) => stringifyIndexFile(value, previous, SOURCE),
    });
  });

  /**
   * An index in a newer format version is refused before anything else, and a
   * rewrite never replaces one.
   */
  it("should refuse a newer format version, and never replace one", () => {
    expect(() => parseIndexFile({ ...validIndex(), formatVersion: 2 }, SOURCE)).toThrow(NeedsNewerSousError);
    expect(() => stringifyIndexFile(parseIndexFile(validIndex(), SOURCE), JSON.stringify({ formatVersion: 2 }), SOURCE)).toThrow(
      "Repo Index Format Version 2"
    );
  });

  /**
   * A version described in full records, per dependency, the manifest entry
   * that declared it and whether it is a co-subscription, and the variable
   * definitions the version publishes, so a consumer can describe it before
   * fetching anything. Defaults the manifest schema applies are applied here
   * too.
   *
   * parseIndexFile(indexWith({ dependencies: { "workflow/partials": { version: "1.0.0",
   *   declared: "workflow", kind: "subscribes" } }, variables: [{ name: "board", ... }] }));
   * // -> the same entry, with `required: true`, `secret: false` and `scope: "shared"` filled in
   */
  it("should read a version's declarations and variable definitions", () => {
    const index = validIndex() as Record<string, any>;
    const version = index.recipes["workflow/task-files"].versions["1.0.0"];
    version.dependencies = {
      "workflow/partials": { version: "1.0.0", declared: "workflow", kind: "subscribes" },
    };
    version.depends = [];
    version.subscribes = ["workflow", "github://sous-io/sous-recipes/tools"];
    version.variables = [
      {
        name: "board",
        type: "string",
        prompt: "Which board?",
        description: "The board the task files link to.",
        example: "Sous",
      },
    ];

    const parsed = parseIndexFile(index, SOURCE);
    const entry = parsed.recipes["workflow/task-files"]!.versions["1.0.0"]!;

    expect(entry.depends).toEqual([]);
    expect(entry.subscribes).toEqual(["workflow", "github://sous-io/sous-recipes/tools"]);

    expect(entry.dependencies!["workflow/partials"]).toEqual({
      version: "1.0.0",
      declared: "workflow",
      kind: "subscribes",
    });
    expect(entry.variables).toEqual([
      {
        name: "board",
        type: "string",
        prompt: "Which board?",
        description: "The board the task files link to.",
        example: "Sous",
        required: true,
        secret: false,
        scope: "shared",
      },
    ]);
  });

  /**
   * The recorded fields are checked as strictly as their manifest was: a
   * version recording a kind other than the two dependency kinds, or a
   * definition breaking a rule the manifest enforces, is left out alone, and
   * the recipe's other versions still read.
   *
   * parseIndexFile(indexWith({ kind: "requires", type: "enum" }));
   * // -> version 1.0.0 left out, naming 'kind' and 'validate.enum'
   */
  it("should leave out a version recording a kind or definition its manifest could not have had", () => {
    const index = validIndex() as Record<string, any>;
    const version = index.recipes["workflow/task-files"].versions["1.0.0"];
    version.dependencies = {
      "workflow/partials": { version: "1.0.0", declared: "workflow", kind: "requires" },
    };
    version.variables = [
      {
        name: "depth",
        type: "enum",
        prompt: "How deep?",
        description: "How thorough a review is.",
        example: "quick",
      },
    ];

    const { items, reasons } = ignoredBy(index);

    expect(items).toEqual([`entry ${VERSION_PATH}`]);
    expect(reasons).toContain("dependencies.workflow/partials.kind");
    expect(reasons).toContain("must list its options under 'validate.enum'");
    expect(Object.keys(parseIndexFile(index, SOURCE).recipes["workflow/task-files"]!.versions)).toEqual(["1.1.0-beta.1"]);
  });

  /**
   * A recorded definition carries `priority` as its manifest wrote it, and the
   * index refuses any value but 'standard' or 'high', as the manifest does.
   *
   * parseIndexFile(indexWith({ priority: "high" }));    // -> variables[0].priority === "high"
   * parseIndexFile(indexWith({ priority: "urgent" }));  // -> the version left out, naming 'priority'
   */
  it("should read a recorded priority and refuse one that is not 'standard' or 'high'", () => {
    const withPriority = (priority: unknown) => {
      const index = validIndex() as Record<string, any>;
      index.recipes["workflow/task-files"].versions["1.0.0"].variables = [
        { name: "board", type: "string", prompt: "Which board?", description: "The board the task files link to.", example: "Sous", default: "Main", priority },
      ];
      return index;
    };

    for (const value of [VariablePriority.Standard, VariablePriority.High]) {
      const parsed = parseIndexFile(withPriority(value), SOURCE);
      expect(parsed.recipes["workflow/task-files"]!.versions["1.0.0"]!.variables![0]!.priority).toBe(value);
    }

    expect(ignoredBy(withPriority("urgent"))).toEqual({ items: [`entry ${VERSION_PATH}`], reasons: expect.stringContaining("priority") });
  });

  /**
   * A version's `contents` (ADR 0052) lists each item it installs with a content
   * hash; a kind sous does not know is kept, a field a later sous adds is left
   * out and reported, an item without a content hash is left out alone, and an
   * index without the field still reads.
   *
   * parseIndexFile(indexWith({ contents: [{ kind: "skills", name: "resume-task", hash }] }));  // -> contents kept
   * parseIndexFile(indexWith({ contents: [{ kind: "skills", name: "x", hash: "abc" }] }));   // -> that item left out
   */
  it("should read a version's contents, keep an unknown kind, and leave out an item without a content hash", () => {
    const withContents = (contents: unknown) => {
      const index = validIndex() as Record<string, any>;
      index.recipes["workflow/task-files"].versions["1.0.0"].contents = contents;
      return index;
    };
    const items = [
      { kind: "skills", name: "resume-task", hash: HASH },
      { kind: "notebooks", name: "intro", hash: HASH, later: "kept" },
    ];

    expect(parseIndexFile(withContents(items), SOURCE).recipes["workflow/task-files"]!.versions["1.0.0"]!.contents).toEqual([
      items[0],
      { kind: "notebooks", name: "intro", hash: HASH },
    ]);
    expect(ignoredBy(withContents(items)).items).toEqual([`key ${VERSION_PATH}.contents[1].later`]);
    expect(parseIndexFile(validIndex(), SOURCE).recipes["workflow/task-files"]!.versions["1.0.0"]!.contents).toBeUndefined();
    const badHash = withContents([{ kind: "skills", name: "resume-task", hash: "abc" }, items[0]]);
    expect(ignoredBy(badHash).items).toEqual([`entry ${VERSION_PATH}.contents[0]`]);
    expect(parseIndexFile(badHash, SOURCE).recipes["workflow/task-files"]!.versions["1.0.0"]!.contents).toEqual([items[0]]);
  });

  /**
   * A recorded definition carries `allowEmpty` as its manifest wrote it, and the
   * index refuses a value that is not a boolean, as the manifest does.
   *
   * parseIndexFile(indexWith({ allowEmpty: true }));   // -> variables[0].allowEmpty === true
   * parseIndexFile(indexWith({ allowEmpty: "yes" }));  // -> the version left out, naming 'allowEmpty'
   */
  it("should read a recorded allowEmpty and refuse one that is not a boolean", () => {
    const withAllowEmpty = (allowEmpty: unknown) => {
      const index = validIndex() as Record<string, any>;
      index.recipes["workflow/task-files"].versions["1.0.0"].variables = [
        { name: "board", type: "string", prompt: "Which board?", description: "The board the task files link to.", example: "Sous", required: false, allowEmpty },
      ];
      return index;
    };

    const parsed = parseIndexFile(withAllowEmpty(true), SOURCE);
    expect(parsed.recipes["workflow/task-files"]!.versions["1.0.0"]!.variables![0]!.allowEmpty).toBe(true);

    expect(ignoredBy(withAllowEmpty("yes"))).toEqual({ items: [`entry ${VERSION_PATH}`], reasons: expect.stringContaining("allowEmpty") });
  });

  /**
   * Dropping unknown fields does not loosen the known ones: a field this sous
   * defines is still checked in full, next to a field it does not, and the
   * version holding it is left out.
   */
  it("should still check a known field with a bad value beside an unknown one", () => {
    const index = validIndex() as Record<string, any>;
    const version = index.recipes["workflow/task-files"].versions["1.0.0"];
    version.futureField = true;
    version.prerelease = "no";

    expect(ignoredBy(index)).toEqual({ items: [`entry ${VERSION_PATH}`], reasons: expect.stringContaining("prerelease") });
  });

  /**
   * A recipe key is always two segments; a bare namespace is not a recipe.
   */
  it("should leave out a recipe whose key is not namespace and recipe", () => {
    const index = validIndex();
    const { items, reasons } = ignoredBy({
      ...index,
      recipes: { workflow: index.recipes["workflow/task-files"] },
    });
    expect(items).toEqual(["entry recipes.workflow"]);
    expect(reasons).toContain("the key 'workflow': a recipe key must be a namespace and recipe");
  });

  /**
   * A recipe whose namespace the index does not declare could never be
   * resolved, so it is rejected with both names shown.
   */
  it("should reject a recipe in an undeclared namespace", () => {
    const index = validIndex();
    const message = expectRejectMessage({
      ...index,
      namespaces: { core: {} },
    });
    expect(message).toContain("recipes.workflow/task-files:");
    expect(message).toContain("namespace 'workflow', which this index does not declare");
  });

  /**
   * Version keys are exact semantic versions; a range key would make lookups
   * ambiguous.
   */
  it("should leave out a version whose key is not an exact version", () => {
    const index = validIndex();
    const { items, reasons } = ignoredBy({
      ...index,
      recipes: {
        "workflow/task-files": {
          ...index.recipes["workflow/task-files"],
          versions: { "^1.0.0": { hash: HASH, tag: "t", prerelease: false } },
        },
      },
    });
    // With no version left, the recipe goes too.
    expect(items).toEqual(["entry recipes.workflow/task-files.versions.^1.0.0", "entry recipes.workflow/task-files"]);
    expect(reasons).toContain("the key '^1.0.0': must be an exact semantic version");
  });

  /**
   * A version's tag is what the provider actually fetches, so an index
   * publishing a "version" whose tag is a branch name hands `git clone
   * --branch` a moving target: the content behind the pin changes on every
   * push and the pinned hash simply starts failing. The tag has to name the
   * recipe and the version it sits under.
   *
   * { "workflow/task-files": { versions: { "1.0.0": { tag: "main" } } } }
   * // -> rejected, naming 'workflow/task-files@1.0.0'
   */
  it("should reject a version whose tag does not name that recipe and version", () => {
    const index = validIndex();
    const message = expectRejectMessage({
      ...index,
      recipes: {
        "workflow/task-files": {
          ...index.recipes["workflow/task-files"],
          versions: {
            "1.0.0": { hash: HASH, tag: "main", prerelease: false },
          },
        },
      },
    });
    expect(message).toContain("workflow/task-files@1.0.0");
  });

  /**
   * The same check catches a tag borrowed from another recipe in the same
   * repository, which would install the wrong files under the right name.
   */
  it("should reject a version tagged with another recipe's tag", () => {
    const index = validIndex();
    const message = expectRejectMessage({
      ...index,
      recipes: {
        "workflow/task-files": {
          ...index.recipes["workflow/task-files"],
          versions: {
            "1.0.0": { hash: HASH, tag: "core/sous-skills@1.0.0", prerelease: false },
          },
        },
      },
    });
    expect(message).toContain("workflow/task-files@1.0.0");
  });

  /**
   * A recipe with no published versions is not usable and signals a broken
   * release.
   */
  it("should leave out a recipe with no versions", () => {
    const index = validIndex();
    const { items, reasons } = ignoredBy({
      ...index,
      recipes: {
        "workflow/task-files": {
          ...index.recipes["workflow/task-files"],
          versions: {},
        },
      },
    });
    expect(items).toEqual(["entry recipes.workflow/task-files"]);
    expect(reasons).toContain("must list at least one published version");
  });

  /**
   * Hashes are always the prefixed lowercase form, so a bare digest is caught
   * at read time rather than at verification time.
   */
  it("should leave out a version whose hash is not the prefixed lowercase form", () => {
    const index = validIndex();
    const { items, reasons } = ignoredBy({
      ...index,
      recipes: {
        "workflow/task-files": {
          ...index.recipes["workflow/task-files"],
          versions: {
            "1.0.0": { hash: "a".repeat(64), tag: "t", prerelease: false },
          },
        },
      },
    });
    expect(items[0]).toBe(`entry ${VERSION_PATH}`);
    expect(reasons).toContain("a content hash must be written as 'sha256-'");
  });

  /**
   * `prerelease` is not optional; ranges must be able to decide whether to skip
   * a version without re-deriving it.
   */
  it("should leave out a version entry with no prerelease flag", () => {
    const index = validIndex();
    const { items, reasons } = ignoredBy({
      ...index,
      recipes: {
        "workflow/task-files": {
          ...index.recipes["workflow/task-files"],
          versions: { "1.0.0": { hash: HASH, tag: "t" } },
        },
      },
    });
    expect(items[0]).toBe(`entry ${VERSION_PATH}`);
    expect(reasons).toContain("prerelease");
  });

  /**
   * A recipe path must stay inside the repo.
   */
  it("should leave out a recipe whose path escapes the repo root", () => {
    const index = validIndex();
    const { items, reasons } = ignoredBy({
      ...index,
      recipes: {
        "workflow/task-files": {
          ...index.recipes["workflow/task-files"],
          path: "../elsewhere",
        },
      },
    });
    expect(items).toEqual(["entry recipes.workflow/task-files"]);
    expect(reasons).toContain("a recipe path must not contain a '.' or '..' segment");
  });
});

describe("the retired section", () => {
  /** A retired recipe of `validIndex`, with one replacement in another repository. */
  function retiredEntry() {
    return {
      path: "recipes/workflow/old-files",
      description: "The old file workflow.",
      replacements: [
        { key: "workflow/task-files", declared: "workflow/task-files" },
        { key: "tools/files", repo: "github.com/other/recipes", declared: "github://other/recipes/tools/files" },
      ],
      versions: { "0.3.0": { hash: HASH, tag: "workflow/old-files@0.3.0", prerelease: false } },
    };
  }

  /**
   * Retired recipes sit under their own key, with every version they
   * published and the replacements their repository names.
   */
  it("should accept retired recipes with their versions and replacements", () => {
    const index = { ...validIndex(), retired: { "workflow/old-files": retiredEntry() } };

    expect(parseIndexFile(index, SOURCE)).toEqual(index);
  });

  /**
   * A retired recipe's namespace need not be declared any more: the namespace
   * may have been retired with it.
   */
  it("should accept a retired recipe whose namespace is no longer declared", () => {
    const index = { ...validIndex(), retired: { "gone/old": { ...retiredEntry(), versions: { "0.3.0": { hash: HASH, tag: "gone/old@0.3.0", prerelease: false } } } } };

    expect(parseIndexFile(index, SOURCE).retired?.["gone/old"]).toBeDefined();
  });

  /**
   * A retired version's tag names its recipe and version, as a published one's
   * does, and a recipe is never both published and retired.
   */
  it("should reject a wrong tag, and a recipe both published and retired", () => {
    const wrongTag = { ...validIndex(), retired: { "workflow/old-files": { ...retiredEntry(), versions: { "0.3.0": { hash: HASH, tag: "main", prerelease: false } } } } };
    const both = { ...validIndex(), retired: { "workflow/task-files": { ...retiredEntry(), versions: { "0.3.0": { hash: HASH, tag: "workflow/task-files@0.3.0", prerelease: false } } } } };

    expect(expectRejectMessage(wrongTag)).toMatch(/retired\.workflow\/old-files\.versions\.0\.3\.0\.tag/);
    expect(expectRejectMessage(both)).toMatch(/is also listed under 'recipes'/);
  });
});

describe("a version's recommendations", () => {
  /** `validIndex` with `recommends` set on its first published version. */
  function indexRecommending(recommends: unknown[]) {
    const index = validIndex() as Record<string, any>;
    const version = index.recipes["workflow/task-files"].versions["1.0.0"];
    version.depends = [];
    version.subscribes = [];
    version.recommends = recommends;
    return index;
  }

  /**
   * Each recommendation records its key, where it lives, the ref as written,
   * its range and its reason. A whole namespace is recorded by its bare name,
   * with no range.
   *
   * { key: "workflow/sat", declared: "workflow/sat", range: "^1.2.0", reason: "Plans." }
   * { key: "review", repo: "github.com/acme/recipes", declared: "github://acme/recipes/review" }
   */
  it("should read recipe and namespace recommendations, with and without a reason", () => {
    const recommends = [
      { key: "workflow/sat", declared: "workflow/sat", range: "^1.2.0", reason: "Plans the work first." },
      { key: "review", repo: "github.com/acme/recipes", declared: "github://acme/recipes/review" },
    ];

    const parsed = parseIndexFile(indexRecommending(recommends), SOURCE);
    const entry = parsed.recipes["workflow/task-files"]!.versions["1.0.0"]!;

    expect(entry.recommends).toEqual(recommends);
    expect(entry.dependencies).toBeUndefined();
  });

  /**
   * An empty list means the version recommends nothing, and is kept, so it
   * reads differently from an index that never recorded recommendations.
   */
  it("should keep an empty list, and accept a version recorded before recommendations", () => {
    const empty = parseIndexFile(indexRecommending([]), SOURCE);
    expect(empty.recipes["workflow/task-files"]!.versions["1.0.0"]!.recommends).toEqual([]);

    const older = parseIndexFile(validIndex(), SOURCE);
    expect(older.recipes["workflow/task-files"]!.versions["1.0.0"]!.recommends).toBeUndefined();
  });

  /**
   * A recommendation whose key is not a namespace or `namespace/recipe`, which
   * has no `declared`, or whose range is not a range, is left out alone,
   * naming the field.
   */
  it("should leave out a recommendation with a bad key, a missing declared or a bad range", () => {
    const path = `entry ${VERSION_PATH}.recommends[0]`;
    expect(ignoredBy(indexRecommending([{ key: "a/b/c", declared: "a/b/c" }]))).toEqual({ items: [path], reasons: expect.stringContaining("key:") });
    expect(ignoredBy(indexRecommending([{ key: "workflow/sat" }]))).toEqual({ items: [path], reasons: expect.stringContaining("declared:") });
    expect(ignoredBy(indexRecommending([{ key: "workflow/sat", declared: "workflow/sat", range: "soon" }]))).toEqual({
      items: [path],
      reasons: expect.stringContaining("range:"),
    });
  });

  /**
   * A field a later sous adds to a recommendation is left out and reported, as
   * everywhere in the index.
   */
  it("should drop a field it does not define and report it", () => {
    const recommends = [{ key: "workflow/sat", declared: "workflow/sat", priority: 1 }];
    const parsed = parseIndexFile(indexRecommending(recommends), SOURCE);
    expect(parsed.recipes["workflow/task-files"]!.versions["1.0.0"]!.recommends).toEqual([{ key: "workflow/sat", declared: "workflow/sat" }]);
    expect(ignoredBy(indexRecommending(recommends)).items).toEqual([`key ${VERSION_PATH}.recommends[0].priority`]);
  });

  /**
   * Recommendations survive being written and read back.
   *
   * parseIndexFile(JSON.parse(stringifyIndexFile(index)));  // -> the same index
   */
  it("should round-trip through stringifyIndexFile", () => {
    const index = parseIndexFile(
      indexRecommending([{ key: "review", declared: "review", reason: "Catches mistakes." }]),
      SOURCE
    );
    expect(parseIndexFile(JSON.parse(stringifyIndexFile(index)), SOURCE)).toEqual(index);
  });
});

describe("stringifyIndexFile()", () => {
  /**
   * The index is written with every key sorted and a trailing newline, so
   * regenerating it produces a minimal diff.
   *
   * JSON.parse(stringifyIndexFile(index));  // -> the same index
   */
  it("should write sorted, round-trippable JSON", () => {
    const index = parseIndexFile(validIndex(), SOURCE);
    const text = stringifyIndexFile(index);
    expect(text.endsWith("\n")).toBe(true);
    expect(JSON.parse(text)).toEqual(index);
    expect(text.indexOf('"formatVersion"')).toBeLessThan(text.indexOf('"generatedAt"'));
  });
});

describe("indexFileSchema", () => {
  /**
   * The schema is exported for callers that want zod's safeParse result.
   */
  it("should be usable directly through safeParse", () => {
    expect(indexFileSchema.safeParse(validIndex()).success).toBe(true);
    expect(indexFileSchema.safeParse({}).success).toBe(false);
  });
});

describe("a version's manifestFormatVersion and requires", () => {
  /**
   * A version entry may record its manifest's format version and its `requires` block, so a
   * consumer can tell without a download whether its Sous can use the version.
   *
   * parseIndexFile({ ...versions: { "1.0.0": { ..., manifestFormatVersion: 2, requires: { sous: ">=1.9.0" } } } });
   * // -> the entry keeps both fields as written
   */
  it("should read both fields of a version entry", () => {
    const index = validIndex();
    Object.assign(index.recipes["workflow/task-files"].versions["1.0.0"], {
      manifestFormatVersion: 2,
      requires: { sous: ">=1.9.0", plugins: { "@acme/sous-plugin-lint": "^2.0.0" } },
    });

    const { value, ignored } = readIndex(index);
    const entry = value.recipes["workflow/task-files"]!.versions["1.0.0"]!;

    expect(ignored).toEqual([]);
    expect(entry.manifestFormatVersion).toBe(2);
    expect(entry.requires).toEqual({ sous: ">=1.9.0", plugins: { "@acme/sous-plugin-lint": "^2.0.0" } });
  });

  /**
   * Both fields are optional: an entry without them reads as before, so an index written before
   * they existed still parses.
   */
  it("should leave both fields out when an entry does not record them", () => {
    const entry = readIndex(validIndex()).value.recipes["workflow/task-files"]!.versions["1.0.0"]!;

    expect(entry.manifestFormatVersion).toBeUndefined();
    expect(entry.requires).toBeUndefined();
  });

  /**
   * A version entry whose manifestFormatVersion is not a whole number of 1 or more is left out
   * alone, as any unreadable version entry is, and the rest of the index still reads.
   */
  it("should leave out a version whose manifestFormatVersion is not a format version", () => {
    const index = validIndex();
    Object.assign(index.recipes["workflow/task-files"].versions["1.0.0"], { manifestFormatVersion: 0 });

    const { value, ignored } = readIndex(index);

    expect(ignored.map((item) => `${item.kind} ${item.path}`)).toEqual([`entry ${VERSION_PATH}`]);
    expect(Object.keys(value.recipes["workflow/task-files"]!.versions)).toEqual(["1.1.0-beta.1"]);
  });
});

describe("a version's copies", () => {
  const COPIES_HASH = `sha256-${"c".repeat(64)}`;

  /** The index with `copies` set on its 1.0.0 entry. */
  function indexWithCopies(copies: unknown) {
    const index = validIndex();
    Object.assign(index.recipes["workflow/task-files"].versions["1.0.0"], { copies });
    return index;
  }

  /**
   * A version entry may record what its copies bring in: their hash, and one
   * source per copy, with repository-relative patterns, in manifest order.
   *
   * copies: { hash, sources: [{ include: ["docs/**\/*"], exclude: ["docs/adrs/**"] }, { include: ["shared/p.md"] }] }
   * // -> read as written
   */
  it("should read the copies of a version entry", () => {
    const copies = { hash: COPIES_HASH, sources: [{ include: ["docs/**/*"], exclude: ["docs/adrs/**"] }, { include: ["shared/p.md"] }] };
    const { value, ignored } = readIndex(indexWithCopies(copies));

    expect(ignored).toEqual([]);
    expect(value.recipes["workflow/task-files"]!.versions["1.0.0"]!.copies).toEqual(copies);
  });

  /**
   * `copies` is optional: an entry without it reads as before, so an index
   * written before copies existed still parses, and a version with no
   * copies records none.
   */
  it("should leave copies out when an entry does not record them", () => {
    expect(readIndex(validIndex()).value.recipes["workflow/task-files"]!.versions["1.0.0"]!.copies).toBeUndefined();
  });

  /**
   * A version entry whose copies are not valid is left out alone, as any
   * unreadable version entry is: a source with a `..` pattern or no include
   * pattern, a bad hash, or no sources.
   */
  it("should leave out a version whose copies are not valid", () => {
    for (const copies of [
      { hash: COPIES_HASH, sources: [{ include: ["../docs/**"] }] },
      { hash: COPIES_HASH, sources: [{ include: [] }] },
      { hash: COPIES_HASH, sources: [] },
      { hash: "md5-abc", sources: [{ include: ["docs/**"] }] },
      { sources: [{ include: ["docs/**"] }] },
    ]) {
      const { value, ignored } = readIndex(indexWithCopies(copies));

      expect(ignored.map((item) => `${item.kind} ${item.path}`), JSON.stringify(copies)).toEqual([`entry ${VERSION_PATH}`]);
      expect(Object.keys(value.recipes["workflow/task-files"]!.versions)).toEqual(["1.1.0-beta.1"]);
    }
  });

  /**
   * Without `copies`, the entry reads with nothing left out and names no
   * files to fetch beside the recipe's own: what a Sous that predates copies
   * does with the same index.
   */
  it("should give the older outcome without copies", () => {
    expectOlderOutcome({
      content: indexWithCopies({ hash: COPIES_HASH, sources: [{ include: ["docs/**/*"] }] }),
      newContent: [["recipes", "workflow/task-files", "versions", "1.0.0", "copies"]],
      read: (value) => readIndex(value),
      outcome: (index) => index.recipes["workflow/task-files"]!.versions["1.0.0"]!.copies?.sources.flatMap((source) => source.include) ?? [],
      olderOutcome: [],
    });
  });

  /**
   * A release rewriting the index keeps every version's copies as they were,
   * and keeps what a newer Sous wrote inside them.
   */
  it("should keep copies, and what this Sous does not know inside them, through a rewrite", () => {
    const copies = { hash: COPIES_HASH, sources: [{ include: ["docs/**/*"], futureSourceField: true }], futureCopiesField: 1 };
    const index = indexWithCopies(copies);

    expect([...ignoredBy(index).items].sort()).toEqual([
      `key ${VERSION_PATH}.copies.futureCopiesField`,
      `key ${VERSION_PATH}.copies.sources[0].futureSourceField`,
    ]);

    expectIgnoredSurviveRewrite({
      text: JSON.stringify(index),
      read: (text) => readIndex(JSON.parse(text)),
      write: (value, previous) => stringifyIndexFile(value, previous, SOURCE),
    });

    const rewritten = JSON.parse(stringifyIndexFile(parseIndexFile(index, SOURCE), JSON.stringify(index), SOURCE));
    expect(rewritten.recipes["workflow/task-files"].versions["1.0.0"].copies).toEqual(copies);
  });
});
