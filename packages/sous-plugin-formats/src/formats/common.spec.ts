import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  absolutePathSchema,
  byteCountSchema,
  checkFormat,
  checkFormatVersion,
  contentHashSchema,
  droppableList,
  droppableMap,
  formatIssuePath,
  formatObject,
  formatTitle,
  formatVersionField,
  isoTimestampSchema,
  parseFormat,
  readFormat,
  restoreIgnored,
  RUNNING_SOUS_VERSION,
  stringifyFormat,
  refKeySchema,
  relativePathProblem,
  relativePathSchema,
  semverRangeSchema,
  semverVersionSchema,
  stableJsonStringify,
  variableNameSchema,
} from "./common.js";
import { NeedsNewerSousError } from "@sous-io/sous-plugin-api";
import { isConfigError } from "../../test/errors.js";

/**
 * Unit tests for the primitives every Repositories on-disk format is built
 * from. These run the schemas directly; the per-format specs then only have to
 * cover the shape each format composes.
 */

describe("formatVersionField()", () => {
  /**
   * formatVersionField accepts every whole version from 1 up to the newest the
   * format reads, and nothing else.
   *
   * formatVersionField(2).safeParse(2).success;    // -> true
   * formatVersionField(2).safeParse("1").success;  // -> false
   */
  it("should accept every version from 1 to the newest", () => {
    const field = formatVersionField(2);
    expect(field.safeParse(1).success).toBe(true);
    expect(field.safeParse(2).success).toBe(true);
    for (const bad of [0, 1.5, "1", 3]) expect(field.safeParse(bad).success).toBe(false);
  });
});

