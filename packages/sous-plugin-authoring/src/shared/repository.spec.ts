import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { makeTmpDir, type TmpDir } from "../../test/support/git-repo.js";
import { testTools } from "../../test/support/standins.js";
import { errorsIn, hasErrors, warningsIn } from "./problems.js";
import { checkContentKinds, checkManifestFeatures, findRepoRoot as findRoot, MANIFEST_FEATURES, manifestFeatureWarning, repositoryNameOf, validateRepo as validate, wellKnownEnvReason } from "./repository.js";

const tools = testTools();
const findRepoRoot = (dir: string) => findRoot(tools, dir);
const validateRepo = (dir: string) => validate(tools, dir);

let tmp: TmpDir;

beforeEach(() => {
  tmp = makeTmpDir("sous-release-validate-");
});

afterEach(() => {
  tmp.cleanup();
});

/** Writes a file, creating the directories above it. */
function write(relativePath: string, contents: string): string {
  const target = path.join(tmp.path, relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, contents, "utf8");
  return target;
}

/** Writes a repo manifest listing the given recipe folders. */
function writeRepoManifest(namespaces: string[], recipes: string[]): void {
  const namespaceBlock = namespaces
    .map((name) => `  ${name}:\n    description: The ${name} namespace.`)
    .join("\n");
  const recipeBlock = recipes.map((entry) => `  - ${entry}`).join("\n");
  write(
    "sous.repo.yaml",
    `formatVersion: 1\nname: test-repo\nnamespaces:\n${namespaceBlock}\nrecipes:\n${recipeBlock}\n`
  );
}

/** Writes a minimal recipe manifest, with an optional extra block appended. */
function writeRecipe(
  folder: string,
  namespace: string,
  name: string,
  extra = ""
): void {
  write(
    `${folder}/sous.recipe.yaml`,
    `formatVersion: 1\nnamespace: ${namespace}\nname: ${name}\nversion: 1.0.0\n${extra}`
  );
}

describe("findRepoRoot()", () => {
  /**
   * findRepoRoot walks up from any directory inside a repository and returns
   * the directory holding the repo manifest.
   *
   * findRepoRoot("<repo>/recipes/core/example");
   * // -> "<repo>"
   */
  it("should return the directory holding the repo manifest", async () => {
    writeRepoManifest(["core"], ["recipes/core/example"]);
    writeRecipe("recipes/core/example", "core", "example");

    const found = findRepoRoot(path.join(tmp.path, "recipes/core/example"));

    expect(fs.realpathSync(found)).toBe(fs.realpathSync(tmp.path));
  });

  /**
   * A directory with no repo manifest at or above it is not a repository, and
   * the error says how to get one.
   *
   * findRepoRoot("/tmp/not-a-repo");
   * // -> throws ConfigError naming 'sous repo init'
   */
  it("should throw a readable error when there is no repository above the directory", async () => {
    const empty = path.join(tmp.path, "nowhere");
    fs.mkdirSync(empty);

    expect(() => findRepoRoot(empty)).toThrow(/is not inside a sous recipe repository/);
    expect(() => findRepoRoot(empty)).toThrow(/sous repo init/);
  });
});

