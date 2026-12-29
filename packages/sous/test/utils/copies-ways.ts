/**
 * The end-to-end tests of a recipe's `copies` run the same recipe every way a project can use a
 * recipe, through the real CLI:
 *
 * - a project's own recipe, built from the project's working tree (the project is the repository);
 * - a recipe in a repository linked with `sous repo link`, read from the checkout;
 * - a recipe released with `sous repo release` and installed, from a repository with an index
 *   file, and from one that publishes through its tags alone.
 *
 * Every repository is a real local git repository in a temporary directory, every run has its own
 * `SOUS_HOME` there, and nothing reaches the network.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { expect } from "vitest";
import { commitAll, git, initRepo, writeFile } from "./git-repo.js";
import { binPath } from "./sous-bin.js";

/** One way a project uses a recipe. */
export type Way = "project" | "linked" | "installed-index" | "installed-tags";

/** Every way, in the order the tests run them. */
export const WAYS: readonly Way[] = ["project", "linked", "installed-index", "installed-tags"];

/** The ways that read the recipe from a working copy at build. */
export const WORKING_COPY_WAYS: readonly Way[] = ["project", "linked"];

/** The ways that install a released version. */
export const INSTALLED_WAYS: readonly Way[] = ["installed-index", "installed-tags"];

/** A way's name as a test title shows it. */
export function describeWay(way: Way): string {
  return {
    project: "a project's own recipe",
    linked: "a recipe used through sous repo link",
    "installed-index": "an installed recipe from a repository with an index file",
    "installed-tags": "an installed recipe from a tags-only repository",
  }[way];
}

/** What one run of the CLI printed, colors removed. */
export type RunResult = { stdout: string; stderr: string; output: string; status: number | null };

/** Text with every run of white space made one space, so a sentence the terminal wrapped reads whole. */
export function flat(text: string): string {
  return text.replace(/\s+/g, " ");
}

/** A file's content: text, or bytes. */
export type FileContent = string | Uint8Array;

/** One recipe of the namespace `tooling`, in the folder `recipes/tooling/<name>`. */
export interface RecipeSpec {
  readonly name: string;
  /** Manifest keys beside `formatVersion`, `namespace`, `name` and `version` (1.0.0 unless given). */
  readonly manifest: Record<string, unknown>;
  /** Files inside the recipe folder, by their path in it. */
  readonly files?: Record<string, FileContent>;
}

/** A repository holding recipes and the files their copies read. */
export interface RepoSpec {
  readonly recipes: readonly RecipeSpec[];
  /** Files at their repository paths, outside the recipe folders. */
  readonly files?: Record<string, FileContent>;
  /** The recipes the project subscribes to; every recipe unless given. */
  readonly subscribe?: readonly string[];
  /** Runs after the files are written and before the first commit (a `.gitignore`, a link). */
  readonly beforeCommit?: (root: string) => void;
  /** Runs after the first commit (an untracked file). */
  readonly afterCommit?: (root: string) => void;
}

/** A project set up to use the recipes of a repository one way, after its first build. */
export interface Setup {
  readonly way: Way;
  /** The repository's root; the project itself for a project's own recipe. */
  readonly repo: string;
  /** The project that builds. */
  readonly project: string;
  /** The `SOUS_HOME` of every command of this setup. */
  readonly home: string;
  /** The release run, for an installed or linked recipe. */
  readonly release?: RunResult;
  /** The first build. */
  readonly built: RunResult;
}

/** The recipe folder's path inside a repository. */
export function recipePath(name: string): string {
  return `recipes/tooling/${name}`;
}

/** The manifest a recipe spec writes, as a value. */
export function manifestOf(recipe: RecipeSpec): Record<string, unknown> {
  return {
    formatVersion: 1,
    namespace: "tooling",
    name: recipe.name,
    version: "1.0.0",
    contents: [{ kind: "skills", include: ["skills/**/*"] }],
    ...recipe.manifest,
  };
}

