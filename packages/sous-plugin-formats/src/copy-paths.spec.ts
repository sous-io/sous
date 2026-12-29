import { describe, expect, it } from "vitest";
import { compileModifyPath, copyGitPaths, copyLanding, copySourceMatches, copySourceOf, modifyPath, patternBase } from "./copy-paths.js";
import { isConfigError } from "../test/errors.js";
import type { RecipeCopy } from "./types.js";

/**
 * Unit tests for the path rule of a manifest's `copies`: resolving a copy's
 * patterns to repository patterns, `modifyPath`, and where a copied file lands.
 */

/** A copy read from a manifest, with the defaults the schema fills in. */
function copy(fields: Partial<RecipeCopy> & Pick<RecipeCopy, "include">): RecipeCopy {
  return { relativeTo: "repo", destination: "references", verbatim: false, ...fields };
}

/** Runs `run`, expects a ConfigError, and returns its message. */
function configErrorOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(isConfigError(error)).toBe(true);
    return (error as Error).message;
  }
  throw new Error("expected a ConfigError, but nothing was thrown");
}

describe("patternBase()", () => {
    /**
     * A pattern's base is its static base, or its own folder for a pattern with no wildcard, and
     * `""` for the root.
     *
     * patternBase("docs/**\/*");  // -> "docs"
     * patternBase("README.md");   // -> ""
     */
    it("should give the static base, the folder of a plain path, or the root as an empty string", () => {
        expect(patternBase("docs/**/*")).toBe("docs");
        expect(patternBase("docs/guides/*.md")).toBe("docs/guides");
        expect(patternBase("shared/layer.yaml")).toBe("shared");
        expect(patternBase("README.md")).toBe("");
        expect(patternBase("*.md")).toBe("");
        expect(patternBase("**/*.md")).toBe("");
        expect(patternBase("{docs,guides}/*.md")).toBe("");
    });
});

describe("copyGitPaths()", () => {
    /**
     * The paths of several sources together: each folder once, bytewise, and every pattern's
     * pathspec; a root wildcard anywhere makes the pathspecs everything, and one that can cross a
     * `/` makes the sparse checkout the whole tree. `exclude` changes nothing.
     *
     * copyGitPaths([{ include: ["docs/**\/*", "README.md"], exclude: ["docs/adrs/**"] }, { include: ["shared/layer.yaml"] }]);
     * // -> { sparseFolders: ["docs", "shared"], pathspecs: ["README.md", "docs", "shared/layer.yaml"] }
     */
    it("should join the folders and pathspecs of several sources", () => {
        expect(copyGitPaths([{ include: ["docs/**/*", "README.md"], exclude: ["docs/adrs/**"] }, { include: ["shared/layer.yaml", "docs/*.md"] }])).toEqual({
            sparseFolders: ["docs", "shared"],
            pathspecs: ["README.md", "docs", "shared/layer.yaml"],
        });
        expect(copyGitPaths([{ include: ["docs/**/*"] }, { include: ["*.md"] }])).toEqual({ sparseFolders: ["docs"], pathspecs: [] });
        expect(copyGitPaths([{ include: ["docs/**/*"] }, { include: ["**"] }])).toEqual({ sparseFolders: undefined, pathspecs: [] });
    });
});

