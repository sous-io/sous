/**
 * Every command that takes `--dry-run` and reads repository data, end to end through the real CLI
 * (#332): a dry run reads upstream when the real run would, and writes nothing, not the index
 * cache, the store, the lockfile, the config or any output.
 *
 * The project trusts one local fixture repository with `store.freshnessSeconds: 0`, so every
 * command that reads an index reads it upstream. After the project is built, the repository
 * publishes things the cache has never seen (a newer `workflow/alpha` and a new `tools/delta`);
 * where a command's output can show what it read, the test checks it shows them.
 *
 * Everything runs against local fixtures read through the `local` provider; the built-in `sous`
 * repository cannot be reached from a test machine, which every command tolerates.
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { hashDirectory } from "@sous-io/sous-plugin-formats";
import { makeTmpDir, type TmpDir } from "../utils/tmp.js";
import { buildFixtureRepo, gitIn, writeFixtureFile } from "../utils/fixture-repo.js";
import { binPath } from "../utils/sous-bin.js";

/** Per-test budget: every one of these boots the real CLI. */
const CLI_TIMEOUT = 120_000;

type RunResult = { status: number | null; output: string };

let tmp: TmpDir;
let sousHome: string;
let repo: string;
let other: string;
let projectRoot: string;

/** Runs `sous <args...>` through the real bin, with no terminal and this test's sous home. */
function sous(cwd: string, ...args: string[]): RunResult {
  const env: NodeJS.ProcessEnv = { ...process.env, SOUS_HOME: sousHome };
  delete env.SOUS_CONFIG;
  delete env.SOUS_DIR;
  delete env.SOUS_CONFD;
  // A build in CI holds always-pull moves (ADR 0053); these tests build as a developer would, on every machine.
  delete env.CI;
  const result = spawnSync(process.execPath, [binPath, ...args], { cwd, encoding: "utf8", env, input: "" });
  // eslint-disable-next-line no-control-regex
  return { status: result.status, output: `${result.stdout}${result.stderr}`.replace(/\u001B\[[0-9;]*m/g, "") };
}

/** Runs a setup step and fails the test, showing what it printed, unless it succeeded. */
function sousOk(cwd: string, ...args: string[]): RunResult {
  const result = sous(cwd, ...args);
  expect(result.status, result.output).toBe(0);
  return result;
}

/**
 * Every file under a directory, with its contents. The startup facts the bin records for itself on
 * every run are left out: they say nothing about what a command did.
 */
function snapshot(directory: string): Record<string, string> {
  const files: Record<string, string> = {};
  if (!fs.existsSync(directory)) return files;
  for (const entry of fs.readdirSync(directory, { recursive: true, withFileTypes: true })) {
    const full = path.join(entry.parentPath, entry.name);
    const relative = path.relative(directory, full);
    if (entry.isFile() && !relative.startsWith(path.join("cache", "startup"))) {
      files[relative] = fs.readFileSync(full, "utf8");
    }
  }
  return files;
}

/** Runs a dry run and checks it succeeded and left the sous home and the project as they were. */
function dryRun(cwd: string, ...args: string[]): string {
  const before = { home: snapshot(sousHome), project: snapshot(projectRoot), cwd: snapshot(cwd) };
  const result = sous(cwd, ...args, "--dry-run", "--non-interactive");

  expect(result.status, result.output).toBe(0);
  expect(snapshot(sousHome), result.output).toEqual(before.home);
  expect(snapshot(projectRoot), result.output).toEqual(before.project);
  expect(snapshot(cwd), result.output).toEqual(before.cwd);

  return result.output;
}

/** Publishes a recipe version upstream: its files, its index entry with the real hash, a commit and a tag. */
async function publish(namespace: string, name: string, version: string): Promise<void> {
  const relative = `recipes/${namespace}/${name}`;
  const recipeDir = path.join(repo, relative);
  writeFixtureFile(
    path.join(recipeDir, "sous.recipe.json"),
    JSON.stringify({ formatVersion: 1, namespace, name, version, contents: [{ kind: "skills", include: ["skills/**/*.md"] }] }, null, 2)
  );
  writeFixtureFile(path.join(recipeDir, "skills", name, "SKILL.md"), `# ${name}\n\nVersion ${version}.\n`);

  const manifestPath = path.join(repo, "sous.repo.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { namespaces: Record<string, unknown>; recipes: string[] };
  manifest.namespaces[namespace] ??= { description: `The ${namespace} namespace` };
  if (!manifest.recipes.includes(relative)) manifest.recipes.push(relative);
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  const indexPath = path.join(repo, "sous.index.json");
  const index = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
    namespaces: Record<string, unknown>;
    recipes: Record<string, { path: string; versions: Record<string, unknown> }>;
  };
  const key = `${namespace}/${name}`;
  index.namespaces[namespace] ??= { description: `The ${namespace} namespace` };
  index.recipes[key] ??= { path: relative, versions: {} };
  index.recipes[key]!.versions[version] = {
    hash: await hashDirectory(recipeDir),
    tag: `${key}@${version}`,
    prerelease: false,
    releasedAt: "2026-02-01T00:00:00.000Z",
  };
  fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));

  gitIn(repo, "add", "-A");
  gitIn(repo, "commit", "--quiet", "-m", `Release ${key}@${version}`);
  gitIn(repo, "tag", `${key}@${version}`);
}