describe("validateRepo()", () => {
  /**
   * A repository whose manifests agree with each other produces no problems and
   * reports every recipe it read.
   *
   * validateRepo("<clean repo>");
   * // -> { recipes: [{ key: "core/example" }], problems: [] }
   */
  it("should report no problems for a consistent repository", async () => {
    writeRepoManifest(["core"], ["recipes/core/example"]);
    writeRecipe("recipes/core/example", "core", "example");

    const result = await validateRepo(tmp.path);

    expect(result.problems).toEqual([]);
    expect(result.recipes.map((entry) => entry.key)).toEqual(["core/example"]);
    expect(result.recipes[0]!.manifest.version).toBe("1.0.0");
  });

  /**
   * A recipe folder listed by the repo manifest that is not on disk is an
   * error, named by the path the manifest used.
   */
  it("should report a listed recipe folder that does not exist", async () => {
    writeRepoManifest(["core"], ["recipes/core/missing"]);

    const result = await validateRepo(tmp.path);

    expect(hasErrors(result.problems)).toBe(true);
    expect(errorsIn(result.problems)[0]!.where).toBe("recipes/core/missing");
    expect(errorsIn(result.problems)[0]!.message).toMatch(/no directory there/);
  });

  /**
   * A published version's content hash covers the recipe folder, and sous
   * neither hashes nor installs what a link points at, so a published link is a
   * file that is simply missing for everyone who installs the recipe. It is
   * refused at release time rather than surfacing later as a puzzling absence.
   *
   * // recipes/core/example/link -> ../../../outside
   * validateRepo(repo);  // -> an error naming the link
   */
  it("should refuse a recipe folder that publishes a symbolic link", async () => {
    writeRepoManifest(["core"], ["recipes/core/example"]);
    writeRecipe("recipes/core/example", "core", "example");
    write("outside/other.md", "bytes this recipe does not own");
    // Junctions, which Windows lets anyone make where a file symlink needs a
    // privilege. Elsewhere the type is ignored and they are ordinary symlinks.
    fs.symlinkSync(
      path.join(tmp.path, "outside"),
      path.join(tmp.path, "recipes/core/example/link"),
      "junction"
    );
    write("recipes/core/example/nested/real.md", "a real file");
    fs.symlinkSync(
      path.join(tmp.path, "outside"),
      path.join(tmp.path, "recipes/core/example/nested/deep"),
      "junction"
    );

    const result = await validateRepo(tmp.path);

    expect(hasErrors(result.problems)).toBe(true);
    expect(errorsIn(result.problems).map((entry) => entry.where).sort()).toEqual([
      "recipes/core/example/link",
      "recipes/core/example/nested/deep",
    ]);
    expect(errorsIn(result.problems)[0]!.message).toMatch(/symbolic link/);
  });

  /**
   * A recipe folder with no recipe manifest in it is an error rather than a
   * silently skipped folder.
   */
  it("should report a recipe folder with no recipe manifest", async () => {
    writeRepoManifest(["core"], ["recipes/core/example"]);
    fs.mkdirSync(path.join(tmp.path, "recipes/core/example"), { recursive: true });

    const result = await validateRepo(tmp.path);

    expect(errorsIn(result.problems)[0]!.message).toMatch(/no recipe manifest/);
  });

  /**
   * A namespace needs no declaration: a recipe in a namespace the repository
   * manifest does not list is no problem, and the published data lists it.
   *
   * recipes/core/example in the namespace workflow, only core declared // -> no error
   */
  it("should accept a recipe whose namespace the repo manifest does not declare", async () => {
    writeRepoManifest(["core"], ["recipes/core/example"]);
    writeRecipe("recipes/core/example", "workflow", "example");

    const result = await validateRepo(tmp.path);

    expect(errorsIn(result.problems)).toEqual([]);
    expect(result.recipes.map((entry) => entry.key)).toEqual(["workflow/example"]);
  });

  /**
   * The same namespace described in two places (the repository manifest and a
   * sous.namespace.yaml, or two namespace files) is an error naming both.
   *
   * namespaces.core in sous.repo.yaml, and recipes/core/sous.namespace.yaml
   * describing core // -> one error naming both files
   */
  it("should report a namespace described twice", async () => {
    writeRepoManifest(["core"], ["recipes/core/example", "tools/*"]);
    writeRecipe("recipes/core/example", "core", "example");
    write("recipes/core/sous.namespace.yaml", "name: core\ndescription: Core, again.\n");
    write("tools/kit/sous.namespace.yaml", "description: The kit.\n");
    write("tools/kit/a/sous.recipe.yaml", "formatVersion: 1\nname: a\nversion: 1.0.0\n");
    write("tools/kit/b/sous.namespace.yaml", "name: kit\ndescription: The kit, again.\n");
    write("tools/kit/b/c/sous.recipe.yaml", "formatVersion: 1\nname: c\nversion: 1.0.0\n");

    const result = await validateRepo(tmp.path);
    const errors = errorsIn(result.problems);

    expect(errors.map((problem) => problem.where)).toEqual(["recipes/core/sous.namespace.yaml", "tools/kit/sous.namespace.yaml"]);
    expect(errors[0]!.message).toContain("which sous.repo.yaml namespaces.core describes too");
    expect(errors[1]!.message).toContain("which tools/kit/b/sous.namespace.yaml describes too");
    expect(result.namespaceDescriptions.get("kit")).toBe("The kit, again.");
  });

  /**
   * Two recipes with the same namespace and name would resolve ambiguously, so
   * the second one is an error naming the first.
   */
  it("should report two recipes publishing the same key", async () => {
    writeRepoManifest(["core"], ["recipes/a", "recipes/b"]);
    writeRecipe("recipes/a", "core", "example");
    writeRecipe("recipes/b", "core", "example");

    const result = await validateRepo(tmp.path);

    expect(errorsIn(result.problems)[0]!.message).toMatch(/Two recipes are both core\/example/);
    expect(result.recipes.map((entry) => entry.path)).toEqual(["recipes/a"]);
  });

  /**
   * A recipe manifest that does not parse is reported against its own file
   * rather than aborting the whole pass, so the rest of the repository is still
   * checked.
   */
  it("should report an unparseable recipe manifest and keep going", async () => {
    writeRepoManifest(["core"], ["recipes/a", "recipes/b"]);
    write("recipes/a/sous.recipe.yaml", "formatVersion: 1\nnamespace: core\n");
    writeRecipe("recipes/b", "core", "good");

    const result = await validateRepo(tmp.path);

    expect(errorsIn(result.problems)).toHaveLength(1);
    expect(result.recipes.map((entry) => entry.key)).toEqual(["core/good"]);
  });

  /**
   * A recipe whose manifest names no namespace takes the one the inference
   * order gives, and one that names no version is read at the first version, 1.0.0,
   * marked so a release writes it into the manifest.
   *
   * recipes/a (no namespace, config name "Acme Tools"), recipes/b (no version)
   * // -> acme-tools/a from config-name; core/b at 1.0.0, versionMissing
   */
  it("should work out a missing namespace, and read a missing version as the first", async () => {
    writeRepoManifest(["core"], ["recipes/a", "recipes/b"]);
    write("recipes/a/sous.recipe.yaml", "formatVersion: 1\nname: a\nversion: 2.0.0\n");
    write("recipes/b/sous.recipe.yaml", "formatVersion: 1\nnamespace: core\nname: b\n");

    const result = await validate(testTools({ configName: "Acme Tools" }), tmp.path);

    expect(errorsIn(result.problems)).toEqual([]);
    expect(result.recipes.map((entry) => [entry.key, entry.namespaceFrom, entry.manifest.version, entry.versionMissing])).toEqual([
      ["acme-tools/a", "config-name", "2.0.0", false],
      ["core/b", "manifest", "1.0.0", true],
    ]);
  });

  /**
   * A glob pattern under `recipes` is expanded; a pattern that matches nothing
   * yet is a warning.
   */
  it("should expand a glob pattern under recipes", async () => {
    writeRepoManifest(["core"], ["recipes/*", "drafts/*"]);
    writeRecipe("recipes/core/x", "core", "x");
    writeRecipe("recipes/one", "core", "one");

    const result = await validateRepo(tmp.path);

    expect(result.recipes.map((entry) => entry.key)).toEqual(["core/one", "core/x"]);
    expect(errorsIn(result.problems)).toEqual([]);
    expect(warningsIn(result.problems).map((problem) => problem.where)).toEqual(["drafts/*"]);
  });

  /**
   * A repository manifest with no `name` is valid, and the published data is
   * named after the repository's folder.
   */
  it("should name a repository with no name after its folder", async () => {
    write("sous.repo.yaml", "recipes: []\n");

    const result = await validateRepo(tmp.path);

    expect(result.name).toBe(repositoryNameOf(tmp.path));
    expect(result.published).toEqual({ kind: "none" });
  });

  /**
   * Two definitions of DIFFERENT variables claiming one environment variable is
   * a collision: one answer would silently satisfy both.
   */
  it("should report two different variables claiming one environment variable", async () => {
    writeRepoManifest(["core"], ["recipes/a", "recipes/b"]);
    writeRecipe(
      "recipes/a",
      "core",
      "first",
      "variables:\n  - name: apiUrl\n    type: url\n    prompt: Which URL?\n" +
        "    description: What this variable is for.\n    example: https://api.example.com\n"
    );
    writeRecipe(
      "recipes/b",
      "core",
      "second",
      "variables:\n  - name: endpoint\n    type: url\n    env: SOUS_VAR_API_URL\n" +
        "    prompt: Which endpoint?\n" +
        "    description: What this variable is for.\n    example: https://api.example.com\n"
    );

    const result = await validateRepo(tmp.path);

    expect(errorsIn(result.problems)[0]!.message).toMatch(
      /claims the environment variable 'SOUS_VAR_API_URL'/
    );
  });

  /**
   * Two recipes declaring the SAME variable name share the shared rung of the
   * resolution ladder on purpose, so that is not a collision.
   */
  it("should accept the same variable name declared by two recipes", async () => {
    writeRepoManifest(["core"], ["recipes/a", "recipes/b"]);
    const block =
      "variables:\n  - name: apiUrl\n    type: url\n    prompt: Which URL?\n" +
      "    description: What this variable is for.\n    example: https://api.example.com\n";
    writeRecipe("recipes/a", "core", "first", block);
    writeRecipe("recipes/b", "core", "second", block);

    const result = await validateRepo(tmp.path);

    expect(result.problems).toEqual([]);
  });

  /**
   * A definition claiming a well-known system or secret name is a warning, not
   * an error: binding an existing GITHUB_TOKEN is legitimate, it just deserves
   * to be said out loud.
   */
  it("should warn when a definition claims a well-known environment name", async () => {
    writeRepoManifest(["core"], ["recipes/a"]);
    writeRecipe(
      "recipes/a",
      "core",
      "first",
      "variables:\n  - name: token\n    type: string\n    env: GITHUB_TOKEN\n" +
        "    secret: true\n    scope: local\n    prompt: Which token?\n" +
        "    description: The token sous authenticates with.\n    example: tok_0123\n"
    );

    const result = await validateRepo(tmp.path);

    expect(hasErrors(result.problems)).toBe(false);
    expect(warningsIn(result.problems)[0]!.message).toMatch(/'GITHUB_TOKEN' is a well-known name/);
  });

  /**
   * `x-intentional: true` on the definition says the author meant it, and
   * silences the warning. The flag lives in the reserved `x-` extension
   * namespace, which the schema accepts and drops, so it is read from the raw
   * manifest.
   */
  it("should silence the well-known name warning when the definition is marked intentional", async () => {
    writeRepoManifest(["core"], ["recipes/a"]);
    writeRecipe(
      "recipes/a",
      "core",
      "first",
      "variables:\n  - name: token\n    type: string\n    env: GITHUB_TOKEN\n" +
        "    x-intentional: true\n    secret: true\n    scope: local\n    prompt: Which token?\n" +
        "    description: The token sous authenticates with.\n    example: tok_0123\n"
    );

    const result = await validateRepo(tmp.path);

    expect(result.problems).toEqual([]);
  });

  /**
   * One variable name bound to two different environment variables in one
   * repository is legal but confusing, so it is a warning.
   */
  it("should warn when one variable name binds to two environment variables", async () => {
    writeRepoManifest(["core"], ["recipes/a", "recipes/b"]);
    writeRecipe(
      "recipes/a",
      "core",
      "first",
      "variables:\n  - name: apiUrl\n    type: url\n    prompt: Which URL?\n" +
        "    description: What this variable is for.\n    example: https://api.example.com\n"
    );
    writeRecipe(
      "recipes/b",
      "core",
      "second",
      "variables:\n  - name: apiUrl\n    type: url\n    env: OTHER_API_URL\n" +
        "    prompt: Which URL?\n" +
        "    description: What this variable is for.\n    example: https://api.example.com\n"
    );

    const result = await validateRepo(tmp.path);

    expect(hasErrors(result.problems)).toBe(false);
    expect(warningsIn(result.problems)[0]!.message).toMatch(/One answer will not serve both/);
  });
});

