import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { parseDocument } from "@sous-io/sous-lib-documents";
import { BufferedReporter, isSousErrorOfKind, scriptedPrompter } from "@sous-io/sous-plugin-api";
import type { RepositoryHostEntity, ScaffoldOptions } from "@sous-io/sous-plugin-recipes/types";
import type { RepoInitInput } from "../types.js";
import { git, initRepo, makeTmpDir, type TmpDir } from "../../test/support/git-repo.js";
import { recipeManifestParser, repoManifestParser, testTools } from "../../test/support/standins.js";
import { EXAMPLE_RECIPE_NAME, scaffoldRepo as scaffold } from "./scaffold.js";

const YAML = { parse: (text: string) => parseDocument(text, "yaml").value() as Record<string, unknown> };
const parseRecipeManifest = (value: unknown, label: string) => recipeManifestParser.parse(value, label);
const parseRepoManifest = (value: unknown, label: string) => repoManifestParser.parse(value, label);
const isConfigError = (error: unknown) => isSousErrorOfKind(error, "config");

/** A host stand-in that scaffolds one workflow file, as sous-plugin-github's does. */
function workflowHost(seen: ScaffoldOptions[] = []): RepositoryHostEntity {
  return {
    id: "github",
    features: ["fetch"],
    readStrategies: [],
    readLocation: () => [],
    formatLocator: () => "",
    matches: (url: string) => url.includes("github.com"),
    canonicalize: (url: string) => ({ host: "github.com", owner: "o", name: "r", httpsUrl: url, sshUrl: url }),
    fetchRecipeTree: async () => {},
    scaffoldFiles: (options: ScaffoldOptions) => {
      seen.push(options);
      return [{ path: ".github/workflows/sous-release.yml", content: "name: sous release\non:\n  pull_request:\n" }];
    },
  };
}

/** A GitLab host stand-in: its pipeline needs a token, and its file addresses have `/-/blob/`. */
function gitlabHost(): RepositoryHostEntity {
  return {
    ...workflowHost(),
    id: "gitlab",
    scaffoldFiles: () => [{ path: ".gitlab-ci.yml", content: "stages:\n  - check\n", warning: "The release job needs SOUS_RELEASE_TOKEN." }],
    fileUrl: (repositoryUrl: string, branch: string, file: string) => `${repositoryUrl}/-/blob/${branch}/${file}`,
  };
}

/** Scaffolds with the stand-ins, as the intent does. */
function scaffoldRepo(input: RepoInitInput & { sousVersion: string; now?: Date }, hosts: RepositoryHostEntity[] = [], reporter = new BufferedReporter()) {
  const { sousVersion, now, ...rest } = input;
  return scaffold(testTools({ sousVersion, hosts, reporter }), rest, { cwd: process.cwd(), ...(now === undefined ? {} : { now }) });
}

/** The version recorded in scaffolded indexes; any valid semver will do. */
const SOUS_VERSION = "0.1.1";

