/**
 * The migration that moves a project off `sous-recipes`, end to end through the real CLI.
 *
 * `sous-recipes` is no longer built in: its recipes moved to `the-pantry`, each at the patch
 * version after the last one `sous-recipes` published, and the core recipe moved to `sous`. A
 * project last migrated to sous 1.1.0 still pins recipes from `sous-recipes`; the 1.2.0 migration
 * (`packages/sous-plugin-recipes/src/part-b/moved/migration.ts`) moves its lockfile and its config.
 *
 * `the-pantry` is pointed at a local fixture repository through `repos.the-pantry.url`, which is
 * where the migration reads it from. Every run is offline: `fetch` throws, git may only use local
 * paths, and `SOUS_HOME` is inside the test's temporary directory.
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTmpDir, type TmpDir } from "../utils/tmp.js";
import { buildFixtureRepo, writeFixtureFile } from "../utils/fixture-repo.js";
import { SOUS_VERSION } from "../utils/package-info.js";
import { binPath } from "../utils/sous-bin.js";

/** Per-test budget: each one boots the real CLI more than once. */
const CLI_TIMEOUT = 120_000;

type RunResult = { stdout: string; stderr: string; status: number | null; output: string };

type LockFile = {
  migratedVersion?: string;
  repos: Record<string, { url: string; identity?: string }>;
  recipes: Record<string, { repo: string; version: string; hash: string; requestedBy: string[]; pins?: unknown }>;
};

/** A hash that no real folder has: the old pins from `sous-recipes`, which the migration replaces. */
const OLD_HASH = `sha256-${"0".repeat(64)}`;

let tmp: TmpDir;
let pantry: string;
let offlineHook: string;
/** The real hash of each recipe the fixture `the-pantry` publishes, by key. */
const pantryHashes: Record<string, string> = {};

/** Strips ANSI color codes and joins wrapped lines, so a message reads as one sentence. */
const plain = (text: string): string => text.replace(/\x1b\[[0-9;]*m/g, "").replace(/\s+/g, " ");

/** Runs `sous <args...>` from `cwd` with no network and the store inside the temp tree. */
function sous(cwd: string, ...args: string[]): RunResult {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SOUS_HOME: path.join(tmp.path, "sous-home"),
    GITHUB_TOKEN: "offline-test-token",
    GIT_ALLOW_PROTOCOL: "file",
    NODE_OPTIONS: `--import=${pathToFileURL(offlineHook).href}`,
  };
  delete env.SOUS_CONFIG;
  delete env.SOUS_DIR;
  delete env.SOUS_CONFD;
  const result = spawnSync(process.execPath, [binPath, ...args], { cwd, encoding: "utf8", env });

  return { stdout: result.stdout, stderr: result.stderr, status: result.status, output: plain(`${result.stdout}${result.stderr}`) };
}

/** The lockfile a project pinned to `sous-recipes` has, last migrated to sous 1.1.0. */
function oldLockfile(): LockFile {
  return {
    formatVersion: 1,
    migratedVersion: "1.1.0",
    repos: {
      "sous-recipes": { url: "https://github.com/sous-io/sous-recipes", identity: "github.com/sous-io/sous-recipes" },
    },
    recipes: {
      "core/sous-skills": { repo: "sous-recipes", version: "1.1.0", hash: OLD_HASH, requestedBy: ["project"], kind: "subscribes" },
      "workflow/task-files": { repo: "sous-recipes", version: "1.2.0", hash: OLD_HASH, requestedBy: ["project"], kind: "subscribes" },
      "workflow/sub-agent-delegation": {
        repo: "sous-recipes",
        version: "1.4.2",
        hash: OLD_HASH,
        requestedBy: ["project", "workflow/task-files"],
        kind: "subscribes",
        pins: { "workflow/task-files": { version: "1.4.1", hash: OLD_HASH } },
      },
    },
  } as LockFile & { formatVersion: number };
}

/** Writes a project: its config text (`sous.config.jsonc`) and its lockfile. */
function project(name: string, config: string, lockfile: object): string {
  const root = path.join(tmp.path, name);
  writeFixtureFile(path.join(root, ".sous", "sous.config.jsonc"), config);
  writeFixtureFile(path.join(root, ".sous", "sous.lock.json"), `${JSON.stringify(lockfile, null, 2)}\n`);
  return root;
}

/** Reads a project's lockfile back. */
function readLock(root: string): LockFile {
  return JSON.parse(fs.readFileSync(path.join(root, ".sous", "sous.lock.json"), "utf8")) as LockFile;
}

/** Reads a project's config text back. */
function readConfig(root: string): string {
  return fs.readFileSync(path.join(root, ".sous", "sous.config.jsonc"), "utf8");
}

