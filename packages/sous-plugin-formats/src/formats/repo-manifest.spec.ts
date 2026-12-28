import { describe, it, expect } from "vitest";
import YAML from "yaml";
import { embeddedIndexOf, parseRepoManifest, REPO_MANIFEST_HEADER, repoManifestSchema, stringifyRepoManifest } from "./repo-manifest.js";
import { NeedsNewerSousError } from "@sous-io/sous-plugin-api";
import type { IgnoredItem } from "./common.js";
import { isConfigError } from "../../test/errors.js";
import { expectIgnoredSurviveRewrite } from "../../test/support/forward-compat.js";

/** Runs parseRepoManifest, returning the value and what it left out. */
function readManifest(value: unknown) {
  const ignored: IgnoredItem[] = [];
  const manifest = parseRepoManifest(value, SOURCE, (item) => ignored.push(item));
  return { value: manifest, ignored };
}

/**
 * Unit tests for the repo manifest schema (`sous.repo.yaml`).
 */

const SOURCE = "/repo/sous.repo.yaml";
const HASH = `sha256-${"a".repeat(64)}`;

/** A minimal manifest that passes, used as the base for rejection cases. */
function validManifest() {
  return {
    formatVersion: 1,
    name: "the-pantry",
    description: "The official sous recipe repository.",
    contribute: "https://github.com/sous-io/the-pantry/blob/main/CONTRIBUTING.md",
    namespaces: {
      core: { description: "Skills that teach agents about sous itself." },
      workflow: {},
    },
    recipes: ["recipes/core/sous-skills", "recipes/workflow/task-files"],
  };
}

/** Runs parseRepoManifest and returns the ConfigError message, or fails. */
function expectRejectMessage(value: unknown): string {
  try {
    parseRepoManifest(value, SOURCE);
  } catch (error) {
    expect(isConfigError(error)).toBe(true);
    return (error as Error).message;
  }
  throw new Error("expected parseRepoManifest to throw, but it returned");
}

