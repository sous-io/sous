import { describe, it, expect } from "vitest";
import {
  parseRecipeManifest,
  possibleContentKinds,
  recipeManifestKey,
  recipeManifestSchema,
  recommendationsOf,
} from "./recipe-manifest.js";
import type { DependencyRefChecker } from "./recipe-manifest.js";
import { VariablePriority } from "../types.js";
import { isConfigError } from "../../test/errors.js";

/**
 * Unit tests for the recipe manifest schema (`sous.recipe.yaml`), including its
 * dependency lists, content groups and variable definitions.
 */

const SOURCE = "/repo/recipes/workflow/task-files/sous.recipe.yaml";

/**
 * A stand-in for the manifest check `refs.resolver` supplies: it refuses the
 * forms refs refuse in a manifest, with refs' own wording, so these tests cover
 * how this module carries the message, not the ref grammar.
 */
const standInRefChecker: DependencyRefChecker = (ref) => {
  if (ref.startsWith("@")) throw new Error("refs take no '@' prefix");
  if (/^[a-z-]+:[^/]/.test(ref)) throw new Error("a short name is a project's own label, not a published location");
  if (ref.startsWith("local://")) throw new Error("a local path is not a published location");
  if (/^[a-z-]+@/.test(ref)) throw new Error("namespaces are not versioned");
};

/** A minimal manifest that passes, used as the base for rejection cases. */
function validManifest() {
  return {
    formatVersion: 1,
    namespace: "workflow",
    name: "task-files",
    version: "1.2.0",
    description: "Per-branch task file workflow.",
    contents: [{ kind: "skills", include: ["skills/**/*.md"] }],
  };
}

/** Runs parseRecipeManifest and returns the ConfigError message, or fails. */
function expectRejectMessage(value: unknown, check?: DependencyRefChecker): string {
  try {
    parseRecipeManifest(value, SOURCE, check);
  } catch (error) {
    expect(isConfigError(error)).toBe(true);
    return (error as Error).message;
  }
  throw new Error("expected parseRecipeManifest to throw, but it returned");
}

/** Runs parseRecipeManifest and returns the manifest with every warning it reported. */
function parseWithWarnings(value: unknown, check?: DependencyRefChecker) {
  const warnings: string[] = [];
  const manifest = parseRecipeManifest(value, SOURCE, check, (message) => warnings.push(message));
  return { manifest, warnings };
}

/**
 * Fills in the two documentation fields every definition must carry, so a test
 * about some other field does not have to restate them.
 */
function variable(fields: Record<string, unknown>) {
  const options = (fields.validate as { enum?: string[] } | undefined)?.enum;
  const example =
    fields.type === "number"
      ? 1
      : fields.type === "boolean"
        ? true
        : fields.type === "enum"
          ? (options?.[0] ?? "fast")
          : "sample-answer";
  return {
    description: "What this variable is for, in a sentence.",
    example,
    ...fields,
  };
}

/** Builds a manifest carrying exactly one variable definition. */
function withVariable(fields: Record<string, unknown>) {
  return { ...validManifest(), variables: [variable(fields)] };
}