/** The config of a project subscribed to two moved recipes, with an exact pin and a range that still matches. */
function pinnedConfig(pantryUrl: string): string {
  return [
    "{",
    "  // A project that subscribed to recipes from sous-recipes.",
    '  "name": "Moved Project",',
    '  "repos": {',
    "    // the-pantry is read from a local copy.",
    `    "the-pantry": { "url": ${JSON.stringify(pantryUrl)} }`,
    "  },",
    '  "subscriptions": {',
    "    // An exact pin, which the-pantry no longer publishes.",
    '    "workflow/task-files": { "range": "1.2.0" },',
    "    // A range the new version still matches.",
    '    "workflow/sub-agent-delegation": { "range": "^1.4.0" }',
    "  },",
    '  "varMappings": {',
    '    "TASK_ROOT": "sous-recipes:workflow/task-files/taskRoot",',
    '    "SKILLS_HOME": "sous-recipes:core/sous-skills/skillsRoot"',
    "  }",
    "}",
    "",
  ].join("\n");
}

beforeAll(async () => {
  tmp = makeTmpDir("sous-moved-off-sous-recipes-");
  pantry = path.join(tmp.path, "the-pantry");

  offlineHook = writeFixtureFile(
    path.join(tmp.path, "offline.mjs"),
    ["globalThis.fetch = async (url) => {", "  throw new Error(`offline: this test machine cannot reach ${url}`);", "};", ""].join("\n")
  );

  // the-pantry: each recipe at the patch version after the one sous-recipes last published.
  await buildFixtureRepo(pantry, "the-pantry", [
    {
      namespace: "workflow",
      name: "task-files",
      version: "1.2.1",
      variables: [
        {
          name: "taskRoot",
          type: "string",
          prompt: "Where do task files live?",
          description: "The directory task files are written to.",
          example: ".sous/tasks",
          default: ".sous/tasks",
        },
      ],
      files: { "skills/task-files/SKILL.md": "# Task files\n" },
    },
    {
      namespace: "workflow",
      name: "sub-agent-delegation",
      version: "1.4.3",
      files: { "skills/sub-agent-delegation/SKILL.md": "# Sub-agent delegation\n" },
    },
  ]);

  const index = JSON.parse(fs.readFileSync(path.join(pantry, "sous.index.json"), "utf8")) as {
    recipes: Record<string, { versions: Record<string, { hash: string }> }>;
  };
  for (const [key, recipe] of Object.entries(index.recipes)) {
    pantryHashes[key] = Object.values(recipe.versions)[0]!.hash;
  }
}, CLI_TIMEOUT);

afterAll(() => {
  tmp.cleanup();
});

