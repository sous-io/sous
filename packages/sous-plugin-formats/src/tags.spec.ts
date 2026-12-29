import { describe, it, expect } from "vitest";
import {
  formatCopiesHashTrailer,
  formatHashTrailer,
  parseCopiesHashTrailer,
  parseHashTrailer,
  recipeTags,
  parseRecipeTag,
  recipeTagKey,
  tagFor,
  tagMessageWithHash,
  tagOfKey,
} from "./tags.js";

const HASH = `sha256-${"a".repeat(64)}` as const;

describe("tagFor() and parseRecipeTag()", () => {
  /**
   * A release tag joins the recipe key and the exact version with an at sign,
   * and parses back into the same three parts.
   *
   * tagFor("core", "example", "1.2.3");   // -> "core/example@1.2.3"
   * parseRecipeTag("core/example@1.2.3"); // -> { namespace: "core", name: "example", ... }
   */
  it("should round-trip a namespace, a name and a version", () => {
    const tag = tagFor("core", "example", "1.2.3");
    expect(tag).toBe("core/example@1.2.3");
    expect(tagOfKey("core/example", "1.2.3")).toBe(tag);

    const parsed = parseRecipeTag(tag);
    expect(parsed).toEqual({ tag, namespace: "core", name: "example", version: "1.2.3" });
    expect(recipeTagKey(parsed!)).toBe("core/example");
  });

  /**
   * A prerelease version carries its own hyphen and dots, and the LAST at sign
   * is the separator, so the version comes back whole.
   *
   * parseRecipeTag("core/example@2.0.0-beta.1").version; // -> "2.0.0-beta.1"
   */
  it("should keep a prerelease version whole", () => {
    expect(parseRecipeTag("core/example@2.0.0-beta.1")?.version).toBe("2.0.0-beta.1");
  });

  /**
   * A tag of another shape is not a recipe release tag.
   *
   * parseRecipeTag("v1.2.0");  // -> undefined
   */
  it("should return undefined for a tag that is not a recipe release tag", () => {
    for (const tag of ["v1.2.0", "core@1.0.0", "Core/example@1.0.0", "core/example@", "@1.0.0"]) {
      expect(parseRecipeTag(tag)).toBeUndefined();
    }
  });
});

describe("the Sous-Hash line", () => {
  /**
   * A tag message carries the content hash as a `Sous-Hash:` line after the
   * subject and a blank line, and reads back as the same hash.
   *
   * tagMessageWithHash("Release core/one@1.0.0", hash);
   * // -> "Release core/one@1.0.0\n\nSous-Hash: sha256-...\n"
   */
  it("should write the hash line and read it back", () => {
    expect(formatHashTrailer(HASH)).toBe(`Sous-Hash: ${HASH}`);

    const message = tagMessageWithHash("Release core/one@1.0.0", HASH);
    expect(message).toBe(`Release core/one@1.0.0\n\nSous-Hash: ${HASH}\n`);
    expect(parseHashTrailer(message)).toBe(HASH);
  });

  /**
   * The name is read in any case and the hash in lowercase; when the line is
   * there twice the last one counts.
   */
  it("should read the name in any case, lowercase the hash, and take the last line", () => {
    const other = `sha256-${"b".repeat(64)}`;
    expect(parseHashTrailer(`x\n\nsous-hash: ${HASH.toUpperCase().replace("SHA256", "sha256")}`)).toBe(HASH);
    expect(parseHashTrailer(`x\n\nSous-Hash: ${HASH}\nSous-Hash: ${other}\n`)).toBe(other);
  });

  /**
   * A message without the line, or with a value that is not a content hash,
   * carries no hash.
   *
   * parseHashTrailer("Hand-made tag");  // -> undefined
   */
  it("should return undefined without a well-formed hash line", () => {
    expect(parseHashTrailer("Hand-made tag")).toBeUndefined();
    expect(parseHashTrailer("x\n\nSous-Hash: md5-abc\n")).toBeUndefined();
  });
});

describe("the Sous-Copies-Hash line", () => {
  const COPIES = `sha256-${"c".repeat(64)}` as const;

  /**
   * Given a copies hash, the tag message carries it on a `Sous-Copies-Hash:`
   * line after the `Sous-Hash:` line, and each reads back on its own.
   *
   * tagMessageWithHash("Release core/one@1.0.0", hash, copiesHash);
   * // -> "Release core/one@1.0.0\n\nSous-Hash: sha256-...\nSous-Copies-Hash: sha256-...\n"
   */
  it("should write the copies hash line after the hash line and read both back", () => {
    expect(formatCopiesHashTrailer(COPIES)).toBe(`Sous-Copies-Hash: ${COPIES}`);

    const message = tagMessageWithHash("Release core/one@1.0.0", HASH, COPIES);
    expect(message).toBe(`Release core/one@1.0.0\n\nSous-Hash: ${HASH}\nSous-Copies-Hash: ${COPIES}\n`);
    expect(parseHashTrailer(message)).toBe(HASH);
    expect(parseCopiesHashTrailer(message)).toBe(COPIES);
  });

  /**
   * Without a copies hash, the message is exactly what a release with no
   * copies has always written, and carries no copies hash.
   */
  it("should write the same message as before when there is no copies hash", () => {
    const message = tagMessageWithHash("Release core/one@1.0.0", HASH);

    expect(message).toBe(tagMessageWithHash("Release core/one@1.0.0", HASH, undefined));
    expect(message).toBe(`Release core/one@1.0.0\n\nSous-Hash: ${HASH}\n`);
    expect(parseCopiesHashTrailer(message)).toBeUndefined();
  });

  /**
   * A reader that predates the copies line looks for a line starting
   * `sous-hash:`; the copies line never matches it, so an older Sous still
   * finds the recipe's own hash and nothing else.
   */
  it("should leave a reader that predates the copies line finding only Sous-Hash", () => {
    const olderReader = /^sous-hash:[ \t]*(\S+)[ \t]*$/i;
    const lines = tagMessageWithHash("Release core/one@1.0.0", HASH, COPIES).split("\n");
    const found = lines.map((line) => olderReader.exec(line.trim())?.[1]).filter((hash) => hash !== undefined);

    expect(found).toEqual([HASH]);
  });

  /**
   * The copies line is read the way the hash line is: the name in any case,
   * the hash in lowercase, the last line winning, and a value that is not a
   * content hash giving none.
   */
  it("should read the copies line in any case and take the last one", () => {
    const other = `sha256-${"d".repeat(64)}`;

    expect(parseCopiesHashTrailer(`x\n\nsous-copies-hash: ${COPIES.toUpperCase().replace("SHA256", "sha256")}`)).toBe(COPIES);
    expect(parseCopiesHashTrailer(`x\n\nSous-Copies-Hash: ${COPIES}\nSous-Copies-Hash: ${other}\n`)).toBe(other);
    expect(parseCopiesHashTrailer("x\n\nSous-Copies-Hash: md5-abc\n")).toBeUndefined();
    expect(parseCopiesHashTrailer(`x\n\nSous-Hash: ${HASH}\n`)).toBeUndefined();
  });

  /** The service object carries the new functions. */
  it("should expose the copies hash functions as the formats.tags service", () => {
    expect(recipeTags.copiesHashTrailer).toBe(formatCopiesHashTrailer);
    expect(recipeTags.parseCopiesHash).toBe(parseCopiesHashTrailer);
    expect(recipeTags.messageWithHash).toBe(tagMessageWithHash);
  });
});