/** Writes a file at a path inside `root`, as text or bytes. */
export function writeAt(root: string, relative: string, content: FileContent): void {
  if (typeof content === "string") {
    writeFile(root, relative, content);
    return;
  }
  const target = path.join(root, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

/** Writes a recipe's manifest (JSON, which YAML reads) and files. */
export function writeRecipe(root: string, recipe: RecipeSpec): void {
  writeFile(root, `${recipePath(recipe.name)}/sous.recipe.yaml`, `${JSON.stringify(manifestOf(recipe), null, 2)}\n`);
  for (const [file, content] of Object.entries(recipe.files ?? {})) {
    writeAt(root, `${recipePath(recipe.name)}/${file}`, content);
  }
}

/** Every file under a folder, by its posix path relative to it, with its bytes; `{}` when it is missing. */
export function readTree(dir: string): Record<string, Buffer> {
  if (!fs.existsSync(dir)) {
    return {};
  }
  const files: Record<string, Buffer> = {};
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const full = path.join(entry.parentPath, entry.name);
      files[path.relative(dir, full).split(path.sep).join("/")] = fs.readFileSync(full);
    }
  }
  return files;
}

/** The text of every file under a folder, by its relative path. */
export function readTextTree(dir: string): Record<string, string> {
  return Object.fromEntries(Object.entries(readTree(dir)).map(([file, bytes]) => [file, bytes.toString("utf8")]));
}

/** A project's installed skill folder. */
export function skillDir(project: string, skill: string): string {
  return path.join(project, ".claude", "skills", skill);
}

/** A project's lockfile, parsed. */
export function readLockfile(project: string): Record<string, unknown> & {
  recipes: Record<string, Record<string, unknown>>;
  repos: Record<string, { identity: string }>;
} {
  return JSON.parse(fs.readFileSync(path.join(project, ".sous", "sous.lock.json"), "utf8")) as never;
}

/**
 * The store folder of one version of a recipe the project's lockfile pins from the repository
 * `fixtures`, with `+copies` appended to the version for its copied files.
 */
export function storeEntry(home: string, project: string, recipe: string, version: string): string {
  const identity = readLockfile(project).repos.fixtures!.identity;
  return path.join(home, "cache", ...identity.split("/"), ...recipe.split("/"), version);
}

/** The released index of a repository with an index file. */
export function readIndex(repo: string): { recipes: Record<string, { versions: Record<string, Record<string, unknown>> }> } {
  return JSON.parse(fs.readFileSync(path.join(repo, "sous.index.json"), "utf8")) as never;
}

/** The message of an annotated tag. */
export function tagMessage(repo: string, tag: string): string {
  return git(repo, "tag", "-l", "--format=%(contents)", tag);
}

/**
 * What a release recorded for one version: the recipe folder's hash and the copies hash, from the
 * index file when the repository has one, otherwise from the tag message's trailers. A value the
 * release did not record is `undefined`.
 */
export function releasedHashes(repo: string, recipe: string, version: string): { hash?: string; copies?: string } {
  if (fs.existsSync(path.join(repo, "sous.index.json"))) {
    const entry = readIndex(repo).recipes[recipe]?.versions[version] as { hash?: string; copies?: { hash: string } } | undefined;
    return { hash: entry?.hash, copies: entry?.copies?.hash };
  }
  const message = tagMessage(repo, `${recipe}@${version}`);
  return { hash: /^Sous-Hash: (\S+)$/m.exec(message)?.[1], copies: /^Sous-Copies-Hash: (\S+)$/m.exec(message)?.[1] };
}

/** The config every test project starts from: no repository but the ones a test adds. */
function projectConfig(projectRecipes: boolean): string {
  return [
    "export const config = {",
    '  repos: { "the-pantry": { enabled: false } },',
    "  subscriptions: { core: { enabled: false } },",
    ...(projectRecipes ? ['  projectRecipes: { paths: ["recipes/tooling/*"] },'] : []),
    "};",
    "",
  ].join("\n");
}

/**
 * The temporary world of one test file: its directories, and the CLI runs in them.
 *
 * ```ts
 * const world = new CopiesWorld("sous-copies-verbatim-");
 * const setup = world.setUp("installed-tags", spec);
 * // setup.project holds .claude/skills/... after its first build
 * ```
 */
export class CopiesWorld {
  /** The temporary directory, links resolved so paths compare equal. */
  readonly root: string;
  private count = 0;

  constructor(prefix: string) {
    this.root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  }

  /** Removes everything the world wrote. */
  cleanup(): void {
    fs.rmSync(this.root, { recursive: true, force: true });
  }

  /** A new folder in the world, named `<name>-<n>`, not yet created. */
  dir(name: string): string {
    this.count += 1;
    return path.join(this.root, `${name}-${this.count}`);
  }

  /** Runs `sous <args...>` from `cwd` with `home` as `SOUS_HOME`, ambient sous variables removed. */
  sous(cwd: string, home: string, ...args: string[]): RunResult {
    return this.sousWith({}, cwd, home, ...args);
  }