describe("copySourceOf()", () => {
  /**
   * With `relativeTo: repo`, the patterns are already repository patterns,
   * and come back as written, in order, wherever the recipe is.
   *
   * copySourceOf({ relativeTo: "repo", include: ["docs/**"], exclude: ["docs/adrs/**"] }, "recipes/widget");
   * // -> { include: ["docs/**"], exclude: ["docs/adrs/**"] }
   */
  it("should keep the patterns of a relativeTo repo copy as written", () => {
    expect(copySourceOf(copy({ include: ["docs/**", "README.md"], exclude: ["docs/adrs/**"] }), "recipes/widget")).toEqual({
      include: ["docs/**", "README.md"],
      exclude: ["docs/adrs/**"],
    });
  });

  /**
   * `exclude` is left out of the source when the copy has none.
   *
   * copySourceOf({ include: ["docs/**"] }, "recipes/widget");  // -> { include: ["docs/**"] }
   */
  it("should leave exclude out when the copy has none", () => {
    expect(copySourceOf(copy({ include: ["docs/**"] }), "recipes/widget")).toStrictEqual({ include: ["docs/**"] });
  });

  /**
   * With `relativeTo: recipe`, each pattern is joined to the recipe's path,
   * its leading `..` segments taking folders off the end of it.
   *
   * copySourceOf({ relativeTo: "recipe", include: ["../../docs/**\/*", "partials/*.md"] }, "recipes/widget");
   * // -> { include: ["docs/**\/*", "recipes/widget/partials/*.md"] }
   */
  it("should resolve the leading '..' segments of a relativeTo recipe copy", () => {
    const source = copySourceOf(
      copy({ relativeTo: "recipe", include: ["../../docs/**/*", "partials/*.md", "../shared/*.md"], exclude: ["../../docs/adrs/**"] }),
      "recipes/widget"
    );

    expect(source).toEqual({
      include: ["docs/**/*", "recipes/widget/partials/*.md", "recipes/shared/*.md"],
      exclude: ["docs/adrs/**"],
    });
  });

  /**
   * A recipe at the repository's root (`""` or `"."`), or written with a
   * trailing slash or `./`, resolves the same as its plain form.
   *
   * copySourceOf({ relativeTo: "recipe", include: ["docs/**"] }, "");  // -> { include: ["docs/**"] }
   */
  it("should read the recipe path in any plain spelling", () => {
    const recipeCopy = copy({ relativeTo: "recipe", include: ["docs/**"] });

    expect(copySourceOf(recipeCopy, "")).toEqual({ include: ["docs/**"] });
    expect(copySourceOf(recipeCopy, ".")).toEqual({ include: ["docs/**"] });
    expect(copySourceOf(copy({ relativeTo: "recipe", include: ["../x/*"] }), "./recipes/widget/")).toEqual({ include: ["recipes/x/*"] });
  });

  /**
   * A pattern that climbs above the repository's root is refused, with a
   * message naming the pattern and the copy.
   *
   * copySourceOf({ relativeTo: "recipe", include: ["../../../docs/**"] }, "recipes/widget");
   * // -> ConfigError: "The pattern '../../../docs/**' of acme/widget copies[0] climbs above the repository's root: ..."
   */
  it("should refuse a pattern that climbs above the repository's root", () => {
    const message = configErrorOf(() =>
      copySourceOf(copy({ relativeTo: "recipe", include: ["docs/**"], exclude: ["../../../docs/**"] }), "recipes/widget", "acme/widget copies[0]")
    );

    expect(message).toBe(
      "The pattern '../../../docs/**' of acme/widget copies[0] climbs above the repository's root: it goes up 3 folders from 'recipes/widget'.\n" +
        "  A copy can only take files inside its own repository."
    );
    expect(configErrorOf(() => copySourceOf(copy({ relativeTo: "recipe", include: ["../x"] }), ""))).toContain(
      "it goes up 1 folder from the repository's root"
    );
  });

  /**
   * A `relativeTo: repo` pattern starting with `..`, which the manifest
   * schema refuses, climbs above the root and is refused here too.
   *
   * copySourceOf({ relativeTo: "repo", include: ["../x/**"] }, "recipes/widget");  // -> ConfigError
   */
  it("should refuse a leading '..' in a relativeTo repo pattern", () => {
    expect(configErrorOf(() => copySourceOf(copy({ include: ["../x/**"] }), "recipes/widget"))).toContain("climbs above the repository's root");
  });

  /**
   * A `..` that is not a leading segment, which the manifest schema refuses,
   * is refused here too rather than resolved.
   *
   * copySourceOf({ relativeTo: "recipe", include: ["../a/../b"] }, "recipes/widget");  // -> ConfigError
   */
  it("should refuse a '..' that is not a leading segment", () => {
    expect(configErrorOf(() => copySourceOf(copy({ relativeTo: "recipe", include: ["../a/../b"] }), "recipes/widget"))).toBe(
      "The pattern '../a/../b' of a copy holds '..' after its first segment; '..' may only lead a pattern."
    );
  });

  /**
   * A recipe path outside the repository is refused, naming it.
   *
   * copySourceOf({ relativeTo: "recipe", include: ["x"] }, "../elsewhere");  // -> ConfigError
   */
  it("should refuse a recipe path outside the repository", () => {
    for (const recipePath of ["../elsewhere", "/abs/recipe", ".."]) {
      expect(configErrorOf(() => copySourceOf(copy({ relativeTo: "recipe", include: ["x"] }), recipePath))).toBe(
        `The recipe of a copy is at '${recipePath}', which is not a path inside its repository.`
      );
    }
  });
});

