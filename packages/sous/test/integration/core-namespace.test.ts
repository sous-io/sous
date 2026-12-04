/**
 * The core namespace, end to end, with no network at all.
 *
 * This is the promise Phase 7 makes: install sous, run `sous build` in a project
 * that has never used a repository, on a machine that cannot reach GitHub, and
 * the skills that teach an agent about sous are compiled into `.claude/skills`
 * anyway. Nothing is typed, nothing is asked, and the lockfile records exactly
 * what was used.
 *
 * The child process is made genuinely offline three ways, so a passing run here
 * can never be a run that quietly reached the network:
 *
 *   - `fetch` is replaced, before any sous code loads, with one that throws.
 *     That is the call the GitHub provider makes to read a repository's index.
 *   - `GIT_ALLOW_PROTOCOL` is narrowed to `file`, so any `git clone` over HTTPS
 *     is refused by git itself.
 *   - `GITHUB_TOKEN` is set to a dummy value, so sous never shells out to `gh`
 *     looking for a real one.
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeTmpDir, type TmpDir } from "../utils/tmp.js";
import { SOUS_VERSION } from "../utils/package-info.js";
import {
  readManagedLayer,
  SUBSCRIPTIONS_LAYER_FILENAME,
} from "../utils/managed-layer.js";

import { binPath } from "../utils/sous-bin.js";

/** Per-test budget: each one boots the real CLI. */
const CLI_TIMEOUT = 90_000;

type RunResult = { stdout: string; stderr: string; status: number | null };

let tmp: TmpDir;
let projectRoot: string;
let sousDir: string;
let sousHome: string;
let offlineHook: string;

/** Writes a file, creating its parent directories. Returns the full path. */
function write(filePath: string, contents: string): string {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, contents, "utf8");
  return filePath;
}

/** Where the cached index for the sous repository, which publishes core, lives in the test's store. */
function cachedIndexPath(): string {
  return path.join(sousHome, "cache", "_indexes", "github.com", "sous-io", "sous.json");
}

/**
 * Runs `sous <args...>` through the real published bin, from `cwd`, on a machine
 * that has no network.
 */
function sousOffline(cwd: string, ...args: string[]): RunResult {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SOUS_HOME: sousHome,
    GITHUB_TOKEN: "offline-test-token",
    GIT_ALLOW_PROTOCOL: "file",
    NODE_OPTIONS: `--import=${pathToFileURL(offlineHook).href}`,
  };
  delete env.SOUS_CONFIG;
  delete env.SOUS_DIR;
  delete env.SOUS_CONFD;

  const result = spawnSync(process.execPath, [binPath, ...args], {
    cwd,
    encoding: "utf8",
    env,
  });
  return { stdout: result.stdout, stderr: result.stderr, status: result.status };
}

beforeAll(() => {
  tmp = makeTmpDir("sous-core-namespace-");
  projectRoot = path.join(tmp.path, "project");
  sousDir = path.join(projectRoot, ".sous");
  sousHome = path.join(tmp.path, "sous-home");

  // Installed before anything else loads, so the very first thing sous could
  // have fetched is already impossible.
  offlineHook = write(
    path.join(tmp.path, "offline.mjs"),
    [
      "globalThis.fetch = async (url) => {",
      "  throw new Error(`offline: this test machine cannot reach ${url}`);",
      "};",
      "",
    ].join("\n")
  );

  // A project that says nothing whatsoever about repositories: no `repos`, no
  // `subscriptions`, no `recipes`. Everything that follows comes from the
  // defaults sous provides.
  write(
    path.join(sousDir, "sous.config.json"),
    `${JSON.stringify({ name: "A Brand New Project" }, null, 2)}\n`
  );
}, CLI_TIMEOUT);

afterAll(() => {
  tmp.cleanup();
});