describe("scaffoldRepo()", () => {
  let tmp: TmpDir;
  let target: string;

  beforeEach(() => {
    tmp = makeTmpDir("sous-scaffold-");
    target = path.join(tmp.path, "my-recipes");
    fs.mkdirSync(target, { recursive: true });
  });

  afterEach(() => {
    tmp.cleanup();
  });

  /**
   * scaffoldRepo should write every file a new repository needs, and report
   * them in the order they were written.
   *
   * await scaffoldRepo({ directory: "/tmp/my-recipes", sousVersion: "0.1.1" });
   * // -> writes sous.repo.yaml (no index: the first release embeds it), the example recipe, a README,
   * //    CONTRIBUTING.md, the release workflow, a .gitignore and a .gitattributes; no CLAUDE.md or
   * //    AGENTS.md, which sous init compiles from .sous/
   */
  it("should write every file a new repository needs", async () => {
    const result = await scaffoldRepo({ directory: target, sousVersion: SOUS_VERSION });

    for (const relative of result.files) {
      expect(fs.existsSync(path.join(target, relative))).toBe(true);
    }

    expect(result.files).toContain("sous.repo.yaml");
    expect(result.files).not.toContain("sous.index.json");
    expect(result.manifest).toBe("sous.repo.yaml");
    expect(result.skipped).toEqual([]);
    expect(result.files).toContain("README.md");
    expect(result.files).toContain("CONTRIBUTING.md");
    expect(result.files).not.toContain("CLAUDE.md");
    expect(result.files).not.toContain("AGENTS.md");
    expect(result.files).toContain(".gitignore");
    expect(result.files).toContain(".gitattributes");
    // No host was named or found, so no CI workflow: that is the host plugin's to write.
    expect(result.files.some((file) => file.startsWith(".github/"))).toBe(false);
    expect(result.files).toContain(
      `recipes/my-recipes/${EXAMPLE_RECIPE_NAME}/sous.recipe.yaml`
    );
    expect(result.files).toContain(
      `recipes/my-recipes/${EXAMPLE_RECIPE_NAME}/skills/example-skill/SKILL.tpl.md`
    );
  });

  /**
   * The placeholder skill should be a template, as every skill is, and end with
   * the footer naming the recipe it comes from.
   *
   * await scaffoldRepo({ directory: "/tmp/my-recipes" });
   * // -> .../skills/example-skill/SKILL.tpl.md, ending "## Source for this Skill"
   */
  it("should write the placeholder skill as a template with the recipe footer", async () => {
    await scaffoldRepo({ directory: target, sousVersion: SOUS_VERSION });

    const skill = fs.readFileSync(
      path.join(
        target,
        "recipes/my-recipes",
        EXAMPLE_RECIPE_NAME,
        "skills/example-skill/SKILL.tpl.md"
      ),
      "utf8"
    );

    expect(skill).toContain("## Source for this Skill");
    expect(skill).toContain(`\`my-recipes/${EXAMPLE_RECIPE_NAME}\` recipe`);
    expect(skill).toContain("- Source Path: {{ sousTemplatePath }}");
  });

  /**
   * The scaffolded CONTRIBUTING.md should name the repository and tell an
   * agent to run sous build, which installs the core skills and compiles the
   * instructions; the README should point at both.
   */
  it("should write a CONTRIBUTING.md that says to run sous build", async () => {
    await scaffoldRepo({ directory: target, sousVersion: SOUS_VERSION });

    const contributing = fs.readFileSync(path.join(target, "CONTRIBUTING.md"), "utf8");
    expect(contributing.startsWith("# Contributing to my-recipes\n")).toBe(true);
    expect(contributing).toContain("Run `sous build` after cloning");

    const readme = fs.readFileSync(path.join(target, "README.md"), "utf8");
    expect(readme).toContain("## Contributing");
    expect(readme).toContain("`CONTRIBUTING.md` says why");
    expect(readme).toContain("run\n`sous build` after cloning");
    expect(readme).toContain("## License");
  });

  /**
   * No scaffolded file should contain an em-dash, which sous's writing
   * standard forbids everywhere, generated files included.
   */
  it("should write no em-dash in any file", async () => {
    const result = await scaffoldRepo({ directory: target, sousVersion: SOUS_VERSION });

    for (const relative of result.files) {
      const text = fs.readFileSync(path.join(target, relative), "utf8");
      expect(text.includes("\u2014"), relative).toBe(false);
    }
  });

  /**
   * Everything the scaffold writes should parse through the very schemas sous
   * uses to read a published repository. A scaffold sous cannot read would be
   * worse than no scaffold at all.
   */
  it("should write files that round-trip through the real parsers", async () => {
    await scaffoldRepo({ directory: target, sousVersion: SOUS_VERSION });

    const manifestPath = path.join(target, "sous.repo.yaml");
    const manifest = parseRepoManifest(
      YAML.parse(fs.readFileSync(manifestPath, "utf8")),
      manifestPath
    );
    expect(manifest.name).toBe("my-recipes");
    expect(Object.keys(manifest.namespaces ?? {})).toEqual(["my-recipes"]);
    expect(manifest.recipes).toEqual([`recipes/my-recipes/${EXAMPLE_RECIPE_NAME}`]);

    const recipePath = path.join(target, manifest.recipes[0]!, "sous.recipe.yaml");
    const recipe = parseRecipeManifest(
      YAML.parse(fs.readFileSync(recipePath, "utf8")),
      recipePath
    );
    expect(recipe.namespace).toBe("my-recipes");
    expect(recipe.name).toBe(EXAMPLE_RECIPE_NAME);
    expect(recipe.version).toBe("0.1.0");
    expect(recipe.contents[0]).toMatchObject({ kind: "skills" });

    // Written by the formats plugin's writer: the header first, and nothing about where the
    // published data lives, so the first release embeds it.
    const text = fs.readFileSync(manifestPath, "utf8");
    expect(text.startsWith("# Note: Comments are systematically removed from this file.\n")).toBe(true);
    expect(manifest.index).toBeUndefined();
    expect(manifest.published).toBeUndefined();
    expect(fs.existsSync(path.join(target, "sous.index.json"))).toBe(false);
  });

  /**
   * The recipe manifest should carry the variables section as a commented-out
   * example, so an author sees the shape without the scaffold declaring a
   * variable nobody asked for.
   */
  it("should show the variables section as a commented example", async () => {
    await scaffoldRepo({ directory: target, sousVersion: SOUS_VERSION });

    const text = fs.readFileSync(
      path.join(target, "recipes/my-recipes", EXAMPLE_RECIPE_NAME, "sous.recipe.yaml"),
      "utf8"
    );

    expect(text).toContain("# variables:");
    expect(text).toContain("#   - name: apiBaseUrl");
    // Commented out, so the parsed manifest declares no variables at all.
    const parsed = YAML.parse(text) as Record<string, unknown>;
    expect(parsed.variables).toBeUndefined();
  });

  /**
   * The CI workflow comes from the repository host named with --host: its files are written
   * beside the scaffold's own, and the README names the workflow.
   */
  it("should write the CI files of the host it is given", async () => {
    const seen: ScaffoldOptions[] = [];
    const result = await scaffoldRepo({ directory: target, sousVersion: SOUS_VERSION, host: "github" }, [workflowHost(seen)]);

    expect(result.host).toBe("github");
    expect(result.files).toContain(".github/workflows/sous-release.yml");
    expect(seen).toEqual([{ name: "my-recipes", namespace: "my-recipes", sousVersion: SOUS_VERSION }]);
    expect(fs.readFileSync(path.join(target, ".github/workflows/sous-release.yml"), "utf8")).toContain("pull_request");
    expect(fs.readFileSync(path.join(target, "README.md"), "utf8")).toContain("`.github/workflows/sous-release.yml`");
  });

  /**
   * On GitLab: the host's file warns as a warning, and the output ends with the files written,
   * with no "What to do next" section (gh-230 item 9, gh-159).
   */
  it("should warn with the host's file warning", async () => {
    const reporter = new BufferedReporter();
    const tools = testTools({ sousVersion: SOUS_VERSION, hosts: [gitlabHost()], reporter });

    await scaffold(tools, { directory: target, host: "gitlab" }, { cwd: process.cwd() });

    expect(reporter.at("warning")).toEqual(["The release job needs SOUS_RELEASE_TOKEN."]);
    expect(tools.results.map((output) => output.title)).not.toContain("What to do next");
    expect(tools.results.at(-1)?.title).toBe("Creating a recipe repository");
  });

  /** With no --host, the host reading the directory's origin remote scaffolds its files. */
  it("should take the host from the git remote when none is named", async () => {
    initRepo(target);
    git(target, "remote", "add", "origin", "https://github.com/o/r.git");

    const result = await scaffoldRepo({ directory: target, sousVersion: SOUS_VERSION }, [workflowHost()]);

    expect(result.host).toBe("github");
    expect(result.files).toContain(".github/workflows/sous-release.yml");
  });

  /** With no --host and no remote, GitHub's CI is written, as today's command always did. */
  it("should write GitHub's CI files when no host is named or found", async () => {
    const result = await scaffoldRepo({ directory: target, sousVersion: SOUS_VERSION }, [workflowHost()]);

    expect(result.host).toBe("github");
    expect(result.files).toContain(".github/workflows/sous-release.yml");
  });

  /** A host nobody adds is a readable error naming the hosts there are. */
  it("should refuse a host no plugin adds", async () => {
    await expect(scaffoldRepo({ directory: target, sousVersion: SOUS_VERSION, host: "bitbucket" }, [workflowHost()])).rejects.toThrow(
      /No repository host is called 'bitbucket'[\s\S]*github/,
    );
  });

  /**
   * scaffoldRepo should take the repository name from the directory when no
   * name is given, and should accept explicit name and namespace overrides.
   *
   * await scaffoldRepo({ directory, name: "custom", namespace: "core" });
   * // -> recipes/core/example/sous.recipe.yaml, declaring namespace "core"
   */
  it("should honour explicit name and namespace overrides", async () => {
    const result = await scaffoldRepo({
      directory: target,
      name: "custom-name",
      namespace: "core",
      sousVersion: SOUS_VERSION,
    });

    expect(result.name).toBe("custom-name");
    expect(result.namespace).toBe("core");

    const manifestPath = path.join(target, "sous.repo.yaml");
    const manifest = parseRepoManifest(
      YAML.parse(fs.readFileSync(manifestPath, "utf8")),
      manifestPath
    );
    expect(manifest.name).toBe("custom-name");
    expect(Object.keys(manifest.namespaces ?? {})).toEqual(["core"]);
    expect(manifest.recipes).toEqual([`recipes/core/${EXAMPLE_RECIPE_NAME}`]);
  });

  /**
   * A directory whose own name is not kebab-case should be lower-cased where
   * that is enough, and rejected with an explanation where it is not.
   *
   * await scaffoldRepo({ directory: ".../My-Recipes" }); // -> name "my-recipes"
   * await scaffoldRepo({ directory: ".../my recipes" }); // throws ConfigError
   */
  it("should lower-case a usable directory name and reject an unusable one", async () => {
    const upper = path.join(tmp.path, "My-Recipes");
    fs.mkdirSync(upper, { recursive: true });
    expect((await scaffoldRepo({ directory: upper, sousVersion: SOUS_VERSION })).name).toBe(
      "my-recipes"
    );

    const spaced = path.join(tmp.path, "my recipes");
    fs.mkdirSync(spaced, { recursive: true });
    let caught: unknown;
    try {
      await scaffoldRepo({ directory: spaced, sousVersion: SOUS_VERSION });
    } catch (error) {
      caught = error;
    }
    expect(isConfigError(caught)).toBe(true);
    expect((caught as Error).message).toContain("--name");
  });

  /**
   * scaffoldRepo should never replace a file that exists: a whole file is
   * skipped and named, and the existing manifest is kept, so the example recipe
   * it would not list is not written either.
   *
   * await scaffoldRepo({ directory }); // a second time, after README.md was edited
   * // -> README.md, CONTRIBUTING.md and sous.repo.yaml skipped; README.md still "edited"
   */
  it("should skip the files that already exist and name them", async () => {
    await scaffoldRepo({ directory: target, sousVersion: SOUS_VERSION });
    fs.writeFileSync(path.join(target, "README.md"), "edited\n", "utf8");
    fs.rmSync(path.join(target, "recipes"), { recursive: true });

    const tools = testTools({ sousVersion: SOUS_VERSION });
    const result = await scaffold(tools, { directory: target }, { cwd: process.cwd() });

    expect(fs.readFileSync(path.join(target, "README.md"), "utf8")).toBe("edited\n");
    expect(result.skipped).toEqual(["sous.repo.yaml", "README.md", "CONTRIBUTING.md"]);
    expect(result.files).toEqual([]);
    expect(fs.existsSync(path.join(target, "recipes"))).toBe(false);

    const notes = tools.results.map((output) => JSON.stringify(output.result));
    expect(notes.some((note) => note.includes("3 files already exist") && note.includes("--overwrite"))).toBe(true);
    expect(notes.some((note) => note.includes("No example recipe was written"))).toBe(true);
  });

  /**
   * With --overwrite, scaffoldRepo should replace the files that exist, so a
   * half-edited scaffold can be reset deliberately.
   */
  it("should overwrite existing files when asked to", async () => {
    await scaffoldRepo({ directory: target, sousVersion: SOUS_VERSION });
    fs.writeFileSync(path.join(target, "README.md"), "edited\n", "utf8");

    const result = await scaffoldRepo({ directory: target, overwrite: true, sousVersion: SOUS_VERSION });

    expect(fs.readFileSync(path.join(target, "README.md"), "utf8")).not.toBe("edited\n");
    expect(result.skipped).toEqual([]);
    expect(result.files).toContain("README.md");
  });

  /**
   * An existing .gitignore should keep every line it had and gain the
   * scaffold's block between sous's marker comments; a second run leaves it
   * exactly as it was.
   *
   * // .gitignore before: "dist/\n"
   * await scaffoldRepo({ directory });
   * // .gitignore after: "dist/\n\n# >>> sous managed: recipe-repository ...\n.DS_Store\n...\n# <<< sous managed: recipe-repository\n"
   */
  it("should add its block to an existing .gitignore and keep the other lines", async () => {
    fs.writeFileSync(path.join(target, ".gitignore"), "dist/\n", "utf8");

    const first = await scaffoldRepo({ directory: target, sousVersion: SOUS_VERSION });
    const text = fs.readFileSync(path.join(target, ".gitignore"), "utf8");

    expect(first.files).toContain(".gitignore");
    expect(text.startsWith("dist/\n\n# >>> sous managed: recipe-repository")).toBe(true);
    expect(text).toContain(".DS_Store\n");
    expect(text.endsWith("# <<< sous managed: recipe-repository\n")).toBe(true);

    const second = await scaffoldRepo({ directory: target, sousVersion: SOUS_VERSION });

    expect(second.files).not.toContain(".gitignore");
    expect(fs.readFileSync(path.join(target, ".gitignore"), "utf8")).toBe(text);
  });

  /**
   * The scaffold should keep every checkout at LF line endings, because sous
   * hashes recipe files byte for byte: an existing .gitattributes keeps its
   * lines and gains the scaffold's block, and a second run changes nothing.
   *
   * // .gitattributes before: "*.png binary\n"
   * await scaffoldRepo({ directory });
   * // .gitattributes after: "*.png binary\n\n# >>> sous managed: recipe-repository ...\n* text=auto eol=lf\n# <<< ...\n"
   */
  it("should add LF line endings to .gitattributes and keep the other lines", async () => {
    fs.writeFileSync(path.join(target, ".gitattributes"), "*.png binary\n", "utf8");

    const first = await scaffoldRepo({ directory: target, sousVersion: SOUS_VERSION });
    const text = fs.readFileSync(path.join(target, ".gitattributes"), "utf8");

    expect(first.files).toContain(".gitattributes");
    expect(text.startsWith("*.png binary\n\n# >>> sous managed: recipe-repository")).toBe(true);
    expect(text).toContain("\n* text=auto eol=lf\n");
    expect(text.endsWith("# <<< sous managed: recipe-repository\n")).toBe(true);

    const second = await scaffoldRepo({ directory: target, sousVersion: SOUS_VERSION });

    expect(second.files).not.toContain(".gitattributes");
    expect(fs.readFileSync(path.join(target, ".gitattributes"), "utf8")).toBe(text);
  });

  /**
   * --in-sous-directory should write the manifest into .sous/, where sous also
   * looks for it, and a second run should find it there and keep it.
   *
   * await scaffoldRepo({ directory, inSousDirectory: true }); // -> .sous/sous.repo.yaml
   */
  it("should write the manifest into .sous/ when asked to", async () => {
    const result = await scaffoldRepo({ directory: target, inSousDirectory: true, sousVersion: SOUS_VERSION });

    expect(result.manifest).toBe(".sous/sous.repo.yaml");
    expect(fs.existsSync(path.join(target, ".sous", "sous.repo.yaml"))).toBe(true);
    expect(fs.existsSync(path.join(target, "sous.repo.yaml"))).toBe(false);

    const again = await scaffoldRepo({ directory: target, sousVersion: SOUS_VERSION });

    expect(again.skipped).toContain(".sous/sous.repo.yaml");
    expect(fs.existsSync(path.join(target, "sous.repo.yaml"))).toBe(false);
  });

  /**
   * --workflow, --example and --readme (and their --no- forms) belong to
   * --for-project; without it they are refused, naming the switch given.
   */
  it("should refuse the project switches without --for-project", async () => {
    await expect(scaffoldRepo({ directory: target, example: false, sousVersion: SOUS_VERSION })).rejects.toThrow(
      "--no-example only applies with --for-project.",
    );
  });

  /**
   * A dry run should report exactly the files it would write and write none of
   * them.
   *
   * await scaffoldRepo({ directory, dryRun: true }); // -> { dryRun: true, files: [...] }
   */
  it("should write nothing on a dry run", async () => {
    const result = await scaffoldRepo({
      directory: target,
      dryRun: true,
      sousVersion: SOUS_VERSION,
    });

    expect(result.dryRun).toBe(true);
    expect(result.files.length).toBeGreaterThan(0);
    expect(fs.readdirSync(target)).toEqual([]);
  });

});