describe("modifyPath()", () => {
  /**
   * A plain string is removed from the start of the path, and only there.
   *
   * modifyPath("docs/guides/install.md", [{ find: "docs/", replace: "" }]);  // -> "guides/install.md"
   * modifyPath("guides/docs/x.md", [{ find: "docs/", replace: "" }]);        // -> "guides/docs/x.md"
   */
  it("should remove a plain string only from the start", () => {
    const steps = [{ find: "docs/", replace: "" }];

    expect(modifyPath("docs/guides/install.md", steps)).toBe("guides/install.md");
    expect(modifyPath("guides/docs/x.md", steps)).toBe("guides/docs/x.md");
    expect(modifyPath("docsx/a.md", steps)).toBe("docsx/a.md");
  });

  /**
   * A plain string's `replace` goes in its place, taken literally: `$1` is
   * two characters, not a group.
   *
   * modifyPath("docs/a.md", [{ find: "docs/", replace: "$1-" }]);  // -> "$1-a.md"
   */
  it("should put a plain string's replace in its place literally", () => {
    expect(modifyPath("docs/a.md", [{ find: "docs/", replace: "manual/" }])).toBe("manual/a.md");
    expect(modifyPath("docs/a.md", [{ find: "docs/", replace: "$1-" }])).toBe("$1-a.md");
  });

  /**
   * A regular expression removes its first match without `g`, and every
   * match with it.
   *
   * modifyPath("a-draft/b-draft.md", [{ find: "/-draft/", replace: "" }]);   // -> "a/b-draft.md"
   * modifyPath("a-draft/b-draft.md", [{ find: "/-draft/g", replace: "" }]);  // -> "a/b.md"
   */
  it("should replace the first match without g and every match with it", () => {
    expect(modifyPath("a-draft/b-draft.md", [{ find: "/-draft/", replace: "" }])).toBe("a/b-draft.md");
    expect(modifyPath("a-draft/b-draft.md", [{ find: "/-draft/g", replace: "" }])).toBe("a/b.md");
  });

  /**
   * Anchors and the `i` flag mean what they mean in JavaScript.
   *
   * modifyPath("DOCS/a.md", [{ find: "/^docs\\//i", replace: "" }]);  // -> "a.md"
   * modifyPath("x/docs/a.md", [{ find: "/^docs\\//", replace: "" }]);  // -> "x/docs/a.md"
   */
  it("should honour anchors and the i flag", () => {
    expect(modifyPath("DOCS/a.md", [{ find: "/^docs\\//i", replace: "" }])).toBe("a.md");
    expect(modifyPath("DOCS/a.md", [{ find: "/^docs\\//", replace: "" }])).toBe("DOCS/a.md");
    expect(modifyPath("x/docs/a.md", [{ find: "/^docs\\//", replace: "" }])).toBe("x/docs/a.md");
    expect(modifyPath("a.md.tpl", [{ find: "/\\.tpl$/", replace: "" }])).toBe("a.md");
  });

  /**
   * A regular expression's `replace` may use captured groups.
   *
   * modifyPath("guides/install.md", [{ find: "/^(\\w+)\\/(\\w+)/", replace: "$2-$1" }]);  // -> "install-guides.md"
   */
  it("should use captured groups in replace", () => {
    expect(modifyPath("guides/install.md", [{ find: "/^(\\w+)\\/(\\w+)/", replace: "$2-$1" }])).toBe("install-guides.md");
    expect(modifyPath("v1/a.md", [{ find: "/^v(\\d)\\//", replace: "version-$1/" }])).toBe("version-1/a.md");
  });

  /**
   * The steps apply in order, each on the result of the one before, so a
   * later step sees what an earlier one made.
   *
   * modifyPath("docs/guides/a-draft.md", [{ find: "docs/" }, { find: "guides/", replace: "howto/" }, { find: "/-draft/" }]);
   * // -> "howto/a.md"
   */
  it("should apply the steps in order, each on the result of the one before", () => {
    const steps = [
      { find: "docs/", replace: "" },
      { find: "guides/", replace: "howto/" },
      { find: "/-draft/", replace: "" },
    ];

    expect(modifyPath("docs/guides/a-draft.md", steps)).toBe("howto/a.md");
    expect(modifyPath("docs/guides/a.md", [{ find: "guides/", replace: "" }, { find: "docs/", replace: "" }])).toBe("guides/a.md");
  });

  /**
   * No steps leave the path as it is.
   *
   * modifyPath("docs/a.md", []);  // -> "docs/a.md"
   */
  it("should leave the path unchanged with no steps", () => {
    expect(modifyPath("docs/a.md", [])).toBe("docs/a.md");
  });

  /**
   * A regular expression that does not compile is refused, naming the value
   * and the copy.
   *
   * modifyPath("a", [{ find: "/(/", replace: "" }], "acme/widget copies[0]");  // -> ConfigError
   */
  it("should refuse a regular expression that does not compile", () => {
    expect(configErrorOf(() => modifyPath("a", [{ find: "/(/", replace: "" }], "acme/widget copies[0]"))).toMatch(
      /^The 'modifyPath' of acme\/widget copies\[0\] holds "\/\(\/", which is written as a regular expression but is not a valid one: /
    );
  });
});