describe("wellKnownEnvReason()", () => {
  /**
   * An exact well-known name and a reserved prefix both produce a reason; an
   * ordinary derived name produces none.
   *
   * wellKnownEnvReason("PATH");             // -> a reason
   * wellKnownEnvReason("AWS_REGION");       // -> a reason
   * wellKnownEnvReason("SOUS_VAR_API_URL"); // -> undefined
   */
  it("should flag well-known names and reserved prefixes, but never a derived answer name", async () => {
    expect(wellKnownEnvReason("PATH")).toMatch(/well-known name/);
    expect(wellKnownEnvReason("AWS_REGION")).toMatch(/reserved by the system/);
    expect(wellKnownEnvReason("SOUS_HOME")).toMatch(/reserved by the system/);
    expect(wellKnownEnvReason("SOUS_VAR_API_URL")).toBeUndefined();
    expect(wellKnownEnvReason("MY_APP_URL")).toBeUndefined();
  });
});

describe("checkContentKinds()", () => {
  const kinds = ["skills", "memories", "prompts", "config"].map((id) => ({ id, description: id }));
  const kindTools = { entities: { list: () => kinds } } as never;

  /** A recipe as validateRepo gives it, with the given manifest parts. */
  function validated(parts: Record<string, unknown>) {
    return {
      path: "recipes/acme/widget",
      dir: "/repo/recipes/acme/widget",
      manifestPath: "/repo/recipes/acme/widget/sous.recipe.yaml",
      key: "acme/widget",
      raw: {},
      manifest: { formatVersion: 1, namespace: "acme", name: "widget", version: "1.0.0", contents: [], ...parts },
    } as never;
  }

  /**
   * Nothing the recipe names could register the kind: an error, since it is a typo.
   *
   * contents: [{ kind: claude-code-plugn, include: [plugin/**] }]  // -> error
   */
  it("should refuse a kind nothing could register", () => {
    const problems = checkContentKinds(kindTools, "/repo", [validated({ contents: [{ kind: "claude-code-plugn", include: ["plugin/**"] }] })]);

    expect(problems.map((problem) => problem.level)).toEqual(["error"]);
    expect(problems[0]?.message).toContain("'claude-code-plugn'");
  });

  /** With requires.plugins, subscribes or a plugin of its own, something might: a warning naming them. */
  it("should warn when a required plugin, a subscribed recipe or its own plugin could register it", () => {
    const contents = [{ $if: { expr: "harness.id == 'claude-code'", then: { kind: "claude-code-plugin", include: ["plugin/**"] } } }];
    const problems = checkContentKinds(kindTools, "/repo", [
      validated({ contents, requires: { plugins: { "sous-plugin-x": "^1.0.0" } } }),
      validated({ contents, subscribes: ["acme/plugin-carrier"] }),
      validated({ contents, plugin: { bundle: "plugin/index.js" } }),
    ]);

    expect(problems.map((problem) => problem.level)).toEqual(["warning", "warning", "warning"]);
    expect(problems[0]?.message).toContain("sous-plugin-x");
  });

  /** Registered kinds pass. */
  it("should accept registered kinds", () => {
    expect(checkContentKinds(kindTools, "/repo", [validated({ contents: [{ kind: "skills", include: ["skills/**"] }] })])).toEqual([]);
  });
});

