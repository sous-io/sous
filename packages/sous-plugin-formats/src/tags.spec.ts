import { describe, it, expect } from "vitest";
import {
  formatHashTrailer,
  parseHashTrailer,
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