describe("compileModifyPath()", () => {
  /**
   * The compiled function gives the same result on every call, even for a
   * global or sticky expression, which keeps state between uses.
   *
   * const modify = compileModifyPath([{ find: "/a/y", replace: "" }]);
   * modify("ab"); modify("ab");  // -> "b", "b"
   */
  it("should give the same result on every call", () => {
    const sticky = compileModifyPath([{ find: "/a/y", replace: "" }]);
    const global = compileModifyPath([{ find: "/-draft/g", replace: "" }]);

    expect([sticky("ab"), sticky("ab"), sticky("ab")]).toEqual(["b", "b", "b"]);
    expect([global("a-draft-draft"), global("a-draft-draft")]).toEqual(["a", "a"]);
  });
});

describe("copySourceMatches()", () => {
  /**
   * A file matches a source when some include pattern matches it, in nested
   * folders too.
   *
   * copySourceMatches({ include: ["docs/**\/*"] }, "docs/guides/install.md");  // -> true
   */
  it("should match a file that an include pattern names, at any depth", () => {
    expect(copySourceMatches({ include: ["docs/**/*"] }, "docs/guides/deep/install.md")).toBe(true);
    expect(copySourceMatches({ include: ["notes/*.md", "docs/**/*"] }, "docs/x.md")).toBe(true);
  });

  /**
   * A file no include pattern names is not matched.
   *
   * copySourceMatches({ include: ["docs/**\/*"] }, "src/index.ts");  // -> false
   */
  it("should not match a file that no include pattern names", () => {
    expect(copySourceMatches({ include: ["docs/**/*"] }, "src/index.ts")).toBe(false);
    expect(copySourceMatches({ include: ["docs/*.md"] }, "docs/guides/install.md")).toBe(false);
  });

  /**
   * An exclude pattern wins over an include pattern.
   *
   * copySourceMatches({ include: ["docs/**\/*"], exclude: ["docs/adrs/**"] }, "docs/adrs/0001.md");  // -> false
   */
  it("should not match a file that an exclude pattern names", () => {
    const source = { include: ["docs/**/*"], exclude: ["docs/adrs/**"] };

    expect(copySourceMatches(source, "docs/adrs/0001.md")).toBe(false);
    expect(copySourceMatches(source, "docs/guides/install.md")).toBe(true);
  });

  /**
   * Dotted names match like any other, in include and exclude alike.
   *
   * copySourceMatches({ include: ["docs/**"] }, "docs/.hidden/x.md");  // -> true
   */
  it("should match dotted names like any other", () => {
    expect(copySourceMatches({ include: ["docs/**"] }, "docs/.hidden/x.md")).toBe(true);
    expect(copySourceMatches({ include: ["docs/**"], exclude: ["**/.*"] }, "docs/.env")).toBe(false);
  });

  /**
   * A pattern with no wildcard matches exactly that file, and a root-based
   * pattern matches across the whole repository.
   *
   * copySourceMatches({ include: ["README.md"] }, "README.md");     // -> true
   * copySourceMatches({ include: ["**\/*.md"] }, "a/b/c.md");      // -> true
   */
  it("should match a plain path exactly and a root-based pattern anywhere", () => {
    expect(copySourceMatches({ include: ["README.md"] }, "README.md")).toBe(true);
    expect(copySourceMatches({ include: ["README.md"] }, "docs/README.md")).toBe(false);
    expect(copySourceMatches({ include: ["**/*.md"] }, "a/b/c.md")).toBe(true);
    expect(copySourceMatches({ include: ["**/*.md"] }, "top.md")).toBe(true);
  });
});