describe("moving a project off sous-recipes", () => {
  /**
   * The lockfile's pins move to the-pantry at the new versions, with their hashes; the config's
   * exact pin is raised, the matching range is left alone, and the mappings name the new homes.
   * Comments stay. The next build pins core from `sous`.
   *
   * sous migrate
   * sous build
   */
  it(
    "should move the lockfile and the config, and the next build pins core from sous",
    () => {
      const root = project("pinned", pinnedConfig(pantry), oldLockfile());

      const migrated = sous(root, "migrate");
      expect(migrated.status, migrated.output).toBe(0);
      expect(migrated.output).toContain("Moved this project off 'sous-recipes'");

      const lock = readLock(root);
      expect(lock.migratedVersion).toBe(SOUS_VERSION);
      expect(lock.recipes["core/sous-skills"]).toBeUndefined();
      expect(lock.recipes["workflow/task-files"]).toMatchObject({
        repo: "the-pantry",
        version: "1.2.1",
        hash: pantryHashes["workflow/task-files"],
      });
      expect(lock.recipes["workflow/sub-agent-delegation"]).toMatchObject({
        repo: "the-pantry",
        version: "1.4.3",
        hash: pantryHashes["workflow/sub-agent-delegation"],
      });
      // the-pantry holds one version, so a per-holder pin has nothing left to say.
      expect(lock.recipes["workflow/sub-agent-delegation"]!.pins).toBeUndefined();
      expect(lock.repos["sous-recipes"]).toBeUndefined();
      expect(lock.repos["the-pantry"]!.url).toBe(pantry);

      const config = readConfig(root);
      expect(config).toContain('"workflow/task-files": { "range": "1.2.1" }');
      expect(config).toContain('"workflow/sub-agent-delegation": { "range": "^1.4.0" }');
      expect(config).toContain('"TASK_ROOT": "the-pantry:workflow/task-files/taskRoot"');
      expect(config).toContain('"SKILLS_HOME": "sous:core/sous-skills/skillsRoot"');
      expect(config).not.toContain("sous-recipes:");
      for (const comment of [
        "// A project that subscribed to recipes from sous-recipes.",
        "// the-pantry is read from a local copy.",
        "// An exact pin, which the-pantry no longer publishes.",
        "// A range the new version still matches.",
      ]) {
        expect(config).toContain(comment);
      }

      // Running it again finds nothing pending.
      const again = sous(root, "migrate");
      expect(again.status, again.output).toBe(0);
      expect(readConfig(root)).toBe(config);

      const built = sous(root, "build");
      expect(built.status, built.output).toBe(0);

      const after = readLock(root);
      expect(after.recipes["core/sous-skills"]).toMatchObject({ repo: "sous", version: SOUS_VERSION });
      expect(after.repos["sous"]).toEqual({ url: "https://github.com/sous-io/sous", identity: "github.com/sous-io/sous" });
      expect(after.recipes["workflow/task-files"]).toMatchObject({ repo: "the-pantry", version: "1.2.1" });
      expect(after.recipes["workflow/sub-agent-delegation"]).toMatchObject({ repo: "the-pantry", version: "1.4.3" });
      expect(Object.keys(after.repos)).not.toContain("sous-recipes");
      expect(fs.existsSync(path.join(root, ".claude", "skills", "task-files", "SKILL.md"))).toBe(true);
    },
    CLI_TIMEOUT
  );

  /**
   * A project that had switched the official repository off keeps it off: `the-pantry` is
   * switched off beside `sous-recipes`. With no pin to move, nothing is read.
   *
   * repos: { "sous-recipes": { enabled: false } }
   * // -> repos: { "sous-recipes": { enabled: false }, "the-pantry": { enabled: false } }
   */
  it(
    "should switch the-pantry off beside a switched-off sous-recipes",
    () => {
      const root = project(
        "switched-off",
        [
          "{",
          '  "name": "Switched Off Project",',
          '  "repos": {',
          "    // No official recipes here.",
          '    "sous-recipes": { "enabled": false }',
          "  }",
          "}",
          "",
        ].join("\n"),
        { formatVersion: 1, migratedVersion: "1.1.0", repos: {}, recipes: {} }
      );

      const migrated = sous(root, "migrate");
      expect(migrated.status, migrated.output).toBe(0);

      const config = readConfig(root);
      expect(config).toContain('"sous-recipes": { "enabled": false }');
      expect(config).toMatch(/"the-pantry":\s*\{\s*"enabled":\s*false\s*\}/);
      expect(config).toContain("// No official recipes here.");
      expect(readLock(root).migratedVersion).toBe(SOUS_VERSION);

      // The repositories sous builds in are listed; the official one switched off.
      const listed = sous(root, "repo", "list");
      expect(listed.status, listed.output).toBe(0);
      expect(listed.output).toContain("the-pantry");

      // Core still comes from sous, which cannot be switched off.
      const built = sous(root, "build");
      expect(built.status, built.output).toBe(0);
      expect(readLock(root).recipes["core/sous-skills"]).toMatchObject({ repo: "sous", version: SOUS_VERSION });
    },
    CLI_TIMEOUT
  );

  /**
   * Moving the pins needs the-pantry's published data once. When it cannot be read, the
   * migration fails, the command it ran before fails with its message, and nothing changes;
   * under `--skip-failed-migrations` the command runs without it, and the migration stays
   * pending. (A command that reads the pinned recipes' files, such as `sous config get`, fails
   * earlier on an empty store, because the old pins cannot be downloaded offline either.)
   *
   * sous migrate                                  // -> fails: could not read the-pantry
   * sous repo list                                // -> fails the same way
   * sous repo list --skip-failed-migrations       // -> lists the repositories
   */
  it(
    "should fail saying so when the-pantry cannot be read, and run under --skip-failed-migrations",
    () => {
      const missing = path.join(tmp.path, "no-such-pantry");
      const root = project(
        "offline",
        pinnedConfig(missing).replace('"name": "Moved Project"', '"name": "Offline Project"'),
        oldLockfile()
      );
      const lockBefore = fs.readFileSync(path.join(root, ".sous", "sous.lock.json"), "utf8");
      const configBefore = readConfig(root);

      for (const args of [["migrate"], ["repo", "list"]]) {
        const failed = sous(root, ...args);
        expect(failed.status).not.toBe(0);
        expect(failed.output).toContain(
          `Sous could not read the recipe repository 'the-pantry' (${missing}), which replaces 'sous-recipes', and moving this project's pins needs it once.`
        );
        expect(failed.output).toContain("Run 'sous migrate' again once it can be reached.");
      }
      expect(fs.readFileSync(path.join(root, ".sous", "sous.lock.json"), "utf8")).toBe(lockBefore);
      expect(readConfig(root)).toBe(configBefore);

      const skipped = sous(root, "repo", "list", "--skip-failed-migrations");
      expect(skipped.status, skipped.output).toBe(0);
      expect(skipped.stdout).toContain("the-pantry");
      expect(readLock(root).migratedVersion).toBe("1.1.0");
    },
    CLI_TIMEOUT
  );
});
