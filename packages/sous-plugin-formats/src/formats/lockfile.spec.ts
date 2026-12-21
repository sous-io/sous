import { describe, it, expect } from "vitest";
import {
  createEmptyLockfile,
  lockfileSchema,
  parseLockfile,
  stringifyLockfile,
} from "./lockfile.js";
import { NeedsNewerSousError } from "@sous-io/sous-plugin-api";
import type { IgnoredItem } from "./common.js";
import { isConfigError } from "../../test/errors.js";
import { expectIgnoredSurviveRewrite } from "../../test/support/forward-compat.js";

/**
 * Unit tests for the project lockfile (`.sous/sous.lock.json`), the
 * machine-written record that makes a restore deterministic.
 */

const SOURCE = "/project/.sous/sous.lock.json";
const HASH = `sha256-${"b".repeat(64)}`;

/** A valid lockfile, used as the base for rejection cases. */
function validLockfile() {
  return {
    formatVersion: 1,
    repos: {
      "sous-recipes": {
        url: "https://github.com/sous-io/sous-recipes",
        identity: "github.com/sous-io/sous-recipes",
        indexHash: HASH,
      },
    },
    recipes: {
      "workflow/task-files": {
        repo: "sous-recipes",
        version: "1.2.0",
        hash: HASH,
        requestedBy: ["project"],
        kind: "subscribes",
      },
      "core/sous-skills": {
        repo: "sous-recipes",
        version: "0.2.0",
        hash: HASH,
        requestedBy: ["workflow/task-files"],
        kind: "depends",
      },
    },
  };
}

/** Runs parseLockfile and returns the ConfigError message, or fails. */
function expectRejectMessage(value: unknown): string {
  try {
    parseLockfile(value, SOURCE);
  } catch (error) {
    expect(isConfigError(error)).toBe(true);
    return (error as Error).message;
  }
  throw new Error("expected parseLockfile to throw, but it returned");
}

/** Runs parseLockfile, returning the value and what it left out. */
function readLock(value: unknown) {
  const ignored: IgnoredItem[] = [];
  const lock = parseLockfile(value, SOURCE, (item) => ignored.push(item));
  return { lock, ignored };
}

/** Asserts that reading left out exactly one entry, at `path`, and returns why. */
function expectDroppedEntry(value: unknown, path: string): string {
  const { ignored } = readLock(value);
  expect(ignored.map((item) => ({ path: item.path, kind: item.kind }))).toEqual([{ path, kind: "entry" }]);
  return ignored[0]!.reason;
}