describe("parseRepoManifest()", () => {
  /**
   * A complete manifest exercising every field parses and is returned intact.
   *
   * parseRepoManifest(manifest, "/repo/sous.repo.yaml");  // -> the manifest
   */
  it("should accept a manifest using every field", () => {
    const manifest = validManifest();
    expect(parseRepoManifest(manifest, SOURCE)).toEqual(manifest);
  });

  /**
   * Only `recipes` is required: a manifest naming nothing else, not even a
   * format version, a name or its namespaces, is valid.
   *
   * parseRepoManifest({ recipes: ["recipes/a"] }, SOURCE);  // -> { recipes: ["recipes/a"] }
   */
  it("should accept a manifest holding only recipes", () => {
    expect(parseRepoManifest({ recipes: ["recipes/a"] }, SOURCE)).toEqual({ recipes: ["recipes/a"] });
    expect(parseRepoManifest({ recipes: [] }, SOURCE)).toEqual({ recipes: [] });
  });

  /**
   * A manifest with no `recipes` is rejected, naming the field.
   */
  it("should reject a manifest with no recipes", () => {
    expect(expectRejectMessage({ name: "team" })).toContain("recipes");
  });

  /**
   * `recipes` may be one path written as a string; it is read as a list of
   * one.
   *
   * parseRepoManifest({ recipes: ".sous/recipes/*" }, SOURCE).recipes;  // -> [".sous/recipes/*"]
   */
  it("should read a single recipes string as a list of one", () => {
    expect(parseRepoManifest({ recipes: ".sous/recipes/*" }, SOURCE).recipes).toEqual([".sous/recipes/*"]);
  });

  /**
   * A recipe path may be a glob pattern.
   *
   * parseRepoManifest({ recipes: ["recipes/**", "tools/{a,b}"] }, SOURCE);  // -> accepted
   */
  it("should accept glob patterns as recipe paths", () => {
    const manifest = { recipes: ["recipes/**", "tools/{a,b}", "x/*/y"] };
    expect(parseRepoManifest(manifest, SOURCE)).toEqual(manifest);
  });

  /**
   * Keys in the reserved `x-` extension namespace are accepted and dropped, so
   * a repo may carry metadata sous does not know about.
   */
  it("should accept and drop x- extension keys", () => {
    const manifest = { ...validManifest(), "x-team": { owner: "platform" } };
    const parsed = parseRepoManifest(manifest, SOURCE);
    expect(parsed).not.toHaveProperty("x-team");
    expect(parsed.name).toBe("the-pantry");
  });

  /**
   * An unknown top-level key (a typo, or a key a newer Sous reads) is dropped
   * and reported with its path, so the author still hears about a typo.
   */
  it("should drop an unknown top-level key and report it", () => {
    const { value, ignored } = readManifest({ ...validManifest(), recipies: [] });
    expect(value).toEqual(validManifest());
    expect(ignored).toEqual([{ path: "recipies", kind: "key", reason: "this version of Sous does not know the key 'recipies'" }]);
  });

  /**
   * A newer format version is refused with a message saying a newer Sous is
   * needed, before any other problem.
   */
  it("should refuse a newer formatVersion, naming sous upgrade", () => {
    let caught: unknown;
    try {
      parseRepoManifest({ ...validManifest(), formatVersion: 2, name: "Not Kebab" }, SOURCE);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(NeedsNewerSousError);
    expect((caught as Error).message).toContain("Repo Manifest Format Version 2");
    expect((caught as Error).message).toContain('Run "sous upgrade"');
  });

  /**
   * Repo, namespace and recipe names are lowercase kebab-case.
   */
  it("should reject a name that is not kebab-case", () => {
    expect(expectRejectMessage({ ...validManifest(), name: "Sous_Recipes" })).toContain(
      "name: a repo name must be lowercase kebab-case"
    );
  });

  /**
   * A namespace key that is not kebab-case is rejected, so the key that appears
   * in a ref is always a legal ref segment.
   */
  it("should reject a namespace key that is not kebab-case", () => {
    const message = expectRejectMessage({
      ...validManifest(),
      namespaces: { "Tool Usage": {} },
    });
    expect(message).toContain("namespace name must be lowercase kebab-case");
  });

  /**
   * A recipe path must stay inside the repo, so traversal and absolute paths
   * are rejected.
   */
  it("should reject a recipe path that escapes the repo root", () => {
    for (const bad of ["../elsewhere/recipe", "/etc/recipe", "recipes/../../escape"]) {
      const message = expectRejectMessage({ ...validManifest(), recipes: [bad] });
      expect(message).toContain("recipes[0]: a recipe path must");
    }
  });

  /**
   * Listing the same recipe folder twice is a mistake, and the message names
   * the duplicate.
   */
  it("should reject a duplicated recipe path", () => {
    const message = expectRejectMessage({
      ...validManifest(),
      recipes: ["recipes/a", "recipes/a"],
    });
    expect(message).toContain("recipes[1]: the recipe path 'recipes/a' is listed more than once");
  });

  /**
   * An unknown key inside a namespace declaration is reported with its path, so
   * the author knows exactly which namespace holds it.
   */
  it("should report an unknown key inside a namespace declaration with its path", () => {
    const { ignored } = readManifest({ ...validManifest(), namespaces: { core: { descrption: "typo" } } });
    expect(ignored.map((item) => item.path)).toEqual(["namespaces.core.descrption"]);
  });

  /**
   * An empty contribute pointer is worse than none, so it is rejected.
   */
  it("should reject an empty contribute pointer", () => {
    expect(expectRejectMessage({ ...validManifest(), contribute: "" })).toContain(
      "contribute:"
    );
  });
});

describe("repoManifestSchema", () => {
  /**
   * The schema itself is exported for callers that want zod's safeParse result
   * rather than a thrown ConfigError.
   *
   * repoManifestSchema.safeParse(manifest).success;  // -> true
   */
  it("should be usable directly through safeParse", () => {
    expect(repoManifestSchema.safeParse(validManifest()).success).toBe(true);
    expect(repoManifestSchema.safeParse({}).success).toBe(false);
  });
});

describe("the submissions block", () => {
  /**
   * A repo manifest may say its recipes take no proposals, and where to go
   * instead; `allowed` defaults to true when the block leaves it out.
   *
   * parseRepoManifest({ ..., submissions: { allowed: false, instead: "..." } }, SOURCE);
   * // -> manifest.submissions.allowed === false
   */
  it("should accept a submissions block and default allowed to true", () => {
    const declined = parseRepoManifest(
      { ...validManifest(), submissions: { allowed: false, instead: "Propose it upstream." } },
      SOURCE
    );
    expect(declined.submissions).toEqual({ allowed: false, instead: "Propose it upstream." });

    const bare = parseRepoManifest({ ...validManifest(), submissions: {} }, SOURCE);
    expect(bare.submissions).toEqual({ allowed: true });
  });

  /**
   * An unknown key is dropped and reported; an empty `instead` is rejected,
   * naming the field.
   */
  it("should drop an unknown key and reject an empty instead", () => {
    expect(readManifest({ ...validManifest(), submissions: { allow: false } }).ignored.map((item) => item.path)).toEqual(["submissions.allow"]);
    expect(
      expectRejectMessage({ ...validManifest(), submissions: { allowed: false, instead: "" } })
    ).toMatch(/submissions\.instead/);
  });
});

describe("the retired block", () => {
  /**
   * A retired recipe may name zero, one or several replacements, each in this
   * repository or in another one.
   *
   * retired: { acme/widget: { replacements: [acme/gadget, github://other/recipes/tools/widget] } }
   */
  it("should accept retired recipes with zero or more replacements", () => {
    const manifest = {
      ...validManifest(),
      retired: {
        "workflow/old-files": {},
        "workflow/moved": { replacements: ["workflow/task-files", "github://other/recipes/tools/moved"] },
      },
    };

    expect(parseRepoManifest(manifest, SOURCE)).toEqual(manifest);
  });

  /**
   * A key that is not `namespace/recipe`, or an empty replacement, is
   * rejected, naming the field.
   */
  it("should reject a key that is not a recipe, and an empty replacement", () => {
    expect(expectRejectMessage({ ...validManifest(), retired: { workflow: {} } })).toMatch(/retired/);
    expect(expectRejectMessage({ ...validManifest(), retired: { "workflow/old": { replacements: [" "] } } })).toMatch(
      /retired\.workflow\/old\.replacements/
    );
  });
});

describe("the index setting", () => {
  /**
   * `index` may be `embedded`, `tags`, or the path of a `.json` file relative
   * to the repository root.
   *
   * parseRepoManifest({ index: "tags", recipes: [] }, SOURCE).index;  // -> "tags"
   */
  it("should accept embedded, tags and a json path", () => {
    for (const index of ["embedded", "tags", "published/index.json"]) {
      expect(parseRepoManifest({ index, recipes: [] }, SOURCE).index).toBe(index);
    }
  });

  /**
   * Any other value is rejected, and so is a path that leaves the repository.
   */
  it("should reject another value and a path outside the repository", () => {
    expect(expectRejectMessage({ index: "index.yaml", recipes: [] })).toContain(
      "must be 'embedded', 'tags', or the path of a '.json' file"
    );
    expect(expectRejectMessage({ index: "../index.json", recipes: [] })).toContain("index");
  });
});

describe("the published block", () => {
  /** The published data of one recipe, as an embedded index holds it. */
  function published() {
    return {
      generatedAt: "2026-12-03T10:00:00.000Z",
      generator: "1.2.0",
      namespaces: { tooling: { description: "Team tools." } },
      recipes: {
        "tooling/review-helpers": {
          path: ".sous/recipes/review-helpers",
          versions: { "1.0.0": { hash: HASH, tag: "tooling/review-helpers@1.0.0", prerelease: false } },
        },
      },
    };
  }

  /**
   * A manifest may embed its index under `published:`, holding the same data
   * as `sous.index.json` apart from `formatVersion` and `name`.
   */
  it("should accept a published block", () => {
    const manifest = { recipes: [".sous/recipes/*"], published: published() };
    expect(parseRepoManifest(manifest, SOURCE)).toEqual(manifest);
  });

  /**
   * The published block passes the same checks as an index: a version's tag
   * must name its recipe and version, with the path of the bad field.
   */
  it("should check the published block as an index", () => {
    const bad = published();
    bad.recipes["tooling/review-helpers"].versions["1.0.0"].tag = "main";
    const message = expectRejectMessage({ recipes: [], published: bad });
    expect(message).toContain("published.recipes.tooling/review-helpers.versions.1.0.0.tag");
  });

  /**
   * A published block contradicts an `index` setting naming tags or a file,
   * so the pair is rejected; `index: embedded` agrees with it.
   */
  it("should reject a published block beside index tags or a path", () => {
    expect(expectRejectMessage({ index: "tags", recipes: [], published: published() })).toContain(
      "in the repository's tags"
    );
    expect(expectRejectMessage({ index: "x.json", recipes: [], published: published() })).toContain("in 'x.json'");
    expect(parseRepoManifest({ index: "embedded", recipes: [], published: published() }, SOURCE).index).toBe(
      "embedded"
    );
  });

  /**
   * `embeddedIndexOf` turns the block into a whole index, named by the
   * manifest or, when it names none, by the name given.
   *
   * embeddedIndexOf({ recipes, published }, "widget").name;  // -> "widget"
   */
  it("should give the embedded index as a whole index file", () => {
    const manifest = parseRepoManifest({ recipes: [], published: published() }, SOURCE);
    const index = embeddedIndexOf(manifest, "widget");
    expect(index).toEqual({ formatVersion: 1, name: "widget", ...published() });
    expect(embeddedIndexOf({ ...manifest, name: "team" }, "widget")?.name).toBe("team");
    expect(embeddedIndexOf(parseRepoManifest({ recipes: [] }, SOURCE), "widget")).toBeUndefined();
  });
});

describe("stringifyRepoManifest()", () => {
  /**
   * The file starts with the comments note, writes the hand-edited fields in
   * a fixed order whatever order the object holds them in, then a marker line
   * and the published block with its keys sorted.
   */
  it("should write the header, the hand-edited fields in order, then the published block", () => {
    const manifest = parseRepoManifest(
      {
        recipes: [".sous/recipes/*"],
        name: "team",
        published: {
          recipes: {},
          namespaces: {},
          generator: "1.2.0",
          generatedAt: "2026-12-03T10:00:00.000Z",
        },
        formatVersion: 1,
        namespaces: { tooling: { description: "Team tools." } },
      },
      SOURCE
    );

    expect(stringifyRepoManifest(manifest)).toBe(
      [
        "# Note: Comments are systematically removed from this file.",
        "formatVersion: 1",
        "name: team",
        "namespaces:",
        "  tooling:",
        "    description: Team tools.",
        "recipes:",
        "  - .sous/recipes/*",
        "# Everything below is written by Sous when it publishes recipes. Do not edit it by hand.",
        "published:",
        "  generatedAt: 2026-12-03T10:00:00.000Z",
        "  generator: 1.2.0",
        "  namespaces: {}",
        "  recipes: {}",
        "",
      ].join("\n")
    );
    expect(parseRepoManifest(YAML.parse(stringifyRepoManifest(manifest)), SOURCE)).toEqual(manifest);
  });

  /**
   * Without published data there is no marker line, and what is written reads
   * back as the same manifest.
   */
  it("should leave out the marker without published data, and read back the same", () => {
    const manifest = parseRepoManifest(validManifest(), SOURCE);
    const text = stringifyRepoManifest(manifest);
    expect(text).not.toContain("Everything below");
    expect(parseRepoManifest(YAML.parse(text), SOURCE)).toEqual(manifest);
  });

  /**
   * An extension key (`x-...`) is kept, after the hand-edited fields and
   * before the published data.
   *
   *     stringifyRepoManifest({ recipes: ["a"], "x-team": "docs" })
   *     // -> "...recipes:\n  - a\nx-team: docs\n"
   */
  it("should keep extension keys after the hand-edited fields", () => {
    const text = stringifyRepoManifest({ recipes: ["recipes/a"], "x-team": "docs" });
    expect(text).toBe(`${REPO_MANIFEST_HEADER}\nrecipes:\n  - recipes/a\nx-team: docs\n`);
  });

  /**
   * Given the manifest as it was read, a rewrite keeps the extension keys, the
   * keys a newer Sous reads, and the published entries this Sous cannot read.
   */
  it("should keep what reading the previous manifest left out", () => {
    const previous = {
      ...validManifest(),
      "x-team": "docs",
      laterKey: { any: "thing" },
      namespaces: { core: { description: "Core.", laterField: 1 }, workflow: {} },
    };
    expectIgnoredSurviveRewrite({
      text: YAML.stringify(previous),
      read: (text) => readManifest(YAML.parse(text)),
      write: (value, text) => stringifyRepoManifest(value, YAML.parse(text), SOURCE),
      parseText: (text) => YAML.parse(text),
    });
  });

  /** A previous manifest in a newer format version is never replaced. */
  it("should refuse to replace a manifest in a newer format version", () => {
    expect(() => stringifyRepoManifest(validManifest(), { ...validManifest(), formatVersion: 2 }, SOURCE)).toThrow(NeedsNewerSousError);
  });
});