describe("the core namespace with no network", () => {
  /**
   * The whole promise in one command.
   *
   * sous build
   */
  it(
    "should build a brand new project offline",
    () => {
      const result = sousOffline(projectRoot, "build");

      expect(result.status).toBe(0);

      // Sous tried to reach the repository, could not, and said so before
      // carrying on with what it already had. That is the same last-good
      // behavior every repository gets, and it is what proves the network really
      // was unreachable rather than quietly succeeding.
      expect(result.stdout + result.stderr).toContain(
        "could not check the repository 'sous'"
      );
    },
    CLI_TIMEOUT
  );

  /**
   * The packaged recipe was copied into the machine-wide store, at the version
   * of the sous package that shipped it.
   */
  it(
    "should seed the store from the package",
    () => {
      // The store is machine-wide, so it files an entry under the repository's
      // canonical identity rather than under any one project's short name.
      const entry = path.join(
        sousHome,
        "cache",
        "github.com",
        "sous-io",
        "sous",
        "core",
        "sous-skills",
        SOUS_VERSION
      );

      expect(fs.existsSync(path.join(entry, "sous.recipe.yaml"))).toBe(true);
      expect(fs.existsSync(path.join(entry, ".sous.entry.json"))).toBe(true);
    },
    CLI_TIMEOUT
  );

  /**
   * The store root and the user-level sous directory around it explain
   * themselves: each carries a README, plus a CLAUDE.md pointing at it. (The
   * pointer files come from the harnesses now, and only Claude Code adds one.)
   */
  it(
    "should explain the directories it created under the user-level sous directory",
    () => {
      for (const directory of [sousHome, path.join(sousHome, "cache")]) {
        for (const name of ["README.md", "CLAUDE.md"]) {
          expect(fs.existsSync(path.join(directory, name))).toBe(true);
        }
        expect(fs.readFileSync(path.join(directory, "CLAUDE.md"), "utf8")).toBe(
          "Read `./README.md` for information about this directory.\n"
        );
      }

      expect(fs.readFileSync(path.join(sousHome, "README.md"), "utf8")).toContain(
        "user-level sous directory"
      );
      expect(
        fs.readFileSync(path.join(sousHome, "cache", "README.md"), "utf8")
      ).toContain("The store is disposable.");
    },
    CLI_TIMEOUT
  );

  /**
   * The stand-in index is what let the resolver see the seeded recipe. It says
   * in the file itself that sous wrote it.
   */
  it(
    "should write a stand-in index for the sous repository",
    () => {
      const index = JSON.parse(fs.readFileSync(cachedIndexPath(), "utf8")) as { $comment?: string; recipes: Record<string, { versions: Record<string, unknown> }> };

      expect(index.$comment).toContain("inside the installed package");
      expect(Object.keys(index.recipes)).toEqual(["core/sous-skills"]);
      expect(Object.keys(index.recipes["core/sous-skills"]!.versions)).toEqual([
        SOUS_VERSION,
      ]);
    },
    CLI_TIMEOUT
  );

  /**
   * The lockfile is the point: it records what was used, so a colleague on a
   * different machine gets exactly the same thing.
   */
  it(
    "should write a lockfile pinning the core recipe",
    () => {
      const lock = JSON.parse(
        fs.readFileSync(path.join(sousDir, "sous.lock.json"), "utf8")
      ) as {
        repos: Record<string, { url: string; identity?: string }>;
        recipes: Record<
          string,
          { repo: string; version: string; kind: string; requestedBy: string[] }
        >;
      };

      expect(Object.keys(lock.recipes)).toEqual(["core/sous-skills"]);

      const locked = lock.recipes["core/sous-skills"]!;
      expect(locked.repo).toBe("sous");
      expect(locked.version).toBe(SOUS_VERSION);
      expect(locked.kind).toBe("subscribes");
      expect(locked.requestedBy).toEqual(["project"]);

      expect(lock.repos["sous"]!.url).toBe("https://github.com/sous-io/sous");
      expect(lock.repos["sous"]!.identity).toBe("github.com/sous-io/sous");
      expect(Object.keys(lock.repos)).toEqual(["sous"]);
    },
    CLI_TIMEOUT
  );

  /**
   * The two repositories sous builds in are listed: `sous`, which publishes
   * core, and `the-pantry`, the official recipe repository. The retired
   * `sous-recipes` is not among them.
   *
   * sous repo list
   */
  it(
    "should list the sous repository and the-pantry, and not sous-recipes",
    () => {
      const result = sousOffline(projectRoot, "repo", "list");

      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(result.stdout).toMatch(/\bsous\b/);
      expect(result.stdout).toContain("github.com/sous-io/sous");
      expect(result.stdout).toContain("the-pantry");
      expect(result.stdout).not.toContain("sous-recipes");
    },
    CLI_TIMEOUT
  );

  /**
   * And the skills actually land where an agent looks for them, rendered from
   * their `.tpl.` sources through the ordinary compiler.
   */
  it(
    "should compile the core skills into .claude/skills",
    () => {
      const skills = path.join(projectRoot, ".claude", "skills");

      for (const name of [
        "about-sous",
        "about-sous-configuration",
        "about-agent-skills",
        "about-liquid-templates",
        "about-sous-repos",
        "about-sous-recipes",
        "create-skill",
      ]) {
        expect(fs.existsSync(path.join(skills, name, "SKILL.md"))).toBe(true);
      }

      // The `.tpl.` suffix is stripped on the way out, and nothing unrendered
      // is left behind.
      expect(fs.existsSync(path.join(skills, "about-sous", "SKILL.tpl.md"))).toBe(false);
      expect(fs.readFileSync(path.join(skills, "about-sous", "SKILL.md"), "utf8")).toContain(
        "sous",
      );
    },
    CLI_TIMEOUT
  );

  /**
   * A second build decides nothing again: the lockfile is already right, the
   * store already holds the entry, and nothing is refetched or rewritten.
   */
  it(
    "should be quiet and unchanged on a second build",
    () => {
      const before = fs.readFileSync(path.join(sousDir, "sous.lock.json"), "utf8");

      const result = sousOffline(projectRoot, "build");

      expect(result.status).toBe(0);
      expect(result.stdout).not.toContain("Locking subscribed recipes");
      expect(fs.readFileSync(path.join(sousDir, "sous.lock.json"), "utf8")).toBe(before);
    },
    CLI_TIMEOUT
  );

  /**
   * The sous repository cannot be switched off: it is where core comes from,
   * and the one way to drop core is its subscription. A config that switches
   * the repository off is invalid, and the message names the setting to use
   * instead.
   *
   * repos: { sous: { enabled: false } }
   * // -> invalid config, saying to write { "subscriptions": { "core": { "enabled": false } } }
   */
  it(
    "should refuse a config that switches the sous repository off",
    () => {
      const optedOut = path.join(tmp.path, "sous-switched-off");
      write(
        path.join(optedOut, ".sous", "sous.config.json"),
        `${JSON.stringify(
          {
            name: "A Project That Switched The Sous Repository Off",
            repos: { sous: { enabled: false } },
          },
          null,
          2
        )}\n`
      );

      for (const args of [["build"], ["config", "get", "name"]]) {
        const result = sousOffline(optedOut, ...args);
        const text = (result.stdout + result.stderr).replace(/\s+/g, " ");

        expect(result.status, text).not.toBe(0);
        expect(text).toContain("repos.sous.enabled");
        expect(text).toContain("cannot be switched off");
        expect(text).toContain('{ "subscriptions": { "core": { "enabled": false } } }');
      }

      expect(fs.existsSync(path.join(optedOut, ".sous", "sous.lock.json"))).toBe(false);
      expect(fs.existsSync(path.join(optedOut, ".claude", "skills"))).toBe(false);
    },
    CLI_TIMEOUT
  );

  /**
   * Opting out of the core subscription is the one way to drop core. The
   * built-in repositories stay in place: `sous`, which cannot be switched
   * off, and the-pantry, the official recipe repository, which a project can
   * still subscribe from.
   *
   * subscriptions: { core: { enabled: false } }
   */
  it(
    "should honour opting out of the core subscription alone",
    () => {
      const noCore = path.join(tmp.path, "no-core");
      write(
        path.join(noCore, ".sous", "sous.config.json"),
        `${JSON.stringify(
          {
            name: "A Project With No Core",
            subscriptions: { core: { enabled: false } },
          },
          null,
          2
        )}\n`
      );

      const result = sousOffline(noCore, "build");

      expect(result.status).toBe(0);
      expect(fs.existsSync(path.join(noCore, ".sous", "sous.lock.json"))).toBe(false);
      expect(fs.existsSync(path.join(noCore, ".claude", "skills"))).toBe(false);

      // The repository itself is untouched, so anything else it publishes can
      // still be subscribed to.
      const listed = sousOffline(noCore, "repo", "list");
      expect(listed.status).toBe(0);
      expect(listed.stdout).toContain("the-pantry");
      expect(listed.stdout).toContain("built in");
    },
    CLI_TIMEOUT
  );

  /**
   * The listing reports the built-in subscription as a subscription like any
   * other: the range sous pinned it to, the version the lockfile holds, and the
   * fact that sous provided it rather than a person.
   *
   * sous subscription list
   */
  it(
    "should list the built-in core subscription",
    () => {
      const result = sousOffline(projectRoot, "subscription", "list");

      expect(result.status).toBe(0);
      expect(result.stdout).toContain("core");
      expect(result.stdout).toContain(SOUS_VERSION);
      expect(result.stdout).toContain(`core/sous-skills ${SOUS_VERSION}`);
      expect(result.stdout).toContain("built in");
    },
    CLI_TIMEOUT
  );

  /** The plural spelling of the topic reaches the same command. */
  it(
    "should accept the plural spelling of the subscription topic",
    () => {
      const result = sousOffline(projectRoot, "subscriptions", "list");

      expect(result.status).toBe(0);
      expect(result.stdout).toContain("core");
    },
    CLI_TIMEOUT
  );

  /**
   * Removing a subscription sous provides itself cannot delete an entry, because
   * there is no entry to delete: the default comes back on the next run. So it
   * records the opt-out instead, in the same managed layer a hand-written one
   * would go in, and the repository stays trusted.
   *
   * sous subscription remove core
   * sous subscription add core
   */
  it(
    "should record an opt-out when the built-in core subscription is removed",
    () => {
      const dropped = path.join(tmp.path, "dropped-core");
      write(
        path.join(dropped, ".sous", "sous.config.json"),
        `${JSON.stringify({ name: "A Project That Drops Core" }, null, 2)}\n`
      );

      // A first build locks core, so there is something real to remove.
      expect(sousOffline(dropped, "build").status).toBe(0);

      const removed = sousOffline(dropped, "subscription", "remove", "core");
      expect(removed.status).toBe(0);
      expect(removed.stdout).toContain("enabled: false");

      // The layer sous writes is `.jsonc`, and it is read back the same way sous
      // reads it, so the test never needs to know which name it is under.
      const droppedSousDir = path.join(dropped, ".sous");
      const readSubscriptions = (): Record<string, { enabled?: boolean }> => {
        const layer = readManagedLayer(droppedSousDir, SUBSCRIPTIONS_LAYER_FILENAME) as {
          subscriptions?: Record<string, { enabled?: boolean }>;
        };
        return layer.subscriptions ?? {};
      };

      expect(readSubscriptions()["core"]).toEqual({ enabled: false });

      // Switched off, like any switched-off subscription, core keeps its pin
      // (#204 bug 26), and a build leaves it out.
      const lock = JSON.parse(
        fs.readFileSync(path.join(dropped, ".sous", "sous.lock.json"), "utf8")
      ) as { recipes: Record<string, unknown> };
      expect(Object.keys(lock.recipes)).toEqual(["core/sous-skills"]);

      expect(sousOffline(dropped, "build").status).toBe(0);
      expect(
        fs.existsSync(path.join(dropped, ".claude", "skills", "about-sous", "SKILL.md"))
      ).toBe(false);

      // The repository sous provides is untouched by any of that.
      const repos = sousOffline(dropped, "repo", "list");
      expect(repos.status).toBe(0);
      expect(repos.stdout).toContain("the-pantry");
      expect(repos.stdout).not.toContain("sous-recipes");
      expect(repos.stdout).toContain("built in");

      // The listing reports the opt-out rather than hiding it.
      const listed = sousOffline(dropped, "subscription", "list");
      expect(listed.status).toBe(0);
      expect(listed.stdout).toMatch(/core\b[\s\S]*\bno\b/);

      // Adding it back clears the override, and the skills come back. This run
      // has no terminal to be asked on, so both questions subscribing asks are
      // answered ahead of time: the answer to the one variable core publishes is
      // put where sous looks for it, and '--yes' accepts the subscribe plan.
      write(
        path.join(dropped, ".sous", ".env"),
        "SOUS_VAR_SKILLS_ROOT=prompts/skills\n"
      );

      const addedBack = sousOffline(dropped, "subscription", "add", "core", "--yes");
      expect(addedBack.status).toBe(0);
      // The opt-out is cleared, not replaced with an entry of the user's (#204 bug 26).
      expect(readSubscriptions()["core"]).toBeUndefined();

      expect(sousOffline(dropped, "build").status).toBe(0);
      expect(
        fs.existsSync(path.join(dropped, ".claude", "skills", "about-sous", "SKILL.md"))
      ).toBe(true);
    },
    CLI_TIMEOUT
  );

  /**
   * The upgrade case, which is the one that bites on a real machine.
   *
   * A machine that has used sous for a while has fetched the official
   * repository's real index, and that index publishes only the core versions the
   * release pipeline has cut so far. Upgrade sous and the version the built-in
   * subscription asks for is, for a while, not among them. Sous keeps the real
   * index (it is the truth about that repository) and folds the packaged version
   * into the copy it resolves against, so core still builds, still locks, and
   * still lands in .claude/skills.
   */
  it(
    "should build against a real cached index that has never published this version",
    () => {
      const upgraded = path.join(tmp.path, "upgraded-sous");
      write(
        path.join(upgraded, ".sous", "sous.config.json"),
        `${JSON.stringify({ name: "A Project On A Well Used Machine" }, null, 2)}\n`
      );

      // What a real fetch would have left behind: an index with no note saying
      // sous wrote it, publishing core at an older version only, and a sidecar
      // saying it was fetched just now so nothing is due for a refetch.
      const oldVersion = "0.0.1";
      const published = {
        formatVersion: 1,
        name: "sous",
        generatedAt: "2026-01-01T00:00:00.000Z",
        generator: oldVersion,
        namespaces: { core: { description: "The skills that teach an agent about sous." } },
        recipes: {
          "core/sous-skills": {
            path: ".sous/recipes/core/sous-skills",
            description: "What the repository published.",
            versions: {
              [oldVersion]: {
                hash: `sha256-${"a".repeat(64)}`,
                tag: `core/sous-skills@${oldVersion}`,
                prerelease: false,
              },
            },
          },
        },
      };
      write(cachedIndexPath(), `${JSON.stringify(published, null, 2)}\n`);
      write(
        `${cachedIndexPath().slice(0, -".json".length)}.meta.json`,
        `${JSON.stringify({ fetchedAt: new Date().toISOString() }, null, 2)}\n`
      );

      const result = sousOffline(upgraded, "build");
      expect(result.status).toBe(0);

      // Core resolved, at the version this installation of sous ships.
      const lock = JSON.parse(
        fs.readFileSync(path.join(upgraded, ".sous", "sous.lock.json"), "utf8")
      ) as { recipes: Record<string, { version: string; hash: string }> };
      expect(Object.keys(lock.recipes)).toEqual(["core/sous-skills"]);
      expect(lock.recipes["core/sous-skills"]!.version).toBe(SOUS_VERSION);

      // And it pinned the hash of the entry the seed put in the store, which is
      // what makes the pin restorable on any other machine.
      const marker = JSON.parse(
        fs.readFileSync(
          path.join(
            sousHome,
            "cache",
            "github.com",
            "sous-io",
            "sous",
            "core",
            "sous-skills",
            SOUS_VERSION,
            ".sous.entry.json"
          ),
          "utf8"
        )
      ) as { hash: string };
      expect(lock.recipes["core/sous-skills"]!.hash).toBe(marker.hash);

      // The skills landed.
      expect(
        fs.existsSync(path.join(upgraded, ".claude", "skills", "about-sous", "SKILL.md"))
      ).toBe(true);

      // The cached index is still exactly what the repository served. Sous adds
      // what it knows in memory and never writes it down, so the next real fetch
      // is compared against the truth rather than against something sous made up.
      const stillCached = JSON.parse(fs.readFileSync(cachedIndexPath(), "utf8")) as {
        $comment?: string;
        recipes: Record<string, { versions: Record<string, unknown> }>;
      };
      expect(stillCached.$comment).toBeUndefined();
      expect(Object.keys(stillCached.recipes["core/sous-skills"]!.versions)).toEqual([
        oldVersion,
      ]);
    },
    CLI_TIMEOUT
  );

  /**
   * The same gap, for the commands that never seed. On a machine whose cached
   * index is real and does not publish this version, and which has never run a
   * build on this version, `lock rebuild` still resolves the packaged core
   * version, and the browsing commands still list it.
   *
   * sous lock rebuild
   * // -> pins core/sous-skills at the running version
   * sous recipe show core/sous-skills
   * // -> lists the running version
   */
  it(
    "should resolve and list the packaged core version in commands that never seed",
    () => {
      const sharedHome = sousHome;
      sousHome = path.join(tmp.path, "never-seeded-home");
      try {
        const project = path.join(tmp.path, "never-seeded-project");
        write(
          path.join(project, ".sous", "sous.config.json"),
          `${JSON.stringify({ name: "A Project That Never Built" }, null, 2)}\n`
        );

        const oldVersion = "0.0.1";
        const published = {
          formatVersion: 1,
          name: "sous",
          generatedAt: "2026-01-01T00:00:00.000Z",
          generator: oldVersion,
          namespaces: { core: { description: "The skills that teach an agent about sous." } },
          recipes: {
            "core/sous-skills": {
              path: ".sous/recipes/core/sous-skills",
              versions: {
                [oldVersion]: {
                  hash: `sha256-${"a".repeat(64)}`,
                  tag: `core/sous-skills@${oldVersion}`,
                  prerelease: false,
                },
              },
            },
          },
        };
        write(cachedIndexPath(), `${JSON.stringify(published, null, 2)}\n`);
        write(
          `${cachedIndexPath().slice(0, -".json".length)}.meta.json`,
          `${JSON.stringify({ fetchedAt: new Date().toISOString() }, null, 2)}\n`
        );

        const rebuilt = sousOffline(project, "lock", "rebuild");
        expect(rebuilt.status, rebuilt.stdout + rebuilt.stderr).toBe(0);
        const lock = JSON.parse(
          fs.readFileSync(path.join(project, ".sous", "sous.lock.json"), "utf8")
        ) as { recipes: Record<string, { version: string }> };
        expect(lock.recipes["core/sous-skills"]!.version).toBe(SOUS_VERSION);

        const shown = sousOffline(project, "recipe", "show", "core/sous-skills");
        expect(shown.status, shown.stdout + shown.stderr).toBe(0);
        expect(shown.stdout).toContain(SOUS_VERSION);

        const listed = sousOffline(project, "namespace", "show", "core");
        expect(listed.status, listed.stdout + listed.stderr).toBe(0);
        expect(listed.stdout).toContain(SOUS_VERSION);

        // Reading upstream goes through the same cache and its overlay; offline,
        // the cached copy answers for it, and still carries the packaged version.
        const latest = sousOffline(project, "recipe", "show", "core/sous-skills", "--latest");
        expect(latest.status, latest.stdout + latest.stderr).toBe(0);
        expect(latest.stdout).toContain(SOUS_VERSION);
      } finally {
        sousHome = sharedHome;
      }
    },
    CLI_TIMEOUT
  );
});