describe("parseLockfile()", () => {
  /**
   * A complete lockfile parses and is returned intact, including a direct
   * subscription and a recipe held only by a dependency.
   */
  it("should accept a lockfile using every field", () => {
    const lock = validLockfile();
    expect(parseLockfile(lock, SOURCE)).toEqual(lock);
  });

  /**
   * An empty lockfile is valid; a project may have subscribed to nothing yet.
   */
  it("should accept an empty lockfile", () => {
    expect(parseLockfile(createEmptyLockfile(), SOURCE)).toEqual({
      formatVersion: 1,
      repos: {},
      recipes: {},
    });
  });

  /**
   * A lockfile written before the store was keyed by identity records only the
   * URL of each repository. It still loads, and the identity stays missing:
   * parsing is pure, and `recipes.lock` works the identity out afterwards.
   */
  it("should leave a missing identity missing", () => {
    const lock = validLockfile();
    delete (lock.repos["sous-recipes"] as { identity?: string }).identity;

    const parsed = parseLockfile(lock, SOURCE);

    expect(parsed.repos["sous-recipes"]!.identity).toBeUndefined();
  });

  /** The same for a repository read off this machine. */
  it("should accept a local path url with no identity", () => {
    const parsed = parseLockfile(
      { formatVersion: 1, repos: { local: { url: "/srv/Team/My-Recipes" } }, recipes: {} },
      SOURCE
    );

    expect(parsed.repos["local"]).toEqual({ url: "/srv/Team/My-Recipes" });
  });

  /**
   * A repository added by its SSH address keeps that address in the lockfile,
   * in either spelling people copy from a host (gh-229).
   *
   * parseLockfile({ ..., repos: { recipes: { url: "git@gitlab.com:acme/recipes.git" } } });
   * // -> accepted, url unchanged
   */
  it.each([
    "git@gitlab.com:acme/recipes.git",
    "git@gitlab.com:acme/platform/recipes",
    "ssh://git@gitlab.com/acme/recipes.git",
    "ssh://git@gitlab.example.com:2222/acme/recipes.git",
  ])("should accept the SSH url %s", (url) => {
    const parsed = parseLockfile(
      {
        formatVersion: 1,
        repos: { recipes: { url, identity: "gitlab.com/acme/recipes", indexHash: HASH } },
        recipes: {},
      },
      SOURCE
    );

    expect(parsed.repos["recipes"]!.url).toBe(url);
  });

  /**
   * A key a newer Sous wrote is left out and reported, never refused.
   *
   * parseLockfile({ ...lock, pinned: {} }, SOURCE, onIgnored);
   * // -> the lockfile without 'pinned'; onIgnored receives { path: "pinned", kind: "key" }
   */
  it("should drop an unknown key and report it", () => {
    const { lock, ignored } = readLock({ ...validLockfile(), pinned: {} });
    expect(lock).toEqual(validLockfile());
    expect(ignored).toEqual([{ path: "pinned", kind: "key", reason: "this version of Sous does not know the key 'pinned'" }]);
  });

  /**
   * A lockfile in a newer format version is refused before anything else,
   * naming the file and both versions.
   */
  it("should refuse a newer format version", () => {
    expect(() => parseLockfile({ formatVersion: 2, repos: "anything" }, SOURCE)).toThrow(NeedsNewerSousError);
  });

  /**
   * A locked recipe naming a repo the lockfile does not describe cannot be
   * restored, so the mismatch is reported rather than deferred to fetch time.
   */
  it("should reject a recipe pointing at an undescribed repo", () => {
    const lock = validLockfile();
    const message = expectRejectMessage({ ...lock, repos: {} });
    expect(message).toContain("recipes.workflow/task-files.repo:");
    expect(message).toContain("which this lockfile does not describe");
  });

  /**
   * A recipe pinned for one holder alone (ADR 0023, decision 4) carries
   * `pins`, keyed by that holder, each with its exact version and hash.
   *
   * { ..., requestedBy: ["workflow/task-files"], pins: { "workflow/task-files": { version: "0.1.0", hash } } }
   */
  it("should accept a version pinned for one holder", () => {
    const lock = validLockfile();
    const entry = {
      ...lock.recipes["core/sous-skills"],
      pins: { "workflow/task-files": { version: "0.1.0", hash: HASH } },
    };
    const withPin = { ...lock, recipes: { ...lock.recipes, "core/sous-skills": entry } };
    expect(parseLockfile(withPin, SOURCE)).toEqual(withPin);
  });

  /**
   * A pin for a holder that does not hold the entry would outlive it, so it
   * is refused, naming the holder.
   */
  it("should reject a pin for a holder missing from requestedBy", () => {
    const lock = validLockfile();
    const entry = {
      ...lock.recipes["core/sous-skills"],
      pins: { "tools/other": { version: "0.1.0", hash: HASH } },
    };
    const message = expectRejectMessage({ ...lock, recipes: { ...lock.recipes, "core/sous-skills": entry } });
    expect(message).toContain("recipes.core/sous-skills.pins.tools/other:");
    expect(message).toContain("which is not listed in 'requestedBy'");
  });

  /**
   * A locked version is exact, never a range; the range lives in the
   * subscription, and the lock records what it resolved to.
   */
  it("should leave out a locked recipe whose version is a range", () => {
    const lock = validLockfile();
    const message = expectDroppedEntry({
      ...lock,
      recipes: {
        ...lock.recipes,
        "workflow/task-files": { ...lock.recipes["workflow/task-files"], version: "^1.2.0" },
      },
    }, "recipes.workflow/task-files");
    expect(message).toContain("must be an exact semantic version");
  });

  /**
   * An entry with no holders would never be garbage collected, so refcounting
   * requires at least one.
   */
  it("should leave out an entry with no holders", () => {
    const lock = validLockfile();
    const message = expectDroppedEntry({
      ...lock,
      recipes: {
        ...lock.recipes,
        "workflow/task-files": { ...lock.recipes["workflow/task-files"], requestedBy: [] },
      },
    }, "recipes.workflow/task-files");
    expect(message).toContain("must name at least one holder");
  });

  /**
   * `kind` records whether the holder relationship is a co-subscription or a
   * build dependency; nothing else is allowed.
   */
  it("should leave out an entry with an unknown kind", () => {
    const lock = validLockfile();
    const message = expectDroppedEntry({
      ...lock,
      recipes: {
        ...lock.recipes,
        "workflow/task-files": { ...lock.recipes["workflow/task-files"], kind: "requires" },
      },
    }, "recipes.workflow/task-files");
    expect(message).toContain("kind:");
  });

  /**
   * A repo entry whose url is not a URL is left out; the recipes that name it
   * then name a repository the lockfile does not describe, so the file does not
   * read, and the message says which entry was left out and why.
   */
  it("should name a left-out repo entry when the recipes that use it fail", () => {
    const message = expectRejectMessage({
      ...validLockfile(),
      repos: { "sous-recipes": { url: "sous-io/sous-recipes" } },
    });
    expect(message).toContain("which this lockfile does not describe");
    expect(message).toContain("repos.sous-recipes: was left out, because url:");
  });

  /**
   * Repo keys are the short names used by the `repo:` ref qualifier, so they
   * follow the same kebab-case rule.
   */
  it("should leave out a repo whose key is not kebab-case", () => {
    const message = expectDroppedEntry({
      ...validLockfile(),
      repos: { "Sous Recipes": { url: "https://example.com/x" } },
      recipes: {},
    }, "repos.Sous Recipes");
    expect(message).toContain("the key 'Sous Recipes': a repo name must be lowercase kebab-case");
  });
});