describe("every --dry-run reads upstream and writes nothing", () => {
  beforeAll(async () => {
    tmp = makeTmpDir("sous-dry-runs-");
    sousHome = path.join(tmp.path, "sous-home");
    repo = path.join(tmp.path, "dry-recipes");
    other = path.join(tmp.path, "other-recipes");
    projectRoot = path.join(tmp.path, "project");

    await buildFixtureRepo(repo, "dry-recipes", [
      { namespace: "workflow", name: "alpha", version: "1.0.0", files: { "skills/alpha/SKILL.md": "# alpha\n" } },
      { namespace: "workflow", name: "beta", version: "1.0.0", files: { "skills/beta/SKILL.md": "# beta\n" } },
    ]);
    await buildFixtureRepo(other, "other-recipes", [
      { namespace: "extras", name: "omega", version: "1.0.0", files: { "skills/omega/SKILL.md": "# omega\n" } },
    ]);

    writeFixtureFile(
      path.join(projectRoot, ".sous", "sous.config.js"),
      [
        "export const config = {",
        '  name: "Dry Runs",',
        '  _vars: { projectRoot: "${sousDir}/.." },',
        '  repos: { "the-pantry": { enabled: false } }, subscriptions: { core: { enabled: false } },',
        "  store: { freshnessSeconds: 0 },",
        '  compilation: { targets: [{ entryPoint: "${sousDir}/prompts/CLAUDE.md", outputs: [{ destinationFile: "${projectRoot}/CLAUDE.md" }] }] },',
        "};",
        "",
      ].join("\n")
    );
    writeFixtureFile(path.join(projectRoot, ".sous", "prompts", "CLAUDE.md"), "# dry runs\n");

    sousOk(projectRoot, "repo", "add", repo, "--name", "fixtures", "--trust");
    sousOk(projectRoot, "subscription", "add", "workflow/alpha", "--yes", "--no-build", "--always-pull");
    sousOk(projectRoot, "subscription", "add", "workflow/beta", "--yes", "--no-build");
    sousOk(projectRoot, "build");

    // Upstream moves on after the cache last read it.
    await publish("workflow", "alpha", "1.1.0");
    await publish("tools", "delta", "1.0.0");
  }, CLI_TIMEOUT * 2);

  afterAll(() => {
    tmp.cleanup();
  });

  /** `sous build --dry-run` reads upstream and shows the pin always-pull would move. */
  it("build", () => {
    const output = dryRun(projectRoot, "build");
    expect(output).toMatch(/workflow\/alpha[^\n]*1\.0\.0[^\n]*1\.1\.0/);
  }, CLI_TIMEOUT);

  /** `sous update --dry-run` plans against what upstream publishes now. */
  it("update", () => {
    const output = dryRun(projectRoot, "update");
    expect(output).toContain("Updating workflow/alpha from version 1.0.0 to version 1.1.0");
  }, CLI_TIMEOUT);

  /** `sous lock rebuild --dry-run` resolves against what upstream publishes now. */
  it("lock rebuild", () => {
    const output = dryRun(projectRoot, "lock", "rebuild");
    expect(output).toMatch(/workflow\/alpha[^\n]*1\.1\.0/);
  }, CLI_TIMEOUT);

  /** `sous subscription add --dry-run` finds a recipe the cache has never seen, and downloads it to read it. */
  it("subscription add", () => {
    const output = dryRun(projectRoot, "subscription", "add", "tools/delta");
    expect(output).toContain("tools/delta");
    expect(output).not.toContain("could not download");
  }, CLI_TIMEOUT);

  /** `sous subscription remove`, `disable` and `enable` with `--dry-run` write nothing. */
  it("subscription remove, disable and enable", () => {
    dryRun(projectRoot, "subscription", "remove", "workflow/beta", "--yes");
    dryRun(projectRoot, "subscription", "disable", "workflow/beta");
    dryRun(projectRoot, "subscription", "enable", "workflow/beta");
  }, CLI_TIMEOUT);

  /** `sous repo add --dry-run` reads a repository the project trusts already, as the real run does. */
  it("repo add, trusted", () => {
    const output = dryRun(projectRoot, "repo", "add", repo, "--name", "fixtures");
    expect(output).toContain("tools");
  }, CLI_TIMEOUT);

  /** `sous repo add --dry-run` never reads a repository the project does not trust yet, and says so. */
  it("repo add, untrusted", () => {
    const output = dryRun(projectRoot, "repo", "add", other, "--name", "other");
    expect(output).toContain("did not read it");
  }, CLI_TIMEOUT);

  /** `sous repo remove`, `repo trust` and `repo link` with `--dry-run` write nothing. */
  it("repo remove, trust and link", () => {
    dryRun(projectRoot, "repo", "remove", "fixtures", "--yes");
    dryRun(projectRoot, "repo", "trust", other, "--yes");
    dryRun(projectRoot, "repo", "link", "fixtures", repo, "--yes");
  }, CLI_TIMEOUT);

  /** `sous doctor --dry-run` reads and resolves as the real run does, and writes nothing. */
  it("doctor", () => {
    dryRun(projectRoot, "doctor");
  }, CLI_TIMEOUT);

  /** The commands that build or ask with `--dry-run` write nothing either. */
  it("compile, prune, migrate and vars ask", () => {
    dryRun(projectRoot, "compile");
    dryRun(projectRoot, "prune");
    dryRun(projectRoot, "migrate");
    dryRun(projectRoot, "vars", "ask");
  }, CLI_TIMEOUT);

  /** `sous init --dry-run` in a new directory writes nothing there or in the sous home. */
  it("init", () => {
    const fresh = path.join(tmp.path, "fresh");
    fs.mkdirSync(fresh, { recursive: true });
    dryRun(fresh, "init", "--yes");
  }, CLI_TIMEOUT);
});