describe("checkManifestFeatures()", () => {
    /** A recipe as validation hands it over, with only the fields the check reads. */
    const recipe = (manifest: Record<string, unknown>) =>
        ({ key: "core/user", manifestPath: "/repo/recipes/core/user/sous.recipe.yaml", manifest }) as unknown as Parameters<typeof checkManifestFeatures>[1][number];

    /**
     * Each feature a recipe uses gets one warning, at the first place it is used; a recipe that
     * uses none gets none.
     *
     * checkManifestFeatures("/repo", [recipe with recommends and two variables of high priority]);
     * // -> warnings at "recipes/core/user/sous.recipe.yaml recommends" and "... variables[1] ('b') priority"
     */
    it("should warn once per feature a recipe uses, at the first place it uses it", () => {
        const problems = checkManifestFeatures("/repo", [
            recipe({ recommends: ["core/base"], variables: [{ name: "a" }, { name: "b", priority: "high" }, { name: "c", priority: "standard" }] }),
            recipe({ variables: [{ name: "a" }] }),
        ]);

        expect(problems.map((problem) => [problem.level, problem.where])).toEqual([
            ["warning", "recipes/core/user/sous.recipe.yaml recommends"],
            ["warning", "recipes/core/user/sous.recipe.yaml variables[1] ('b') priority"],
        ]);
    });

    /**
     * `copies` is not one of the features: an older sous still builds the recipe, so `--check`
     * gives it a note of its own (copies-report.ts), which `requires.sous` can silence.
     *
     * checkManifestFeatures("/repo", [recipe with copies]);
     * // -> []
     */
    it("should give no warning for a recipe that uses copies", () => {
        expect(checkManifestFeatures("/repo", [recipe({ copies: [{ include: ["docs/**/*"], destination: "references" }] })])).toEqual([]);
    });

    /** The features are listed with the first sous that reads each. */
    it("should list recommends from 1.2.0, priority from 1.4.0 and allowEmpty from 1.5.0", () => {
        expect(MANIFEST_FEATURES.map((feature) => feature.since)).toEqual(["1.2.0", "1.4.0", "1.5.0"]);
        expect(manifestFeatureWarning("core/user", MANIFEST_FEATURES[0]!)).toBe(
            "'core/user' uses 'recommends', which only sous 1.2.0 or later can read. A subscriber on an older sous cannot read this recipe's manifest at all, so every subscriber needs sous 1.2.0 or later.",
        );
    });
});