describe("stringifyLockfile()", () => {
  /**
   * The lockfile is written with every key sorted and a trailing newline, so a
   * regenerated lockfile changes only when its content genuinely does.
   *
   * JSON.parse(stringifyLockfile(lock));  // -> the same lockfile
   */
  it("should write sorted, round-trippable JSON", () => {
    const lock = parseLockfile(validLockfile(), SOURCE);
    const text = stringifyLockfile(lock);
    expect(text.endsWith("\n")).toBe(true);
    expect(JSON.parse(text)).toEqual(lock);
    expect(text.indexOf('"core/sous-skills"')).toBeLessThan(
      text.indexOf('"workflow/task-files"')
    );
  });

  /**
   * The same lockfile with its keys inserted in a different order serializes
   * identically, which is what keeps the committed diff quiet.
   */
  it("should serialize identically regardless of insertion order", () => {
    const a = parseLockfile(validLockfile(), SOURCE);
    const shuffled = validLockfile();
    const recipes = shuffled.recipes;
    shuffled.recipes = {
      "core/sous-skills": recipes["core/sous-skills"],
      "workflow/task-files": recipes["workflow/task-files"],
    };
    expect(stringifyLockfile(parseLockfile(shuffled, SOURCE))).toBe(stringifyLockfile(a));
  });
});

describe("stringifyLockfile() with the previous text", () => {
  /**
   * A rewrite that passes the lockfile's text as it was read keeps every key
   * and entry this Sous left out.
   */
  it("should keep what a newer Sous wrote", () => {
    const lock = validLockfile();
    const newer = {
      ...lock,
      laterTopLevel: { any: "thing" },
      recipes: {
        ...lock.recipes,
        "workflow/task-files": { ...lock.recipes["workflow/task-files"], laterField: 1 },
        "workflow/newer": { ...lock.recipes["workflow/task-files"], kind: "later-kind" },
      },
    };
    expectIgnoredSurviveRewrite({
      text: JSON.stringify(newer),
      read: (text) => {
        const { lock, ignored } = readLock(JSON.parse(text));
        return { value: lock, ignored };
      },
      write: (value, previous) => stringifyLockfile(value, previous),
    });
  });

  /** A lockfile in a newer format version is never replaced. */
  it("should refuse to replace a lockfile in a newer format version", () => {
    expect(() => stringifyLockfile(createEmptyLockfile(), JSON.stringify({ formatVersion: 2 }), SOURCE)).toThrow(NeedsNewerSousError);
  });
});

describe("lockfileSchema", () => {
  /**
   * The schema is exported for callers that want zod's safeParse result.
   */
  it("should be usable directly through safeParse", () => {
    expect(lockfileSchema.safeParse(validLockfile()).success).toBe(true);
    expect(lockfileSchema.safeParse({}).success).toBe(false);
  });
});

describe("migratedVersion", () => {
  /**
   * The lockfile records the version of sous whose migrations the project last
   * ran, and keeps it through a write.
   *
   * { ..., "migratedVersion": "1.1.0" } -> parsed and written back unchanged
   */
  it("should accept and keep a migrated version", () => {
    const parsed = parseLockfile({ ...validLockfile(), migratedVersion: "1.1.0" }, SOURCE);

    expect(parsed.migratedVersion).toBe("1.1.0");
    expect(JSON.parse(stringifyLockfile(parsed)).migratedVersion).toBe("1.1.0");
  });

  /** A migrated version that is not a version is refused, naming the key. */
  it("should reject a migrated version that is not a semver version", () => {
    expect(expectRejectMessage({ ...validLockfile(), migratedVersion: "soon" })).toContain("migratedVersion");
  });
});