describe("scaffoldRepo() with --for-project", () => {
  let tmp: TmpDir;
  let project: string;

  beforeEach(() => {
    tmp = makeTmpDir("sous-scaffold-project-");
    project = path.join(tmp.path, "harbor-web");
    fs.mkdirSync(project, { recursive: true });
    fs.writeFileSync(path.join(project, "README.md"), "# Harbor web\n\nThe website.\n", "utf8");
  });

  afterEach(() => {
    tmp.cleanup();
  });

  /**
   * Without a terminal and with no switch, --for-project should write
   * sous.repo.yaml alone: its name and the folders a project's own recipes
   * live in, and nothing about where the published data goes.
   *
   * await scaffoldRepo({ directory, forProject: true });
   * // -> sous.repo.yaml: "formatVersion: 1\nname: harbor-web\nrecipes:\n  - .sous/recipes/*\n"
   */
  it("should write only the manifest when nothing asks for more", async () => {
    const result = await scaffoldRepo({ directory: project, forProject: true, sousVersion: SOUS_VERSION }, [workflowHost()]);

    expect(result.files).toEqual(["sous.repo.yaml"]);
    expect(result.host).toBeUndefined();
    expect(fs.readFileSync(path.join(project, "README.md"), "utf8")).toBe("# Harbor web\n\nThe website.\n");
    expect(fs.readFileSync(path.join(project, "sous.repo.yaml"), "utf8")).toBe(
      "# Note: Comments are systematically removed from this file.\nformatVersion: 1\nname: harbor-web\nrecipes:\n  - .sous/recipes/*\n",
    );
  });

  /**
   * In a terminal, --for-project should ask about the workflow, the example
   * recipe and the README section, one at a time and in that order, and write
   * what was answered yes.
   */
  it("should ask about each addition in a terminal and write the ones answered yes", async () => {
    const prompter = scriptedPrompter([true, true, false]);
    const tools = testTools({ sousVersion: SOUS_VERSION, hosts: [workflowHost()], prompter });

    const result = await scaffold(tools, { directory: project, forProject: true }, { cwd: process.cwd() });

    expect(prompter.asked).toEqual([
      "Add a CI workflow that checks recipe changes and releases them after a merge?",
      "Add an example recipe in .sous/recipes/example?",
      "Add a section about this project's recipes to README.md?",
    ]);
    expect(result.files).toEqual([
      "sous.repo.yaml",
      ".sous/recipes/example/sous.recipe.yaml",
      ".sous/recipes/example/skills/example-skill/SKILL.tpl.md",
      ".github/workflows/sous-release.yml",
    ]);

    const recipePath = path.join(project, ".sous/recipes/example/sous.recipe.yaml");
    const recipe = parseRecipeManifest(YAML.parse(fs.readFileSync(recipePath, "utf8")), recipePath);
    expect(recipe.name).toBe(EXAMPLE_RECIPE_NAME);
  });

  /**
   * Each switch should answer its question, so none is asked; --readme adds a
   * marked section to the existing README.md and keeps every line it had.
   *
   * await scaffoldRepo({ directory, forProject: true, workflow: false, example: false, readme: true });
   * // -> README.md gains "<!-- >>> sous managed: recipe-repository ... -->", "## Recipes", ...
   */
  it("should take each answer from its switch and add the README section in place", async () => {
    const prompter = scriptedPrompter([]);
    const tools = testTools({ sousVersion: SOUS_VERSION, hosts: [workflowHost()], prompter });

    const result = await scaffold(tools, { directory: project, forProject: true, workflow: false, example: false, readme: true }, { cwd: process.cwd() });
    const readme = fs.readFileSync(path.join(project, "README.md"), "utf8");

    expect(prompter.asked).toEqual([]);
    expect(result.files).toEqual(["sous.repo.yaml", "README.md"]);
    expect(readme.startsWith("# Harbor web\n\nThe website.\n\n<!-- >>> sous managed: recipe-repository")).toBe(true);
    expect(readme).toContain("## Recipes\n");
    expect(readme).toContain("sous repo add <the URL of this repository>\n");
  });

  /**
   * Under --yes, a question no switch answers takes its default, which adds
   * nothing, even in a terminal.
   */
  it("should add nothing a switch did not ask for under --yes", async () => {
    const prompter = scriptedPrompter([]);
    const tools = testTools({ sousVersion: SOUS_VERSION, hosts: [workflowHost()], prompter });

    const result = await scaffold(tools, { directory: project, forProject: true, yes: true, example: true }, { cwd: process.cwd() });

    expect(prompter.asked).toEqual([]);
    expect(result.files).toEqual(["sous.repo.yaml", ".sous/recipes/example/sous.recipe.yaml", ".sous/recipes/example/skills/example-skill/SKILL.tpl.md"]);
  });

  /**
   * --for-project --in-sous-directory should write the manifest into .sous/,
   * with the same recipe folders, which are relative to the project root.
   */
  it("should write the manifest into .sous/ with --in-sous-directory", async () => {
    const result = await scaffoldRepo({ directory: project, forProject: true, inSousDirectory: true, sousVersion: SOUS_VERSION });

    expect(result.files).toEqual([".sous/sous.repo.yaml"]);
    const manifestPath = path.join(project, ".sous/sous.repo.yaml");
    expect(parseRepoManifest(YAML.parse(fs.readFileSync(manifestPath, "utf8")), manifestPath).recipes).toEqual([".sous/recipes/*"]);
  });

  /** An existing manifest is kept, and named, unless --overwrite replaces it. */
  it("should keep an existing manifest unless told to overwrite it", async () => {
    fs.writeFileSync(path.join(project, "sous.repo.yaml"), "recipes: recipes/*\n", "utf8");

    const kept = await scaffoldRepo({ directory: project, forProject: true, sousVersion: SOUS_VERSION });
    expect(kept.skipped).toEqual(["sous.repo.yaml"]);
    expect(fs.readFileSync(path.join(project, "sous.repo.yaml"), "utf8")).toBe("recipes: recipes/*\n");

    const replaced = await scaffoldRepo({ directory: project, forProject: true, overwrite: true, sousVersion: SOUS_VERSION });
    expect(replaced.files).toEqual(["sous.repo.yaml"]);
    expect(fs.readFileSync(path.join(project, "sous.repo.yaml"), "utf8")).toContain(".sous/recipes/*");
  });
});