describe("checkFormatVersion()", () => {
  const format = { label: "recipe manifest", version: 2 };

  /**
   * checkFormatVersion throws NeedsNewerSousError for a numeric formatVersion
   * newer than the format reads, naming the file, the format in Title Case and
   * both versions, and ending by naming "sous upgrade".
   *
   * checkFormatVersion({ formatVersion: 3 }, "/r/sous.recipe.yaml", format);
   * // throws: The file /r/sous.recipe.yaml is written in Recipe Manifest Format Version 3, ...
   */
  it("should refuse a newer format version with a message naming the fix", () => {
    let caught: unknown;
    try {
      checkFormatVersion({ formatVersion: 3 }, "/r/sous.recipe.yaml", format);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(NeedsNewerSousError);
    expect(caught).toMatchObject({ file: "/r/sous.recipe.yaml", format: "Recipe Manifest", found: 3, newest: 2, running: RUNNING_SOUS_VERSION });
    expect((caught as Error).message).toContain("Recipe Manifest Format Version 3");
    expect((caught as Error).message).toContain("Recipe Manifest Format Version 2 at the newest");
    expect((caught as Error).message).toMatch(/Sous did not change the file\. Run "sous upgrade" to install a newer Sous\.$/);
  });

  /**
   * A version this Sous reads, a missing one, a value that is not a number, and
   * a format with no version of its own all pass; the schema judges them.
   */
  it("should leave every other value to the schema", () => {
    for (const value of [{ formatVersion: 2 }, { formatVersion: 1 }, {}, { formatVersion: "9" }, "text", null]) {
      expect(() => checkFormatVersion(value, "/f", format)).not.toThrow();
    }
    expect(() => checkFormatVersion({ formatVersion: 9 }, "/f", { label: "part" })).not.toThrow();
  });
});

describe("formatTitle()", () => {
  /**
   * formatTitle gives a format's label as the proper noun messages use.
   *
   * formatTitle({ label: "store entry marker" });  // -> "Store Entry Marker"
   */
  it("should capitalize every word of the label", () => {
    expect(formatTitle({ label: "store entry marker" })).toBe("Store Entry Marker");
    expect(formatTitle({ label: "lockfile" })).toBe("Lockfile");
  });
});

describe("semverVersionSchema", () => {
  /**
   * semverVersionSchema accepts an exact semantic version, including a
   * prerelease, and rejects a range or a partial version.
   *
   * semverVersionSchema.safeParse("1.4.0").success;   // -> true
   * semverVersionSchema.safeParse("^1.4.0").success;  // -> false
   */
  it("should accept exact versions and reject ranges", () => {
    for (const good of ["1.4.0", "0.0.1", "2.0.0-beta.1"]) {
      expect(semverVersionSchema.safeParse(good).success).toBe(true);
    }
    for (const bad of ["^1.4.0", "1.4", "not-a-version", ""]) {
      expect(semverVersionSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe("semverRangeSchema", () => {
  /**
   * semverRangeSchema accepts anything npm's semver package recognizes as a
   * range, including the wildcard, and rejects nonsense.
   *
   * semverRangeSchema.safeParse(">=1.0.0 <2.0.0").success;  // -> true
   */
  it("should accept npm-style ranges and reject nonsense", () => {
    for (const good of ["^1.2.0", "~2.1", ">=1.0.0 <2.0.0", "*", "1.x"]) {
      expect(semverRangeSchema.safeParse(good).success).toBe(true);
    }
    for (const bad of ["not a range", "^^1.0.0"]) {
      expect(semverRangeSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe("contentHashSchema", () => {
  /**
   * contentHashSchema requires the algorithm prefix plus 64 lowercase hex
   * characters, so a bare digest or an uppercase one is rejected.
   *
   * contentHashSchema.safeParse("sha256-" + "a".repeat(64)).success;  // -> true
   */
  it("should accept a prefixed lowercase sha256 digest only", () => {
    expect(contentHashSchema.safeParse(`sha256-${"a".repeat(64)}`).success).toBe(true);
    expect(contentHashSchema.safeParse("a".repeat(64)).success).toBe(false);
    expect(contentHashSchema.safeParse(`sha256-${"A".repeat(64)}`).success).toBe(false);
    expect(contentHashSchema.safeParse(`sha256-${"a".repeat(63)}`).success).toBe(false);
    expect(contentHashSchema.safeParse(`sha1-${"a".repeat(64)}`).success).toBe(false);
  });
});

describe("isoTimestampSchema", () => {
  /**
   * isoTimestampSchema accepts what `new Date().toISOString()` produces, plus
   * an explicit numeric offset, and rejects a date with no time or offset.
   *
   * isoTimestampSchema.safeParse("2026-09-09T14:03:11.482Z").success;  // -> true
   */
  it("should accept ISO 8601 timestamps carrying an offset", () => {
    expect(isoTimestampSchema.safeParse(new Date().toISOString()).success).toBe(true);
    expect(isoTimestampSchema.safeParse("2026-09-09T14:03:11+02:00").success).toBe(true);
    expect(isoTimestampSchema.safeParse("2026-09-09").success).toBe(false);
    expect(isoTimestampSchema.safeParse("2026-09-09T14:03:11").success).toBe(false);
  });
});

describe("byteCountSchema", () => {
  /**
   * byteCountSchema accepts whole, non-negative numbers only.
   *
   * byteCountSchema.safeParse(0).success;     // -> true
   * byteCountSchema.safeParse(-1).success;    // -> false
   */
  it("should accept whole non-negative numbers only", () => {
    expect(byteCountSchema.safeParse(0).success).toBe(true);
    expect(byteCountSchema.safeParse(4096).success).toBe(true);
    expect(byteCountSchema.safeParse(-1).success).toBe(false);
    expect(byteCountSchema.safeParse(1.5).success).toBe(false);
  });
});

describe("absolutePathSchema", () => {
  /**
   * absolutePathSchema accepts a POSIX or Windows absolute path and rejects a
   * relative one or an empty string.
   *
   * absolutePathSchema.safeParse("/home/me/repo").success;  // -> true
   */
  it("should accept absolute paths and reject relative ones", () => {
    expect(absolutePathSchema.safeParse("/home/me/repo").success).toBe(true);
    expect(absolutePathSchema.safeParse("C:\\repos\\sous").success).toBe(true);
    expect(absolutePathSchema.safeParse("repos/sous").success).toBe(false);
    expect(absolutePathSchema.safeParse("").success).toBe(false);
  });
});

describe("refKeySchema", () => {
  /**
   * refKeySchema accepts a bare namespace or `namespace/recipe`, and rejects a
   * repo qualifier, a version range or a third segment.
   *
   * refKeySchema.safeParse("workflow/task-files").success;  // -> true
   */
  it("should accept one or two kebab-case segments only", () => {
    expect(refKeySchema.safeParse("workflow").success).toBe(true);
    expect(refKeySchema.safeParse("workflow/task-files").success).toBe(true);
    expect(refKeySchema.safeParse("recipes:workflow").success).toBe(false);
    expect(refKeySchema.safeParse("workflow/task-files@^1.0.0").success).toBe(false);
    expect(refKeySchema.safeParse("a/b/c").success).toBe(false);
    expect(refKeySchema.safeParse("Workflow").success).toBe(false);
  });
});

describe("variableNameSchema", () => {
  /**
   * variableNameSchema accepts camelCase names only, matching the project's
   * existing `_vars` convention.
   *
   * variableNameSchema.safeParse("apiBaseUrl").success;  // -> true
   */
  it("should accept camelCase names and reject other casings", () => {
    expect(variableNameSchema.safeParse("apiBaseUrl").success).toBe(true);
    expect(variableNameSchema.safeParse("token2").success).toBe(true);
    expect(variableNameSchema.safeParse("api_base_url").success).toBe(false);
    expect(variableNameSchema.safeParse("ApiBaseUrl").success).toBe(false);
    expect(variableNameSchema.safeParse("api-base-url").success).toBe(false);
  });
});

describe("relativePathProblem()", () => {
  /**
   * The rule relativePathSchema checks, callable on any path: what is wrong with it, or
   * undefined.
   *
   * relativePathProblem("x\\..\\guide.md");  // -> "must use forward slashes, never backslashes"
   */
  it("should say what is wrong with a path, or nothing", () => {
    expect(relativePathProblem("guides/install.md")).toBeUndefined();
    expect(relativePathProblem("x\\..\\guide.md")).toBe("must use forward slashes, never backslashes");
    expect(relativePathProblem("a\u0000b")).toBe("must not contain a NUL character");
    expect(relativePathProblem("D:guide.md")).toBe("must be relative, not absolute");
    expect(relativePathProblem("docs/*.md", true)).toBeUndefined();
    expect(relativePathProblem("../docs/*.md", true, { leadingParents: true })).toBeUndefined();
  });
});

describe("relativePathSchema()", () => {
  const plain = relativePathSchema("a recipe path");
  const globbed = relativePathSchema("an include pattern", true);

  /**
   * A plain relative path may contain nested segments but never an absolute
   * prefix, a backslash, a traversal segment or a glob character.
   *
   * plain.safeParse("recipes/workflow/task-files").success;  // -> true
   * plain.safeParse("../outside").success;                   // -> false
   */
  it("should accept a nested relative path and reject escapes", () => {
    expect(plain.safeParse("recipes/workflow/task-files").success).toBe(true);
    expect(plain.safeParse("task-files").success).toBe(true);
    for (const bad of [
      "",
      "/absolute/path",
      "C:\\repos\\sous",
      "recipes\\workflow",
      "recipes/",
      "../outside",
      "recipes/../../outside",
      "recipes/./here",
      "recipes//here",
      "recipes/*",
      "C:here",
      "recipes/a\u0000b",
    ]) {
      expect(plain.safeParse(bad).success, `expected ${JSON.stringify(bad)} to fail`).toBe(
        false
      );
    }
  });

  /**
   * With globs allowed, wildcard characters and a `**` segment pass, while the
   * traversal and absolute-path rules still hold.
   *
   * globbed.safeParse("skills/**\/*.md").success;  // -> true
   */
  it("should accept glob patterns only when globs are allowed", () => {
    expect(globbed.safeParse("skills/**/*.md").success).toBe(true);
    expect(globbed.safeParse("skills/*.{md,txt}").success).toBe(true);
    expect(globbed.safeParse("../skills/**").success).toBe(false);
    expect(globbed.safeParse("/skills/**").success).toBe(false);
  });

  /**
   * With `leadingParents`, a path may start with any number of `..` segments,
   * and every other rule still holds for the rest of it.
   *
   * relativePathSchema("p", true, { leadingParents: true }).safeParse("../../docs/**").success;  // -> true
   */
  it("should accept leading '..' segments only with leadingParents", () => {
    const parents = relativePathSchema("an include pattern", true, { leadingParents: true });

    expect(parents.safeParse("../../docs/**/*").success).toBe(true);
    expect(parents.safeParse("../shared.md").success).toBe(true);
    expect(parents.safeParse("docs/**").success).toBe(true);
    expect(globbed.safeParse("../../docs/**/*").success).toBe(false);
    for (const bad of ["/abs/**", "../", "..//docs", "../docs/", "../.", "../docs\\x"]) {
      expect(parents.safeParse(bad).success, `expected ${JSON.stringify(bad)} to fail`).toBe(false);
    }
  });

  /**
   * A `..` after any other segment is refused, whether it follows a folder or
   * a wildcard, so the path can be resolved against a parent folder exactly.
   *
   * parents.safeParse("docs/../x").success;  // -> false, "may hold '..' only as its leading segments"
   */
  it("should refuse a '..' that is not a leading segment, even with leadingParents", () => {
    const parents = relativePathSchema("an include pattern", true, { leadingParents: true });

    for (const bad of ["docs/../x", "../docs/../x", "../*/../x", "**/..", "../a/./b"]) {
      const result = parents.safeParse(bad);
      expect(result.success, `expected ${JSON.stringify(bad)} to fail`).toBe(false);
    }
    expect(parents.safeParse("docs/../x").error?.issues[0]?.message).toBe(
      "an include pattern may hold '..' only as its leading segments, as in '../../docs/**'"
    );
    expect(parents.safeParse("../a/./b").error?.issues[0]?.message).toBe("an include pattern must not contain a '.' or '..' segment");
  });

  /**
   * A path made only of `..` segments names no file, so it is refused.
   *
   * parents.safeParse("../..").success;  // -> false
   */
  it("should refuse a path that is only '..' segments", () => {
    const parents = relativePathSchema("an include pattern", true, { leadingParents: true });

    expect(parents.safeParse("..").error?.issues[0]?.message).toBe("an include pattern must name something after its leading '..' segments");
    expect(parents.safeParse("../..").success).toBe(false);
  });

  /**
   * The failure message names what the path was supposed to be, so a manifest
   * author sees "a recipe path must be relative", not a bare zod complaint.
   */
  it("should name the subject in its failure message", () => {
    const result = plain.safeParse("/absolute");
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toContain("a recipe path must be relative");
    }
  });
});

describe("readFormat()", () => {
  const format = { label: "test format", version: 1 };
  const schema = formatObject({
    formatVersion: formatVersionField(1),
    name: z.string(),
    nested: formatObject({ size: z.number() }).optional(),
    list: z.array(formatObject({ id: z.string() })).optional(),
  });

  /**
   * An unknown key is dropped at any depth and listed as an ignored key; an
   * `x-` key is dropped and never listed.
   *
   * readFormat(schema, { formatVersion: 1, name: "a", later: 1, "x-note": "n" }, "/f", format);
   * // -> { value: { formatVersion: 1, name: "a" }, ignored: [{ path: "later", kind: "key", ... }] }
   */
  it("should drop unknown keys at any depth and list all but x- keys", () => {
    const read = readFormat(
      schema,
      { formatVersion: 1, name: "a", later: 1, "x-note": "n", nested: { size: 2, deeper: true }, list: [{ id: "x", more: 1 }] },
      "/f",
      format
    );
    expect(read.value).toEqual({ formatVersion: 1, name: "a", nested: { size: 2 }, list: [{ id: "x" }] });
    expect(read.ignored).toHaveLength(3);
    expect(read.ignored).toEqual(
      expect.arrayContaining([
        { path: "later", kind: "key", reason: "this version of Sous does not know the key 'later'" },
        { path: "nested.deeper", kind: "key", reason: "this version of Sous does not know the key 'deeper'" },
        { path: "list[0].more", kind: "key", reason: "this version of Sous does not know the key 'more'" },
      ])
    );
  });

  /**
   * A newer format version is checked before the schema, so it is the only
   * problem reported, even beside a bad field.
   */
  it("should check the format version before anything else", () => {
    expect(() => readFormat(schema, { formatVersion: 2, name: 7 }, "/f", format)).toThrow(NeedsNewerSousError);
  });

  /**
   * A value that is not an object still fails, as does a bad known field
   * beside an unknown key.
   */
  it("should still refuse a bad known field", () => {
    expect(() => readFormat(schema, "not an object", "/f", format)).toThrow(/Invalid test format at \/f/);
    expect(() => readFormat(schema, { formatVersion: 1, name: 7, later: 1 }, "/f", format)).toThrow(/- name:/);
  });
});

describe("droppableList()", () => {
  const format = { label: "test format" };
  const schema = formatObject({ items: droppableList(formatObject({ kind: z.enum(["a", "b"]) })) });

  /**
   * An entry that fails its schema is left out whole and listed as an ignored
   * entry; an unknown key inside an entry only drops the key.
   *
   * readFormat(schema, { items: [{ kind: "a" }, { kind: "later" }] }, "/f", format).value;
   * // -> { items: [{ kind: "a" }] }
   */
  it("should leave out a failing entry and keep its neighbours", () => {
    const read = readFormat(schema, { items: [{ kind: "a" }, { kind: "later" }, { kind: "b", extra: 1 }] }, "/f", format);
    expect(read.value).toEqual({ items: [{ kind: "a" }, { kind: "b" }] });
    expect(read.ignored.map(({ path, kind }) => ({ path, kind }))).toEqual([
      { path: "items[2].extra", kind: "key" },
      { path: "items[1]", kind: "entry" },
    ]);
    expect(read.ignored[1]?.reason).toContain("kind:");
  });

  /**
   * A value outside a droppable collection that this Sous does not recognize
   * still makes the file unreadable.
   */
  it("should not drop a value outside a droppable collection", () => {
    const strict = formatObject({ kind: z.enum(["a"]), items: droppableList(z.string()) });
    expect(() => readFormat(strict, { kind: "later", items: [] }, "/f", format)).toThrow(/kind:/);
  });
});

describe("droppableMap()", () => {
  const format = { label: "test format" };
  const schema = droppableMap(z.string().regex(/^[a-z]+$/, "must be lowercase"), droppableMap(z.string(), formatObject({ size: z.number() })).refine((inner) => Object.keys(inner).length > 0, "must not be empty"));

  /**
   * An entry with a bad key or a bad value is left out; inside nested
   * droppable maps the innermost failing entry goes first, and the outer entry
   * goes too when it then fails on its own.
   *
   * readFormat(schema, { a: { x: { size: 1 }, y: { size: "big" } }, B: {} }, "/f", format).value;
   * // -> { a: { x: { size: 1 } } }
   */
  it("should leave out entries with a bad key or value, innermost first", () => {
    const read = readFormat(schema, { a: { x: { size: 1 }, y: { size: "big" } }, B: { x: { size: 1 } }, c: { z: { size: "no" } } }, "/f", format);
    expect(read.value).toEqual({ a: { x: { size: 1 } } });
    expect(read.ignored.map((item) => item.path)).toEqual(["a.y", "B", "c.z", "c"]);
    expect(read.ignored[1]?.reason).toContain("the key 'B': must be lowercase");
  });
});

describe("checkFormat()", () => {
  /**
   * checkFormat returns the problems instead of throwing them, or the value
   * with what was ignored.
   */
  it("should return issues, or the value and what was ignored", () => {
    const schema = formatObject({ name: z.string() });
    expect(checkFormat(schema, { name: 7 }, "/f", { label: "x" }).issues?.[0]).toContain("name:");
    expect(checkFormat(schema, { name: "a", later: 1 }, "/f", { label: "x" })).toMatchObject({ value: { name: "a" }, ignored: [{ path: "later" }] });
  });
});

describe("restoreIgnored()", () => {
  const format = { label: "test format", version: 1 };
  const schema = formatObject({
    formatVersion: formatVersionField(1),
    name: z.string(),
    map: droppableMap(z.string(), formatObject({ size: z.number() })),
    list: droppableList(formatObject({ id: z.string() })),
  });
  const previous = {
    formatVersion: 1,
    name: "a",
    later: { kept: true },
    "x-note": "n",
    map: { one: { size: 1, newer: "k" }, two: { size: "big" } },
    list: [{ id: "first" }, { id: 7 }, { id: "third", tag: "t" }],
  };

  /**
   * restoreIgnored puts back each key and entry reading left out, `x-` keys
   * included, where the parent still exists and the key is free.
   *
   * restoreIgnored(schema, readFormat(schema, previous, "/f", format).value, previous, "/f", format);
   * // -> previous, unchanged
   */
  it("should put everything back into an unchanged value", () => {
    const value = readFormat(schema, previous, "/f", format).value;
    expect(restoreIgnored(schema, value, previous, "/f", format)).toEqual(previous);
  });

  /**
   * A list entry goes back only while the list's known content is unchanged,
   * so it never lands beside different neighbours; a key whose place is gone or
   * taken is not put back.
   */
  it("should leave out what has nowhere to go", () => {
    const value = {
      formatVersion: 1,
      name: "a",
      later: "taken",
      map: { two: { size: 2 } },
      list: [{ id: "first" }],
    };
    expect(restoreIgnored(schema, value, previous, "/f", format)).toEqual({
      formatVersion: 1,
      name: "a",
      later: "taken",
      "x-note": "n",
      map: { two: { size: 2 } },
      list: [{ id: "first" }],
    });
  });

  /**
   * A previous file in a newer format version is never replaced: restoring
   * throws NeedsNewerSousError.
   */
  it("should refuse to replace a file in a newer format version", () => {
    expect(() => restoreIgnored(schema, previous, { ...previous, formatVersion: 2 }, "/f", format)).toThrow(NeedsNewerSousError);
  });
});

describe("stringifyFormat()", () => {
  const format = { label: "test format", version: 1 };
  const schema = formatObject({ formatVersion: formatVersionField(1), name: z.string() });

  /**
   * stringifyFormat writes stable JSON, and given the file's text as it was
   * read, keeps what that file held that this Sous does not know; text that is
   * not JSON gives nothing back.
   *
   * stringifyFormat(schema, format, { formatVersion: 1, name: "b" }, '{"formatVersion":1,"name":"a","later":1}');
   * // -> '{\n  "formatVersion": 1,\n  "later": 1,\n  "name": "b"\n}\n'
   */
  it("should keep unknown keys of the previous text", () => {
    expect(JSON.parse(stringifyFormat(schema, format, { formatVersion: 1, name: "b" }, '{"formatVersion":1,"name":"a","later":1}'))).toEqual({
      formatVersion: 1,
      later: 1,
      name: "b",
    });
    expect(stringifyFormat(schema, format, { formatVersion: 1, name: "b" }, "not json")).toBe(stringifyFormat(schema, format, { formatVersion: 1, name: "b" }));
    expect(() => stringifyFormat(schema, format, { formatVersion: 1, name: "b" }, '{"formatVersion":2}', "/f.json")).toThrow(/The file \/f\.json/);
  });
});

describe("formatIssuePath()", () => {
  /**
   * formatIssuePath renders a zod issue path as the dotted, bracketed form a
   * user would type.
   *
   * formatIssuePath(["variables", 0, "name"]);  // -> "variables[0].name"
   */
  it("should render a mixed key and index path", () => {
    expect(formatIssuePath(["variables", 0, "name"])).toBe("variables[0].name");
    expect(formatIssuePath([])).toBe("");
    expect(formatIssuePath([0])).toBe("[0]");
  });
});

describe("parseFormat()", () => {
  const schema = formatObject({ name: z.string() });

  /**
   * parseFormat returns the validated value when the input is good.
   *
   * parseFormat(schema, { name: "a" }, "/x.yaml", { label: "test format" });  // -> { name: "a" }
   */
  it("should return the validated value on success", () => {
    expect(parseFormat(schema, { name: "a" }, "/x.yaml", { label: "test format" })).toEqual({
      name: "a",
    });
  });

  /**
   * On failure it throws a ConfigError naming the format, the file, and the
   * path of each bad field. It never leaks a raw zod dump.
   */
  it("should throw a ConfigError naming the format, the file and the field", () => {
    let message = "";
    try {
      parseFormat(schema, { name: 7 }, "/repo/sous.repo.yaml", { label: "repo manifest" });
    } catch (error) {
      expect(isConfigError(error)).toBe(true);
      message = (error as Error).message;
    }
    expect(message).toContain("Invalid repo manifest at /repo/sous.repo.yaml:");
    expect(message).toContain("- name:");
  });

  /**
   * zod reports a bad record KEY as a bare "Invalid key in record" and hides the
   * reason in a nested issue list. parseFormat surfaces the reason instead,
   * since that is the part telling the author how to fix the key.
   *
   * // -> "  - Bad Key: invalid key; a bin name must be lowercase letters"
   */
  it("should surface the real reason a record key was rejected", () => {
    const record = z.record(
      z.string().regex(/^[a-z]+$/, "a bin name must be lowercase letters"),
      z.string()
    );
    let message = "";
    try {
      parseFormat(record, { "Bad Key": "v" }, "/repo/sous.repo.yaml", { label: "repo manifest" });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("Bad Key: invalid key; a bin name must be lowercase letters");
    expect(message).not.toContain("Invalid key in record");
  });

  /**
   * An unknown key is not an error: it is dropped, and handed to `onIgnored`.
   *
   * parseFormat(schema, { name: "a", nmae: "b" }, "/x.yaml", { label: "repo manifest" }, onIgnored);
   * // -> { name: "a" }, and onIgnored receives { path: "nmae", kind: "key", ... }
   */
  it("should drop an unknown key and hand it to onIgnored", () => {
    const ignored: unknown[] = [];
    expect(parseFormat(schema, { name: "a", nmae: "b" }, "/repo/sous.repo.yaml", { label: "repo manifest" }, (item) => ignored.push(item))).toEqual({ name: "a" });
    expect(ignored).toEqual([{ path: "nmae", kind: "key", reason: "this version of Sous does not know the key 'nmae'" }]);
  });
});

describe("stableJsonStringify()", () => {
  /**
   * stableJsonStringify sorts every object key at every depth and ends with a
   * newline, so a machine-written file diffs minimally between runs.
   *
   * stableJsonStringify({ b: 1, a: { d: 2, c: 3 } });
   * // -> '{\n  "a": {\n    "c": 3,\n    "d": 2\n  },\n  "b": 1\n}\n'
   */
  it("should sort keys at every depth and end with a newline", () => {
    const out = stableJsonStringify({ b: 1, a: { d: 2, c: 3 }, list: [{ z: 1, y: 2 }] });
    expect(out.endsWith("\n")).toBe(true);
    expect(JSON.parse(out)).toEqual({ a: { c: 3, d: 2 }, b: 1, list: [{ y: 2, z: 1 }] });
    expect(out.indexOf('"a"')).toBeLessThan(out.indexOf('"b"'));
    expect(out.indexOf('"c"')).toBeLessThan(out.indexOf('"d"'));
    expect(out.indexOf('"y"')).toBeLessThan(out.indexOf('"z"'));
  });

  /**
   * Array order is content, not formatting, so it is preserved exactly.
   */
  it("should preserve array order", () => {
    expect(JSON.parse(stableJsonStringify(["c", "a", "b"]))).toEqual(["c", "a", "b"]);
  });
});