  /** The same, with `extra` variables added to the environment (a `PATH` holding a stand-in command). */
  sousWith(extra: Record<string, string>, cwd: string, home: string, ...args: string[]): RunResult {
    const env: NodeJS.ProcessEnv = { ...process.env, ...extra, SOUS_HOME: home };
    for (const name of ["SOUS_CONFIG", "SOUS_DIR", "SOUS_CONFD", "SOUS_SKIP_SOUS_VERSION_CHECKS", "SOUS_SKIP_PLUGIN_CHECKS", "CI"]) {
      delete env[name];
    }
    const result = spawnSync(process.execPath, [binPath, ...args], { cwd, encoding: "utf8", env });
    const strip = (text: string) => (text ?? "").replace(/\x1b\[[0-9;]*m/g, "");
    const stdout = strip(result.stdout);
    const stderr = strip(result.stderr);
    return { stdout, stderr, output: `${stdout}${stderr}`, status: result.status };
  }

  /** The same, failing the test with everything printed unless it succeeded. */
  sousOk(cwd: string, home: string, ...args: string[]): RunResult {
    const result = this.sous(cwd, home, ...args);
    expect(result.status, `sous ${args.join(" ")}\n${result.output}`).toBe(0);
    return result;
  }

  /**
   * Writes a repository and makes its first commit. `index` is how it publishes: `sous.index.json`,
   * `tags`, or `project` for a project whose own recipes are the spec's (no repository manifest).
   */
  repository(spec: RepoSpec, index: "sous.index.json" | "tags" | "project"): string {
    const root = this.dir(index === "project" ? "project" : "repo");
    fs.mkdirSync(root, { recursive: true });

    for (const [file, content] of Object.entries(spec.files ?? {})) {
      writeAt(root, file, content);
    }
    for (const recipe of spec.recipes) {
      writeRecipe(root, recipe);
    }
    if (index === "project") {
      writeFile(root, ".sous/sous.config.js", projectConfig(true));
    } else {
      writeFile(
        root,
        "sous.repo.yaml",
        `${JSON.stringify(
          {
            formatVersion: 1,
            name: "fixtures",
            index,
            namespaces: { tooling: { description: "Tools for the copies tests." } },
            recipes: spec.recipes.map((recipe) => recipePath(recipe.name)),
          },
          null,
          2
        )}\n`
      );
    }

    initRepo(root);
    spec.beforeCommit?.(root);
    commitAll(root, "the first commit");
    spec.afterCommit?.(root);
    return root;
  }

  /**
   * A project subscribed to the given recipes of a released repository, not yet built; linked to the
   * repository's checkout when `linked`.
   */
  subscriber(repo: string, home: string, recipes: readonly string[], linked: boolean): string {
    const project = this.dir("subscriber");
    writeFile(project, ".sous/sous.config.js", projectConfig(false));
    this.sousOk(project, home, "repo", "add", repo, "--name", "fixtures", "--trust");
    for (const recipe of recipes) {
      this.sousOk(project, home, "subscription", "add", recipe, "--yes", "--no-build");
    }
    if (linked) {
      this.sousOk(project, home, "repo", "link", "fixtures", repo, "--yes");
    }
    return project;
  }

  /**
   * Sets a repository up for a way, releases it unless it is the project's own, and subscribes,
   * without building. `edit` then changes the repository's working copy, uncommitted, as an author
   * would: what a build from a working copy (a project's own recipe, a linked recipe) then sees.
   */
  prepare(way: Way, spec: RepoSpec, edit?: (repo: string) => void): Omit<Setup, "built"> {
    const home = this.dir("home");

    if (way === "project") {
      const project = this.repository(spec, "project");
      edit?.(project);
      return { way, repo: project, project, home };
    }

    const repo = this.repository(spec, way === "installed-tags" ? "tags" : "sous.index.json");
    const release = this.sousOk(repo, home, "repo", "release", "--yes");
    const recipes = spec.subscribe ?? spec.recipes.map((recipe) => `tooling/${recipe.name}`);
    const project = this.subscriber(repo, home, recipes, way === "linked");
    edit?.(repo);
    return { way, repo, project, home, release };
  }

  /** `prepare`, then the project's first build, which must succeed. */
  setUp(way: Way, spec: RepoSpec, edit?: (repo: string) => void): Setup {
    const prepared = this.prepare(way, spec, edit);
    return { ...prepared, built: this.sousOk(prepared.project, prepared.home, "build") };
  }
}