describe("parseRecipeManifest()", () => {
  /**
   * A manifest exercising every field parses, and the optional fields with
   * defaults come back filled in.
   */
  it("should accept a manifest using every field", () => {
    const manifest = {
      ...validManifest(),
      depends: ["core/sous-skills@^1.0.0", "communication/control-flow"],
      subscribes: ["github://sous-io/sous-recipes/quality/reviews@~2.1"],
      contents: [
        { kind: "skills", include: ["skills/**/*.md"], exclude: ["skills/**/draft-*.md"] },
        { kind: "memories", include: ["memories/*.md"] },
        { kind: "config", include: ["config/510-task-files.json"] },
      ],
      variables: [
        {
          name: "taskFileRoot",
          env: "SOUS_VAR_TASK_FILE_ROOT",
          type: "path",
          prompt: "Where should task files live?",
          description: "One file per git branch is written here.",
          example: ".sous/tasks",
          default: ".sous/tasks",
          required: true,
          secret: false,
          scope: "shared",
          validate: { minLength: 1, maxLength: 200, pattern: "^[^\\s]+$" },
        },
        {
          name: "ticketSystem",
          type: "enum",
          prompt: "Which ticket system do you use?",
          description: "Decides which ticket identifiers the skills expect.",
          example: "github",
          default: "github",
          validate: { enum: ["github", "jira", "linear"] },
        },
      ],
    };
    const parsed = parseRecipeManifest(manifest, SOURCE);
    expect(parsed.name).toBe("task-files");
    expect(parsed.variables?.[1]?.required).toBe(true);
    expect(parsed.variables?.[1]?.secret).toBe(false);
    expect(parsed.variables?.[1]?.scope).toBe("shared");
  });

  /**
   * A curated bundle contributes no files of its own, so `contents` may be
   * omitted and defaults to an empty list.
   *
   * parseRecipeManifest({ ..., subscribes: [...] }).contents;  // -> []
   */
  it("should default contents to an empty list for a curated bundle", () => {
    const manifest = {
      formatVersion: 1,
      namespace: "workflow",
      name: "everything",
      version: "1.0.0",
      subscribes: ["workflow/task-files", "workflow/github-projects"],
    };
    expect(parseRecipeManifest(manifest, SOURCE).contents).toEqual([]);
  });

  /**
   * Keys in the reserved `x-` extension namespace are accepted and dropped.
   */
  it("should accept and drop x- extension keys", () => {
    const parsed = parseRecipeManifest(
      { ...validManifest(), "x-maintainer": "platform" },
      SOURCE
    );
    expect(parsed).not.toHaveProperty("x-maintainer");
  });

  /**
   * An unknown top-level key is dropped with a warning naming the file and the
   * key, so a manifest written for a newer sous still reads here.
   *
   * { ...manifest, dependencies: [] }
   * // -> manifest without `dependencies`; one warning naming 'dependencies'
   */
  it("should drop an unknown top-level key with a warning", () => {
    const { manifest, warnings } = parseWithWarnings({ ...validManifest(), dependencies: [] });
    expect(manifest).not.toHaveProperty("dependencies");
    expect(warnings).toEqual([
      `The recipe manifest at ${SOURCE} has the key 'dependencies' at the top level, which this ` +
        `version of sous does not know, so it was ignored. Check its spelling, or update sous if ` +
        `the key is newer than this version.`,
    ]);
  });

  /**
   * An unknown key never hides a real problem: the rest of the manifest is
   * still checked, and its errors still fail the parse.
   */
  it("should still reject a real problem beside an unknown key", () => {
    const message = expectRejectMessage({ ...validManifest(), dependencies: [], version: "^1.2.0" });
    expect(message).toContain("version: must be an exact semantic version");
    expect(message).not.toContain("dependencies");
  });

  /**
   * An unknown key inside a content group, which a manifest may also write as
   * an expression, is dropped with a warning naming its path.
   */
  it("should drop an unknown key inside a content group with a warning", () => {
    const { manifest, warnings } = parseWithWarnings({
      ...validManifest(),
      contents: [{ kind: "skills", include: ["skills/**/*.md"], priority: 1 }],
    });
    expect(manifest.contents).toEqual([{ kind: "skills", include: ["skills/**/*.md"] }]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("the key 'priority' under 'contents[0]'");
  });

  /**
   * Without a warning callback the unknown key is still dropped, never refused.
   */
  it("should drop an unknown key when nobody listens for warnings", () => {
    expect(parseRecipeManifest({ ...validManifest(), dependencies: [] }, SOURCE)).not.toHaveProperty("dependencies");
  });

  /**
   * A recipe's version is exact, never a range; the version a subscriber gets
   * is chosen by resolving ranges against published versions.
   */
  it("should reject a version that is a range", () => {
    expect(expectRejectMessage({ ...validManifest(), version: "^1.2.0" })).toContain(
      "version: must be an exact semantic version"
    );
  });

  /**
   * `recipeManifestKey` composes the identity used by the index, the lockfile
   * and a project's subscriptions.
   *
   * recipeManifestKey(manifest);  // -> "workflow/task-files"
   */
  it("should expose the recipe key as namespace and name", () => {
    expect(recipeManifestKey(parseRecipeManifest(validManifest(), SOURCE))).toBe(
      "workflow/task-files"
    );
  });

  /**
   * A recipe that is not published yet needs no version, and a recipe may
   * leave its namespace to be worked out from where it lives; both fields are
   * then absent from the parsed manifest.
   *
   * parseRecipeManifest({ formatVersion: 1, name: "review-helpers" }, source);
   * // -> { formatVersion: 1, name: "review-helpers", contents: [] }
   */
  it("should accept a manifest with no namespace and no version", () => {
    const parsed = parseRecipeManifest({ formatVersion: 1, name: "review-helpers" }, SOURCE);
    expect(parsed).toEqual({ formatVersion: 1, name: "review-helpers", contents: [] });
  });

  /**
   * A manifest with no namespace has no key yet, so asking for one is an
   * error that says what to add.
   *
   * recipeManifestKey({ name: "review-helpers", ... });  // -> throws a ConfigError
   */
  it("should refuse a key for a manifest with no namespace", () => {
    const parsed = parseRecipeManifest({ formatVersion: 1, name: "review-helpers" }, SOURCE);
    expect(() => recipeManifestKey(parsed)).toThrow(/names no namespace/);
  });
});

describe("recipe manifest dependency lists", () => {
  /**
   * Both `depends` and `subscribes` hold ref strings, validated by the same
   * parser the command line uses, so the manifest and the CLI never disagree.
   */
  it("should accept every ref shape in depends and subscribes", () => {
    const manifest = {
      ...validManifest(),
      depends: ["workflow", "workflow/task-files", "workflow/task-files@^1.0.0"],
      subscribes: [
        "github://sous-io/sous-recipes/core/sous-skills@>=1.0.0 <2.0.0",
        "gitlab://gitlab.example.com/group/subgroup/project/quality/reviews",
      ],
    };
    expect(parseRecipeManifest(manifest, SOURCE).depends).toHaveLength(3);
    expect(parseRecipeManifest(manifest, SOURCE).subscribes).toHaveLength(2);
  });

  /**
   * A short name is a consuming project's own label for a repository, so it
   * cannot name anything in a published manifest.
   */
  it("should reject the consumer-side repo qualifier", () => {
    const message = expectRejectMessage({
      ...validManifest(),
      depends: ["sous-recipes:workflow/task-files"],
    }, standInRefChecker);
    expect(message).toContain("depends[0]:");
    expect(message).toContain("short name");
  });

  /**
   * A local path is a convenience on one machine, never a location a published
   * recipe can point at.
   */
  it("should reject a local locator", () => {
    const message = expectRejectMessage({
      ...validManifest(),
      depends: ["local://var/recipes/workflow/task-files"],
    }, standInRefChecker);
    expect(message).toContain("not a published location");
  });

  /**
   * A bad ref is reported with the ref parser's own message, so the author sees
   * the grammar rather than a bare "invalid string".
   */
  it("should reject a bad ref with the ref parser's message", () => {
    const message = expectRejectMessage({ ...validManifest(), depends: ["@workflow"] }, standInRefChecker);
    expect(message).toContain("depends[0]:");
    expect(message).toContain("refs take no '@' prefix");
  });

  /**
   * A version range on a namespace ref is rejected here too, since namespaces
   * are not versioned.
   */
  it("should reject a range on a namespace ref", () => {
    expect(expectRejectMessage({ ...validManifest(), subscribes: ["workflow@^1.0.0"] }, standInRefChecker)).toContain(
      "namespaces are not versioned"
    );
  });

  /**
   * Listing the same target twice is a mistake, and the message names the list
   * and the duplicate.
   */
  it("should reject a duplicated dependency", () => {
    const message = expectRejectMessage({
      ...validManifest(),
      depends: ["workflow/task-files", "workflow/task-files"],
    });
    expect(message).toContain("depends[1]: 'workflow/task-files' is listed more than once");
  });
});

describe("recipe manifest recommendations", () => {
  /**
   * `recommends` takes a ref, or an object with the ref and an optional reason,
   * and keeps each entry as written.
   *
   * recommends: ["workflow/sat", { ref: "review" }, { ref: "github://...", reason: "Pairs well." }]
   */
  it("should accept string and object entries, with or without a reason", () => {
    const recommends = [
      "workflow/sat@^1.0.0",
      { ref: "review" },
      { ref: "github://sous-io/sous-recipes/core/sous-skills", reason: "Teaches the agent sous." },
    ];
    const { manifest, warnings } = parseWithWarnings({ ...validManifest(), recommends }, standInRefChecker);
    expect(manifest.recommends).toEqual(recommends);
    expect(warnings).toEqual([]);
  });

  /**
   * A whole namespace may be recommended, as `subscribes` may name one.
   */
  it("should accept a namespace ref in either form", () => {
    const manifest = parseRecipeManifest(
      { ...validManifest(), recommends: ["review", { ref: "quality", reason: "Checks." }] },
      SOURCE,
      standInRefChecker
    );
    expect(manifest.recommends).toHaveLength(2);
  });

  /**
   * A bad ref is refused with the ref checker's own message, in either form,
   * naming where it sits.
   */
  it("should reject a bad ref in a string or an object entry", () => {
    const asString = expectRejectMessage({ ...validManifest(), recommends: ["@workflow"] }, standInRefChecker);
    expect(asString).toContain("recommends[0]:");
    expect(asString).toContain("refs take no '@' prefix");

    const asObject = expectRejectMessage(
      { ...validManifest(), recommends: [{ ref: "local://var/recipes/x" }] },
      standInRefChecker
    );
    expect(asObject).toContain("recommends[0].ref:");
    expect(asObject).toContain("not a published location");
  });

  /**
   * An entry that is neither a ref nor an object, or an object with no ref, is
   * refused, saying what an entry may be.
   */
  it("should reject an entry that is neither a ref nor an object with a ref", () => {
    expect(expectRejectMessage({ ...validManifest(), recommends: [3] })).toContain(
      "recommends[0]: must be a ref, or an object with a 'ref' and an optional 'reason'"
    );
    expect(expectRejectMessage({ ...validManifest(), recommends: [{ reason: "Why not." }] })).toContain(
      "recommends[0]: must be a ref, or an object with a 'ref' and an optional 'reason'"
    );
  });

  /**
   * The same target listed twice is refused, whichever form each entry takes.
   */
  it("should reject the same target listed twice across forms", () => {
    const message = expectRejectMessage({
      ...validManifest(),
      recommends: ["workflow/sat", { ref: "workflow/sat", reason: "Again." }],
    });
    expect(message).toContain("recommends[1]: 'workflow/sat' is listed more than once in 'recommends'");
  });

  /**
   * An unknown key in an object entry is dropped with a warning, like any
   * other unknown manifest key.
   */
  it("should drop an unknown key in an object entry with a warning", () => {
    const { manifest, warnings } = parseWithWarnings({
      ...validManifest(),
      recommends: [{ ref: "workflow/sat", why: "x" }],
    });
    expect(manifest.recommends).toEqual([{ ref: "workflow/sat" }]);
    expect(warnings[0]).toContain("the key 'why' under 'recommends[0]'");
  });
});

describe("recommendationsOf()", () => {
  /**
   * Reads every entry as `{ ref, reason? }`, trimming the ref.
   *
   * recommendationsOf({ recommends: [" a/b ", { ref: "c", reason: "r" }] })
   * // -> [{ ref: "a/b" }, { ref: "c", reason: "r" }]
   */
  it("should read both forms as one shape", () => {
    expect(
      recommendationsOf({ recommends: [" workflow/sat ", { ref: "review" }, { ref: "quality", reason: "Checks." }] })
    ).toEqual([{ ref: "workflow/sat" }, { ref: "review" }, { ref: "quality", reason: "Checks." }]);
  });

  /**
   * A manifest with no `recommends` recommends nothing.
   */
  it("should return an empty list when there is no recommends list", () => {
    expect(recommendationsOf({})).toEqual([]);
  });
});

describe("recipe manifest contents", () => {
  /**
   * Kinds are open: a plugin registers a kind, so the manifest accepts any
   * kind name, and whether anything registered it is judged later.
   *
   * parseRecipeManifest({ ..., contents: [{ kind: "claude-code-plugin", ... }] });  // parses
   */
  it("should accept a kind no built-in plugin registers", () => {
    const parsed = parseRecipeManifest(
      { ...validManifest(), contents: [{ kind: "claude-code-plugin", include: ["plugin/**"] }] },
      SOURCE
    );

    expect(parsed.contents).toEqual([{ kind: "claude-code-plugin", include: ["plugin/**"] }]);
  });

  /** A kind is still a name: lowercase words joined by hyphens. */
  it("should reject a kind that is not a kind name", () => {
    const message = expectRejectMessage({
      ...validManifest(),
      contents: [{ kind: "Scripts Here", include: ["scripts/*.sh"] }],
    });
    expect(message).toContain("contents[0]");
  });

  /**
   * Expressions are evaluated when a subscriber's config is built, so a
   * manifest may write one for a whole group, for a kind, and for any item
   * of include and exclude.
   *
   * contents:
   *   - $if: { expr: "harness.id == 'claude-code'", then: { kind: skills, include: [claude/**] } }
   *   - kind: skills
   *     include: [skills/**, { $if: "jiraEnabled", then: jira/** }]
   *     exclude: [{ $if: { expr: "jiraEnabled != true", then: skills/jira-* } }]
   */
  it("should accept expressions on a group, on include items and on exclude items", () => {
    const contents = [
      { $if: { expr: "harness.id == 'claude-code'", then: { kind: "skills", include: ["claude/**"] } } },
      {
        kind: { $expr: "'skills'" },
        include: ["skills/**", { $if: { expr: "jiraEnabled", then: "jira/**" } }],
        exclude: [{ $if: { expr: "jiraEnabled != true", then: "skills/jira-*/**" } }],
      },
    ];

    expect(parseRecipeManifest({ ...validManifest(), contents }, SOURCE).contents).toEqual(contents);
  });

  /** Inline content needs a path, which is the path it is treated as having. */
  it("should accept inline content with a path, and reject it without one", () => {
    const inline = { $inline: "# Hello", path: "skills/hello/SKILL.md" };

    expect(
      parseRecipeManifest({ ...validManifest(), contents: [{ kind: "skills", include: [inline] }] }, SOURCE).contents
    ).toEqual([{ kind: "skills", include: [inline] }]);
    expect(
      expectRejectMessage({ ...validManifest(), contents: [{ kind: "skills", include: [{ $inline: "# Hello" }] }] })
    ).toContain("contents[0]");
  });

  /**
   * A content group with no include patterns contributes nothing, which is
   * almost certainly a mistake.
   */
  it("should reject a content group with no include patterns", () => {
    expect(
      expectRejectMessage({ ...validManifest(), contents: [{ kind: "skills", include: [] }] })
    ).toContain("must list at least one include pattern");
  });

  /**
   * Include and exclude patterns are relative to the recipe folder and may not
   * escape it, so a manifest can never reach into the rest of the repo.
   */
  it("should reject include and exclude patterns that escape the recipe folder", () => {
    expect(
      expectRejectMessage({
        ...validManifest(),
        contents: [{ kind: "skills", include: ["../../etc/**"] }],
      })
    ).toContain("contents[0].include[0]: an include pattern must not contain");
    expect(
      expectRejectMessage({
        ...validManifest(),
        contents: [{ kind: "skills", include: ["**/*.md"], exclude: ["/etc/passwd"] }],
      })
    ).toContain("contents[0].exclude[0]: an exclude pattern must be relative");
  });
});

describe("recipe manifest edits", () => {
  /**
   * Only the outer shape is checked: a list of objects holding `file` and an
   * operation, or a file-less operation. The editor checks the operations.
   */
  it("should accept edits with a file, file-less operations and expressions", () => {
    const edits = [
      { file: ".claude/settings.json", set: { path: "env.MODE", value: "strict" } },
      { ensureDirectoryExists: { path: "docs/context" } },
      { $if: { expr: "harness.id == 'codex'", then: { file: ".codex/config.toml", set: { path: "a", value: 1 } } } },
    ];

    expect(parseRecipeManifest({ ...validManifest(), edits }, SOURCE).edits).toEqual(edits);
  });

  /** An entry naming no operation does nothing, so it is refused. */
  it("should reject an edit that names no operation", () => {
    expect(expectRejectMessage({ ...validManifest(), edits: [{ file: "a.json" }] })).toContain("names no operation");
  });
});

describe("possibleContentKinds()", () => {
  /** Every kind a manifest could give, literal or inside an expression's branches. */
  it("should list literal kinds and the kinds inside expressions", () => {
    expect(
      possibleContentKinds([
        { kind: "skills", include: ["a"] },
        { $if: { expr: "x", then: { kind: "notes", include: ["b"] } }, $else: { kind: "memories", include: ["c"] } },
        { kind: { $if: [{ expr: "y", then: "claude-code-plugin" }] }, include: ["d"] },
      ])
    ).toEqual(["skills", "notes", "memories", "claude-code-plugin"]);
  });
});

describe("recipe manifest variable definitions", () => {
  /**
   * Omitted flags take their documented defaults: an answer is required, is not
   * a secret, and is written to the shared, committed env file.
   *
   * parsed.variables[0];  // -> { ..., required: true, secret: false, scope: "shared" }
   */
  it("should apply the documented defaults", () => {
    const parsed = parseRecipeManifest(
      withVariable({ name: "apiUrl", type: "url", prompt: "API base URL?" }),
      SOURCE
    );
    expect(parsed.variables?.[0]).toMatchObject({
      required: true,
      secret: false,
      scope: "shared",
    });
  });

  /**
   * Variable names are camelCase and environment variable names are upper snake
   * case, matching the project's existing conventions.
   */
  it("should reject a bad variable name or environment variable name", () => {
    expect(
      expectRejectMessage(withVariable({ name: "api_url", type: "string", prompt: "?" }))
    ).toContain("variables[0].name: a variable name must be camelCase");
    expect(
      expectRejectMessage(
        withVariable({ name: "apiUrl", env: "apiUrl", type: "string", prompt: "?" })
      )
    ).toContain("variables[0].env: an environment variable name must be upper snake case");
  });

  /**
   * A question with no text cannot be asked.
   */
  it("should reject an empty prompt", () => {
    expect(
      expectRejectMessage(withVariable({ name: "apiUrl", type: "string", prompt: "" }))
    ).toContain("variables[0].prompt: must not be empty");
  });

  /**
   * An enum variable is unanswerable without its options.
   */
  it("should reject an enum variable with no options", () => {
    expect(
      expectRejectMessage(withVariable({ name: "mode", type: "enum", prompt: "Mode?" }))
    ).toContain("variables[0].validate.enum: a variable of type 'enum' must list its options");
  });

  /**
   * A published variable has to explain itself, so a consumer who is asked the
   * one-line question can tell what it means and what a real answer looks like.
   * Both messages say why the field is required rather than reporting a type.
   */
  it("should reject a variable with no description and no example", () => {
    const message = expectRejectMessage({
      ...validManifest(),
      variables: [{ name: "apiUrl", type: "url", prompt: "API base URL?" }],
    });
    expect(message).toContain(
      "variables[0].description: is required: every published variable must explain itself"
    );
    expect(message).toContain(
      "variables[0].example: is required: every published variable must show what a real answer looks like"
    );
  });

  /**
   * An empty description is the same omission written differently.
   */
  it("should reject an empty description", () => {
    expect(
      expectRejectMessage(
        withVariable({ name: "apiUrl", type: "url", prompt: "?", description: "" })
      )
    ).toContain("variables[0].description: must not be empty");
  });

  /**
   * An example is checked exactly as a default is: it must match the declared
   * type, and for an enum it must be one of the listed options.
   */
  it("should reject an example that contradicts the type or the options", () => {
    expect(
      expectRejectMessage(
        withVariable({ name: "retries", type: "number", prompt: "?", example: "three" })
      )
    ).toContain("variables[0].example: must be a number");
    expect(
      expectRejectMessage(
        withVariable({
          name: "mode",
          type: "enum",
          prompt: "?",
          example: "turbo",
          validate: { enum: ["fast", "slow"] },
        })
      )
    ).toContain("variables[0].example: must be one of the options");
  });

  /**
   * A default must match the declared type, and for an enum it must be one of
   * the listed options.
   */
  it("should reject a default that contradicts the type or the options", () => {
    expect(
      expectRejectMessage(
        withVariable({ name: "retries", type: "number", prompt: "?", default: "three" })
      )
    ).toContain("variables[0].default: must be a number");
    expect(
      expectRejectMessage(
        withVariable({
          name: "mode",
          type: "enum",
          prompt: "?",
          default: "turbo",
          validate: { enum: ["fast", "slow"] },
        })
      )
    ).toContain("variables[0].default: must be one of the options");
  });

  /**
   * A secret answer is written to the gitignored `.sous/.env.local`, so
   * declaring it shared is a contradiction that would leak the value.
   */
  it("should reject a secret variable declared as shared", () => {
    const message = expectRejectMessage(
      withVariable({
        name: "apiToken",
        type: "string",
        prompt: "?",
        secret: true,
        scope: "shared",
      })
    );
    expect(message).toContain("variables[0].scope:");
    expect(message).toContain("must be 'local'");
  });

  /**
   * A secret variable that leaves `scope` out is scoped local, so its answer
   * stays out of the committed `.sous/.env`; a variable that is not a secret
   * still defaults to shared.
   *
   * withVariable({ ..., secret: true }).variables[0].scope;  // -> "local"
   * withVariable({ ... }).variables[0].scope;                // -> "shared"
   */
  it("should scope a secret variable with no scope as local", () => {
    const secret = parseRecipeManifest(
      withVariable({ name: "apiToken", type: "string", prompt: "?", secret: true }),
      SOURCE
    );
    expect(secret.variables?.[0]?.scope).toBe("local");

    const plain = parseRecipeManifest(
      withVariable({ name: "teamName", type: "string", prompt: "?" }),
      SOURCE
    );
    expect(plain.variables?.[0]?.scope).toBe("shared");
  });

  /**
   * A secret variable scoped local is fine.
   */
  it("should accept a secret variable scoped local", () => {
    const parsed = parseRecipeManifest(
      withVariable({
        name: "apiToken",
        type: "string",
        prompt: "?",
        secret: true,
        scope: "local",
      }),
      SOURCE
    );
    expect(parsed.variables?.[0]?.scope).toBe("local");
  });

  /**
   * `priority` says whether subscribing asks a variable that has a default. It
   * reads 'standard' or 'high' as the enum's values, and nothing is filled in
   * when it is left out, so a release copies it to the index only when written.
   *
   * withVariable({ ..., priority: "high" }).variables[0].priority;  // -> VariablePriority.High
   * withVariable({ ... }).variables[0].priority;                    // -> undefined
   */
  it("should read 'standard' and 'high' as the priority, and leave it out when absent", () => {
    for (const value of [VariablePriority.Standard, VariablePriority.High]) {
      const { manifest, warnings } = parseWithWarnings(
        withVariable({ name: "teamName", type: "string", prompt: "Team?", default: "my-team", priority: value })
      );
      expect(manifest.variables?.[0]?.priority).toBe(value);
      expect(warnings).toEqual([]);
    }

    const parsed = parseRecipeManifest(withVariable({ name: "teamName", type: "string", prompt: "Team?" }), SOURCE);
    expect(parsed.variables?.[0]).not.toHaveProperty("priority");
  });

  /**
   * Any other priority is refused, naming the field.
   *
   * withVariable({ ..., priority: "urgent" });  // -> ConfigError: variables[0].priority: ...
   */
  it("should reject a priority other than 'standard' or 'high'", () => {
    for (const value of ["urgent", "High", true]) {
      const message = expectRejectMessage(withVariable({ name: "teamName", type: "string", prompt: "Team?", priority: value }));
      expect(message).toContain("variables[0].priority:");
    }
  });

  /**
   * `allowEmpty` says whether an empty answer is valid. Only a boolean is read,
   * and nothing is filled in when it is left out, so it means false and a release
   * copies it to the index only when written.
   *
   * withVariable({ ..., allowEmpty: true }).variables[0].allowEmpty;  // -> true
   * withVariable({ ... }).variables[0].allowEmpty;                    // -> undefined
   * withVariable({ ..., allowEmpty: "yes" });                         // -> ConfigError naming allowEmpty
   */
  it("should read allowEmpty as a boolean, leave it out when absent, and refuse anything else", () => {
    for (const value of [true, false]) {
      const { manifest, warnings } = parseWithWarnings(
        withVariable({ name: "teamName", type: "string", prompt: "Team?", required: false, allowEmpty: value })
      );
      expect(manifest.variables?.[0]?.allowEmpty).toBe(value);
      expect(warnings).toEqual([]);
    }

    const parsed = parseRecipeManifest(withVariable({ name: "teamName", type: "string", prompt: "Team?" }), SOURCE);
    expect(parsed.variables?.[0]).not.toHaveProperty("allowEmpty");

    expect(expectRejectMessage(withVariable({ name: "teamName", type: "string", prompt: "Team?", allowEmpty: "yes" }))).toContain("variables[0].allowEmpty:");
  });

  /**
   * A pattern that is not a compilable regular expression is rejected before it
   * can fail at question time.
   */
  it("should reject an uncompilable validation pattern", () => {
    expect(
      expectRejectMessage(
        withVariable({ name: "apiUrl", type: "string", prompt: "?", validate: { pattern: "[" } })
      )
    ).toContain("variables[0].validate.pattern: must be a valid regular expression");
  });

  /**
   * Inverted bounds can never be satisfied, so they are rejected.
   */
  it("should reject inverted length and value bounds", () => {
    expect(
      expectRejectMessage(
        withVariable({
          name: "apiUrl",
          type: "string",
          prompt: "?",
          validate: { minLength: 10, maxLength: 2 },
        })
      )
    ).toContain("variables[0].validate.maxLength: must not be smaller than");
    expect(
      expectRejectMessage(
        withVariable({
          name: "retries",
          type: "number",
          prompt: "?",
          validate: { min: 10, max: 2 },
        })
      )
    ).toContain("variables[0].validate.max: must not be smaller than");
  });

  /**
   * A name or an environment variable claimed twice inside one recipe is an
   * ambiguity, so both are rejected with the offending index named.
   */
  it("should reject duplicate variable names and duplicate environment variables", () => {
    const duplicateName = expectRejectMessage({
      ...validManifest(),
      variables: [
        variable({ name: "apiUrl", type: "string", prompt: "?" }),
        variable({ name: "apiUrl", type: "url", prompt: "?" }),
      ],
    });
    expect(duplicateName).toContain("variables[1].name: the variable 'apiUrl' is defined more than once");

    const duplicateEnv = expectRejectMessage({
      ...validManifest(),
      variables: [
        variable({ name: "apiUrl", env: "SHARED_NAME", type: "string", prompt: "?" }),
        variable({ name: "apiKey", env: "SHARED_NAME", type: "string", prompt: "?" }),
      ],
    });
    expect(duplicateEnv).toContain("variables[1].env: the environment variable 'SHARED_NAME'");
  });

  /**
   * An unknown key inside a variable definition is dropped, with a warning
   * naming its full path.
   */
  it("should drop an unknown key inside a variable definition with a warning", () => {
    const { manifest, warnings } = parseWithWarnings(
      withVariable({ name: "apiUrl", type: "string", prompt: "?", secrit: true })
    );
    expect(manifest.variables?.[0]).not.toHaveProperty("secrit");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("the key 'secrit' under 'variables[0]'");
  });
});

describe("recipeManifestSchema", () => {
  /**
   * The schema is exported for callers that want zod's safeParse result rather
   * than a thrown ConfigError.
   */
  it("should be usable directly through safeParse", () => {
    expect(recipeManifestSchema.safeParse(validManifest()).success).toBe(true);
    expect(recipeManifestSchema.safeParse({}).success).toBe(false);
  });
});

describe("the recipe submissions block", () => {
  /**
   * A recipe manifest may carry its own submissions block, which covers that
   * recipe alone.
   */
  it("should accept a submissions block on a recipe", () => {
    const manifest = parseRecipeManifest(
      { ...validManifest(), submissions: { allowed: false, instead: "Edit it upstream." } },
      SOURCE
    );
    expect(manifest.submissions).toEqual({ allowed: false, instead: "Edit it upstream." });
  });
});

describe("the recipe plugin and requires blocks", () => {
  it("should accept a plugin bundle with its types and the npm plugins a recipe requires", () => {
    const manifest = parseRecipeManifest(
      {
        ...validManifest(),
        plugin: { bundle: "plugin/index.js", types: "plugin/index.d.ts" },
        requires: { plugins: { "sous-plugin-extra": "^1.2.0" } },
      },
      SOURCE
    );

    expect(manifest.plugin).toEqual({ bundle: "plugin/index.js", types: "plugin/index.d.ts" });
    expect(manifest.requires).toEqual({ plugins: { "sous-plugin-extra": "^1.2.0" } });
  });

  it("should accept a plugin without types", () => {
    const manifest = parseRecipeManifest({ ...validManifest(), plugin: { bundle: "plugin/index.js" } }, SOURCE);

    expect(manifest.plugin).toEqual({ bundle: "plugin/index.js" });
  });

  it("should refuse a plugin with no bundle", () => {
    expect(expectRejectMessage({ ...validManifest(), plugin: { types: "plugin/index.d.ts" } })).toMatch(/plugin\.bundle/);
  });

  it("should refuse a plugin bundle with an absolute path", () => {
    expect(expectRejectMessage({ ...validManifest(), plugin: { bundle: "/etc/plugin.js" } })).toMatch(/must be relative/);
  });

  /**
   * An unknown key inside `plugin` is dropped, with a warning naming it.
   */
  it("should drop an unknown key inside plugin with a warning", () => {
    const { manifest, warnings } = parseWithWarnings({
      ...validManifest(),
      plugin: { bundle: "plugin/index.js", entry: "x" },
    });
    expect(manifest.plugin).toEqual({ bundle: "plugin/index.js" });
    expect(warnings[0]).toContain("the key 'entry' under 'plugin'");
  });

  it("should refuse a required plugin with an empty version range", () => {
    expect(expectRejectMessage({ ...validManifest(), requires: { plugins: { "sous-plugin-extra": "" } } })).toMatch(/version range/);
  });
});

describe("the recipe handlers block", () => {
  /**
   * A manifest may list, for each purpose, the exported functions to run, in order:
   *
   * handlers: { check: [{ file: "handlers/prerequisites.js", handler: "checkCommands" }] }
   * // -> manifest.handlers.check[0].handler === "checkCommands"
   */
  it("should accept handlers for each purpose, keeping their order", () => {
    const handlers = {
      check: [
        { file: "handlers/prerequisites.js", handler: "checkCommands" },
        { file: "handlers/prerequisites.js", handler: "checkJiraSignIn" },
      ],
      configure: [{ file: "handlers/edits.js", handler: "declareEdits" }],
      beforeBuild: [{ file: "handlers/build.js", handler: "before" }],
      afterBuild: [{ file: "handlers/build.js", handler: "after" }],
      uninstall: [{ file: "handlers/cleanup.js", handler: "removeSessionFiles" }],
      migrate: [{ file: "handlers/migrate.js", handler: "migrate" }],
    };
    const manifest = parseRecipeManifest({ ...validManifest(), handlers }, SOURCE);

    expect(manifest.handlers).toEqual(handlers);
  });

  /**
   * A purpose this sous does not know is dropped, with a warning naming it, so
   * a manifest written for a newer sous with more purposes still reads.
   *
   * handlers: { onSave: [...] }  // -> handlers: {}, one warning naming onSave
   */
  it("should drop a purpose that does not exist with a warning", () => {
    const { manifest, warnings } = parseWithWarnings({
      ...validManifest(),
      handlers: { onSave: [{ file: "a.js", handler: "a" }] },
    });
    expect(manifest.handlers).toEqual({});
    expect(warnings[0]).toContain("the key 'onSave' under 'handlers'");
  });

  /**
   * A handler file must be a plain path inside the recipe, and `handler` the name of a function.
   *
   * { file: "/etc/x.js", handler: "a" }          // -> refused: must be relative
   * { file: "a.js", handler: "not a name" }      // -> refused
   */
  it("should refuse an absolute handler file and a handler that is not a function name", () => {
    expect(expectRejectMessage({ ...validManifest(), handlers: { check: [{ file: "/etc/x.js", handler: "a" }] } })).toMatch(/must be relative/);
    expect(expectRejectMessage({ ...validManifest(), handlers: { check: [{ file: "a.js", handler: "not a name" }] } })).toMatch(/exported function/);
  });
});