describe("copyLanding()", () => {
  /**
   * Without `modifyPath`, a file keeps its path below the static base of the
   * include pattern that matched it, under the destination.
   *
   * copyLanding({ include: ["docs/**\/*"], destination: "references" }, "recipes/widget")("docs/guides/install.md");
   * // -> "references/guides/install.md"
   */
  it("should keep the path below a wildcard pattern's static base", () => {
    const landing = copyLanding(copy({ include: ["docs/**/*"] }), "recipes/widget");

    expect(landing("docs/guides/install.md")).toBe("references/guides/install.md");
    expect(landing("docs/a.md")).toBe("references/a.md");
  });

  /**
   * A pattern with no wildcard keeps only the file's name: its base is the
   * pattern's own folder.
   *
   * copyLanding({ include: ["docs/guides/install.md"] }, ...)("docs/guides/install.md");  // -> "references/install.md"
   */
  it("should keep only the name for a pattern with no wildcard", () => {
    expect(copyLanding(copy({ include: ["docs/guides/install.md"] }), "recipes/widget")("docs/guides/install.md")).toBe("references/install.md");
    expect(copyLanding(copy({ include: ["README.md"] }), "recipes/widget")("README.md")).toBe("references/README.md");
  });

  /**
   * A pattern whose first segment is a wildcard has the root as its base, so
   * the whole repository path is kept.
   *
   * copyLanding({ include: ["**\/*.md"] }, ...)("docs/a.md");  // -> "references/docs/a.md"
   */
  it("should keep the whole path for a pattern based at the root", () => {
    expect(copyLanding(copy({ include: ["**/*.md"] }), "recipes/widget")("docs/a.md")).toBe("references/docs/a.md");
    expect(copyLanding(copy({ include: ["*.md"] }), "recipes/widget")("a.md")).toBe("references/a.md");
  });

  /**
   * The first include pattern that matches the file decides its base.
   *
   * copyLanding({ include: ["docs/guides/*", "docs/**"] }, ...)("docs/guides/a.md");  // -> "references/a.md"
   */
  it("should use the first include pattern that matches", () => {
    const landing = copyLanding(copy({ include: ["docs/guides/*", "docs/**"] }), "recipes/widget");

    expect(landing("docs/guides/a.md")).toBe("references/a.md");
    expect(landing("docs/other/a.md")).toBe("references/other/a.md");
    expect(copyLanding(copy({ include: ["docs/.hidden/*"] }), "")("docs/.hidden/x")).toBe("references/x");
  });

  /**
   * A `relativeTo: recipe` copy keeps the same path below the base as the
   * repository pattern it resolves to.
   *
   * copyLanding({ relativeTo: "recipe", include: ["../../docs/**\/*"] }, "recipes/widget")("docs/guides/a.md");
   * // -> "references/guides/a.md"
   */
  it("should place a relativeTo recipe copy by its resolved pattern", () => {
    const landing = copyLanding(copy({ relativeTo: "recipe", include: ["../../docs/**/*", "partials/*"] }), "recipes/widget");

    expect(landing("docs/guides/a.md")).toBe("references/guides/a.md");
    expect(landing("recipes/widget/partials/p.md")).toBe("references/p.md");
  });

  /**
   * With `modifyPath`, the default rule is replaced: the steps apply to the
   * file's whole path from the repository's root for `relativeTo: repo`.
   *
   * copyLanding({ include: ["docs/**\/*"], modifyPath: [{ find: "docs/", replace: "" }] }, ...)("docs/guides/a.md");
   * // -> "references/guides/a.md"
   */
  it("should apply modifyPath to the whole repository path for relativeTo repo", () => {
    const strip = copyLanding(copy({ include: ["docs/**/*"], modifyPath: [{ find: "docs/", replace: "" }] }), "recipes/widget");
    const keep = copyLanding(copy({ include: ["docs/**/*"], modifyPath: [{ find: "/-draft/g", replace: "" }] }), "recipes/widget");

    expect(strip("docs/guides/a.md")).toBe("references/guides/a.md");
    expect(keep("docs/guides/a-draft.md")).toBe("references/docs/guides/a.md");
  });

  /**
   * For `relativeTo: recipe`, `modifyPath` sees the path from the recipe's
   * folder, with the leading `..` segments the pattern wrote.
   *
   * copyLanding({ relativeTo: "recipe", include: ["../../docs/**\/*"], modifyPath: [{ find: "../../docs/" }] }, "recipes/widget")("docs/a.md");
   * // -> "references/a.md"
   */
  it("should apply modifyPath to the path from the recipe's folder for relativeTo recipe", () => {
    const landing = copyLanding(
      copy({ relativeTo: "recipe", include: ["../../docs/**/*", "partials/*"], modifyPath: [{ find: "../../docs/", replace: "" }] }),
      "recipes/widget"
    );

    expect(landing("docs/guides/a.md")).toBe("references/guides/a.md");
    expect(landing("recipes/widget/partials/p.md")).toBe("references/partials/p.md");
    expect(copyLanding(copy({ relativeTo: "recipe", include: ["../shared/*"], modifyPath: [{ find: "../", replace: "" }] }), "recipes/widget")("recipes/shared/s.md")).toBe(
      "references/shared/s.md"
    );
  });

  /**
   * A `modifyPath` result that is not a plain relative path (empty, absolute, with a drive
   * prefix, a backslash, a NUL, or an empty, `.` or `..` segment) is refused, naming the file,
   * where it would land and the copy. A backslash would let the path climb out on Windows.
   *
   * copyLanding({ include: ["docs/a.md"], modifyPath: [{ find: "docs/a.md" }] }, ...)("docs/a.md");
   * // -> ConfigError: "The file 'docs/a.md' of acme/widget copies[0] would land at '' under 'references', but a landing path must not be empty. ..."
   */
  it("should refuse a landing path that is not a plain relative path", () => {
    const refusal = (find: string, replace: string, file: string, relativeTo: RecipeCopy["relativeTo"] = "repo") =>
      configErrorOf(() =>
        copyLanding(copy({ relativeTo, include: ["**/*"], modifyPath: [{ find, replace }] }), "recipes/widget", "acme/widget copies[0]")(file)
      );

    expect(refusal("docs/a.md", "", "docs/a.md")).toBe(
      "The file 'docs/a.md' of acme/widget copies[0] would land at '' under 'references', but a landing path must not be empty.\n" +
        "  Change the copy's 'modifyPath' so every file it copies keeps a plain relative path: forward slashes, and no '.' or '..' segment."
    );
    expect(refusal("docs", "/x", "docs/a.md")).toContain("would land at '/x/a.md' under 'references', but a landing path must be relative, not absolute");
    expect(refusal("docs/", "../", "docs/a.md")).toContain("would land at '../a.md' under 'references', but a landing path must not contain a '.' or '..' segment");
    expect(refusal("/a/", "x/../", "docs/a.md")).toContain("must not contain a '.' or '..' segment");
    expect(refusal("x", "x", "recipes/x.md", "recipe")).toContain("would land at '../x.md' under 'references', but a landing path must not contain a '.' or '..' segment");
    expect(refusal("/^/", "x\\..\\..\\..\\", "guide.md")).toContain("would land at 'x\\..\\..\\..\\guide.md' under 'references', but a landing path must use forward slashes, never backslashes");
    expect(refusal("/^/", "C:", "guide.md")).toContain("must be relative, not absolute");
    expect(refusal("/^/", "a\u0000", "guide.md")).toContain("must not contain a NUL character");
    expect(refusal("/^/", "a//", "guide.md")).toContain("must not contain an empty path segment");
    expect(refusal("/^/", "./", "guide.md")).toContain("must not contain a '.' or '..' segment");
    expect(refusal("/\\.md$/", "/", "docs/a.md")).toContain("must not end with a slash");
  });

  /**
   * A file no include pattern matches is not one of the copy's files, and is
   * refused, naming it.
   *
   * copyLanding({ include: ["docs/**"] }, ...)("src/a.ts");  // -> ConfigError
   */
  it("should refuse a file that no include pattern matches", () => {
    expect(configErrorOf(() => copyLanding(copy({ include: ["docs/**"] }), "recipes/widget")("src/a.ts"))).toBe(
      "The file 'src/a.ts' is not matched by any include pattern of a copy."
    );
  });

  /**
   * The destination and the path are joined with one slash. A `modifyPath` result spelled with a
   * `.` or an empty segment is refused, not normalized (see the refusals above).
   *
   * copyLanding({ destination: "refs/docs", include: ["x/*"] }, ...)("x/a.md");  // -> "refs/docs/a.md"
   */
  it("should join the destination and the path with one slash", () => {
    expect(copyLanding(copy({ destination: "refs/docs", include: ["x/*"] }), "")("x/a.md")).toBe("refs/docs/a.md");
    expect(copyLanding(copy({ destination: "refs", include: ["**/*"], modifyPath: [{ find: "x/", replace: "y/" }] }), "")("x/a.md")).toBe("refs/y/a.md");
  });

  /**
   * A pattern that climbs above the root is refused when the placement is
   * compiled, before any file is placed.
   */
  it("should refuse a pattern that climbs above the root when compiled", () => {
    expect(configErrorOf(() => copyLanding(copy({ relativeTo: "recipe", include: ["../../../x/*"] }), "recipes/widget"))).toContain(
      "climbs above the repository's root"
    );
  });
});
