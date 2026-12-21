/**
 * Recipe versions this Sous cannot use, end to end through the real CLI: choosing a version
 * (`sous subscription add`) leaves out the versions this Sous cannot use and says why; a version
 * the lockfile pins that this Sous cannot use stops `sous build` and `sous update`, which move a
 * pin only up; and a recipe whose `requires.plugins` names a plugin that is not installed stops
 * `sous build` before it writes anything.
 *
 * Every repository is a local fixture read through the `local` provider, and every newer version
 * is published into it by the test itself (a commit, a tag and an index entry), so nothing here
 * touches the network. "A newer Sous" is a range the running version cannot meet (`>=999.0.0`).
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { makeTmpDir, type TmpDir } from "../utils/tmp.js";
import { buildFixtureRepo, gitIn, writeFixtureFile } from "../utils/fixture-repo.js";
import { SOUS_VERSION } from "../utils/package-info.js";
import { hashDirectory } from "@sous-io/sous-plugin-formats";

import { binPath } from "../utils/sous-bin.js";

/** Per-test budget: every one of these boots the real CLI several times. */
const CLI_TIMEOUT = 120_000;

/** A range of Sous the running version never meets. */
const NEWER_SOUS = ">=999.0.0";

/**
 * The one warning `--skip-sous-version-checks` prints, as decision 8 words it, after its prefix
 * (which the terminal reporter styles as `WARNING:`).
 */
const SKIP_SOUS_WARNING =
  "--skip-sous-version-checks is on. Sous is not checking whether this version of Sous meets the project's or its recipes' requirements, which can produce wrong output or damage the project's Sous files.";

/** The one warning `--skip-plugin-checks` prints, as decision 8 words it, after its prefix. */
const SKIP_PLUGIN_WARNING =
  "--skip-plugin-checks is on. Sous is not checking whether the Sous plugins that recipes require are installed, so parts of those recipes may fail or be left out.";

type RunResult = { stdout: string; stderr: string; status: number | null; output: string };

let tmp: TmpDir;
let sousHome: string;
let repo: string;
let projectRoot: string;

/** Strips ANSI color codes and joins wrapped lines, so a message reads as one sentence. */
const plain = (text: string): string => text.replace(/\x1b\[[0-9;]*m/g, "").replace(/\s+/g, " ").trim();

/** Runs `sous <args...>` from the project, with the machine-wide store inside the temp tree. */
function sous(...args: string[]): RunResult {
  const env: NodeJS.ProcessEnv = { ...process.env, SOUS_HOME: sousHome };
  for (const name of ["SOUS_CONFIG", "SOUS_DIR", "SOUS_CONFD", "SOUS_SKIP_SOUS_VERSION_CHECKS", "SOUS_SKIP_PLUGIN_CHECKS"]) {
    delete env[name];
  }
  const result = spawnSync(process.execPath, [binPath, ...args], { cwd: projectRoot, encoding: "utf8", env });
  return { stdout: result.stdout, stderr: result.stderr, status: result.status, output: plain(`${result.stdout}${result.stderr}`) };
}

/** The same, failing the test with everything printed unless it succeeded. */
function sousOk(...args: string[]): RunResult {
  const result = sous(...args);
  expect(result.status, result.output).toBe(0);
  return result;
}

/** The lockfile's text, or `undefined` when there is none. */
function lockText(): string | undefined {
  const file = path.join(projectRoot, ".sous", "sous.lock.json");
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined;
}

/** The version the lockfile pins `tooling/lint` at. */
function pinnedLint(): string | undefined {
  const text = lockText();
  return text === undefined ? undefined : (JSON.parse(text) as { recipes: Record<string, { version: string }> }).recipes["tooling/lint"]?.version;
}

/** The text of the skill tooling/lint compiled into the project. */
function builtSkill(): string {
  return fs.readFileSync(path.join(projectRoot, ".claude", "skills", "lint", "SKILL.md"), "utf8");
}

/** Every file in the project and its modification time, to show a command wrote nothing. */
function projectFiles(): Record<string, number> {
  const files: Record<string, number> = {};
  for (const entry of fs.readdirSync(projectRoot, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const full = path.join(entry.parentPath, entry.name);
      files[path.relative(projectRoot, full)] = fs.statSync(full).mtimeMs;
    }
  }
  return files;
}

/** What one published version of tooling/lint states beyond its version. */
type Release = {
  version: string;
  /** Keys added to (or replacing ones in) the version's manifest. */
  manifest?: Record<string, unknown>;
  /** Keys added to (or replacing ones in) the version's index entry. */
  entry?: Record<string, unknown>;
};

/**
 * Publishes a version of tooling/lint into the fixture repository, the way a release would: the
 * manifest and its skill change, the index gains the version with the folder's real hash, and the
 * commit is tagged.
 */
async function publish(release: Release): Promise<void> {
  const recipeDir = path.join(repo, "recipes", "tooling", "lint");
  const manifestPath = path.join(recipeDir, "sous.recipe.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
  delete manifest["requires"];
  manifest["formatVersion"] = 1;
  Object.assign(manifest, { version: release.version }, release.manifest);
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  writeFixtureFile(path.join(recipeDir, "skills", "lint", "SKILL.md"), `# lint\n\nVersion ${release.version}.\n`);

  const indexPath = path.join(repo, "sous.index.json");
  const index = JSON.parse(fs.readFileSync(indexPath, "utf8")) as { recipes: Record<string, { versions: Record<string, unknown> }> };
  index.recipes["tooling/lint"]!.versions[release.version] = {
    hash: await hashDirectory(recipeDir),
    tag: `tooling/lint@${release.version}`,
    prerelease: false,
    releasedAt: "2026-02-01T00:00:00.000Z",
    ...release.entry,
  };
  fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));

  gitIn(repo, "add", "-A");
  gitIn(repo, "commit", "--quiet", "-m", `Release tooling/lint@${release.version}`);
  gitIn(repo, "tag", `tooling/lint@${release.version}`);
}

/** The manifest and index entry of a version that requires a Sous the running one does not meet. */
const requiresNewerSous = (version: string): Release => ({
  version,
  manifest: { requires: { sous: NEWER_SOUS } },
  entry: { requires: { sous: NEWER_SOUS } },
});

/**
 * Builds a fixture repository publishing tooling/lint 1.3.2 and then `releases`, and a project
 * that trusts it, with the official repository switched off. Trusting the repository reads and
 * caches its index, so a version published later is seen only by a command that reads upstream.
 */
async function setUp(...releases: Release[]): Promise<void> {
  await buildFixtureRepo(repo, "fixtures", [
    { namespace: "tooling", name: "lint", version: "1.3.2", files: { "skills/lint/SKILL.md": "# lint\n\nVersion 1.3.2.\n" } },
  ]);
  for (const release of releases) {
    await publish(release);
  }
  writeFixtureFile(
    path.join(projectRoot, ".sous", "sous.config.js"),
    'export const config = { repos: { "the-pantry": { enabled: false } }, subscriptions: { core: { enabled: false } } };\n'
  );
  sousOk("repo", "add", repo, "--name", "fixtures", "--trust");
}

beforeEach(() => {
  tmp = makeTmpDir("sous-recipe-requirements-");
  sousHome = path.join(tmp.path, "sous-home");
  repo = path.join(tmp.path, "fixtures");
  projectRoot = path.join(tmp.path, "project");
});

afterEach(() => {
  tmp.cleanup();
});

describe("choosing a version this Sous can use", () => {
  /**
   * The newest version requires a newer Sous, so `sous subscription add` takes the newest one
   * this Sous can use and says why, in decision 5's words.
   *
   * 1.3.2, 1.4.0 (requires.sous >=999.0.0); sous subscription add tooling/lint
   * // -> pins 1.3.2, "tooling/lint 1.4.0 requires Sous >=999.0.0; using tooling/lint 1.3.2, instead. ..."
   */
  it(
    "should take the older version when the newest requires a newer Sous",
    async () => {
      await setUp(requiresNewerSous("1.4.0"));

      const result = sousOk("subscription", "add", "tooling/lint", "--yes");

      expect(pinnedLint()).toBe("1.3.2");
      expect(result.output).toContain(
        `tooling/lint 1.4.0 requires Sous ${NEWER_SOUS}; using tooling/lint 1.3.2, instead. Run "sous upgrade" to use tooling/lint 1.4.0.`
      );
      expect(builtSkill()).toContain("Version 1.3.2.");
    },
    CLI_TIMEOUT
  );

  /**
   * The newest version's manifest is in a Recipe Manifest Format newer than this Sous reads.
   *
   * 1.4.0 (manifestFormatVersion 2); sous subscription add tooling/lint
   * // -> pins 1.3.2, "tooling/lint 1.4.0 uses Recipe Manifest Format Version 2. ..."
   */
  it(
    "should take the older version when the newest uses a newer manifest format",
    async () => {
      await setUp({ version: "1.4.0", manifest: { formatVersion: 2 }, entry: { manifestFormatVersion: 2 } });

      const result = sousOk("subscription", "add", "tooling/lint", "--yes");

      expect(pinnedLint()).toBe("1.3.2");
      expect(result.output).toContain(
        `tooling/lint 1.4.0 uses Recipe Manifest Format Version 2. The version of Sous you're running (${SOUS_VERSION}) only supports Recipe Manifest Format up to Version 1. ` +
          `Using tooling/lint 1.3.2, instead; it is the most recent version of that recipe that this Sous can read (Recipe Manifest Format Version 1). ` +
          `Run "sous upgrade" to use tooling/lint 1.4.0.`
      );
    },
    CLI_TIMEOUT
  );

  /**
   * The newest version's index entry cannot be read at all (its hash is a number), so the index
   * leaves it out and the command says so.
   *
   * 1.4.0 (hash: 5); sous subscription add tooling/lint
   * // -> pins 1.3.2, "tooling/lint 1.4.0 is published in a form this version of Sous (...) cannot read; ..."
   */
  it(
    "should take the older version when the newest index entry cannot be read",
    async () => {
      await setUp({ version: "1.4.0", entry: { hash: 5 } });

      const result = sousOk("subscription", "add", "tooling/lint", "--yes");

      expect(pinnedLint()).toBe("1.3.2");
      expect(result.output).toContain(
        `tooling/lint 1.4.0 is published in a form this version of Sous (${SOUS_VERSION}) cannot read; using tooling/lint 1.3.2, instead. Run "sous upgrade" to use tooling/lint 1.4.0.`
      );
    },
    CLI_TIMEOUT
  );

  /**
   * `--skip-sous-version-checks` lets the newest version through, and prints its one warning.
   *
   * sous subscription add tooling/lint --skip-sous-version-checks // -> pins 1.4.0, one warning
   */
  it(
    "should take the newest version with --skip-sous-version-checks and warn once",
    async () => {
      await setUp(requiresNewerSous("1.4.0"));

      const result = sousOk("subscription", "add", "tooling/lint", "--yes", "--skip-sous-version-checks");

      expect(pinnedLint()).toBe("1.4.0");
      expect(result.output.split(SKIP_SOUS_WARNING).length - 1, result.output).toBe(1);
      expect(result.output).not.toContain("using tooling/lint 1.3.2");
      expect(builtSkill()).toContain("Version 1.4.0.");
    },
    CLI_TIMEOUT
  );
});

describe("a pinned version this Sous cannot use", () => {
  /** The message decision 6 words, for tooling/lint pinned at 1.4.0, which requires a newer Sous. */
  function pinnedMessage(blocked: string): string {
    return plain(
      [
        `tooling/lint is pinned at 1.4.0 for this project, via the project lockfile. That recipe requires Sous ${NEWER_SOUS}; your current version of Sous (${SOUS_VERSION}) does not meet the requirement.`,
        `Before Sous can ${blocked}, you must do one of the following:`,
        "",
        `  1. Update Sous to ${NEWER_SOUS} using the \`sous upgrade\` command (recommended)`,
        "  2. Disable Sous version dependency checks by adding `--skip-sous-version-checks`",
        "  3. Remove the recipe from the project or via an override config.",
      ].join("\n")
    );
  }

  /**
   * Pins tooling/lint at 1.4.0, which requires a newer Sous, the way a user gets there: the
   * subscription is added past the check, so the next plain command meets the pin.
   */
  async function pinUnusable(): Promise<void> {
    await setUp(requiresNewerSous("1.4.0"));
    sousOk("subscription", "add", "tooling/lint", "--yes", "--skip-sous-version-checks");
    expect(pinnedLint()).toBe("1.4.0");
  }

  /**
   * `sous build` stops with the pinned message and its three choices, and writes nothing.
   *
   * lockfile pins 1.4.0 (requires.sous >=999.0.0); sous build
   * // -> "tooling/lint is pinned at 1.4.0 for this project, via the project lockfile. ...", nothing written
   */
  it(
    "should stop sous build and write nothing",
    async () => {
      await pinUnusable();
      const before = projectFiles();

      const result = sous("build");

      expect(result.status).not.toBe(0);
      expect(result.output).toContain(`Error: ${pinnedMessage("build configs for this project")}`);
      expect(projectFiles()).toEqual(before);
    },
    CLI_TIMEOUT
  );

  /**
   * `sous update` with a newer usable version published moves the pin up to it.
   *
   * pinned 1.4.0 (unusable), 1.4.1 published (usable); sous update --yes // -> pins 1.4.1
   */
  it(
    "should move the pin up to a newer usable version on sous update",
    async () => {
      await pinUnusable();
      await publish({ version: "1.4.1" });

      sousOk("update", "--yes");

      expect(pinnedLint()).toBe("1.4.1");
      expect(builtSkill()).toContain("Version 1.4.1.");
    },
    CLI_TIMEOUT
  );

  /**
   * `sous update` with nothing newer that this Sous can use stops, leaves the lockfile as it was,
   * and never moves the pin down to 1.3.2.
   *
   * pinned 1.4.0 (unusable), nothing newer; sous update --yes // -> stops, lockfile unchanged
   */
  it(
    "should stop sous update when nothing newer is usable, never moving the pin down",
    async () => {
      await pinUnusable();
      const lock = lockText();

      const result = sous("update", "--yes");

      expect(result.status).not.toBe(0);
      expect(result.output).toContain(`Error: ${pinnedMessage("update this project")}`);
      expect(lockText()).toBe(lock);
      expect(pinnedLint()).toBe("1.4.0");
    },
    CLI_TIMEOUT
  );

  /**
   * `sous build --update` moves the pin up to the newer usable version, then builds the project
   * with that version's files.
   *
   * pinned 1.4.0 (unusable), 1.4.1 published; sous build --update --yes
   * // -> pins 1.4.1, .claude/skills/lint/SKILL.md says "Version 1.4.1."
   */
  it(
    "should move the pin up and build with sous build --update",
    async () => {
      await pinUnusable();
      await publish({ version: "1.4.1" });

      sousOk("build", "--update", "--yes");

      expect(pinnedLint()).toBe("1.4.1");
      expect(builtSkill()).toContain("Version 1.4.1.");
    },
    CLI_TIMEOUT
  );

  /**
   * `sous subscription remove` still works while the pin stops every build, so the user can take
   * the third choice.
   *
   * pinned 1.4.0 (unusable); sous subscription remove tooling/lint // -> exit 0, the pin is gone
   */
  it(
    "should still remove the subscription",
    async () => {
      await pinUnusable();

      sousOk("subscription", "remove", "tooling/lint");

      expect(pinnedLint()).toBeUndefined();
      expect(fs.existsSync(path.join(projectRoot, ".claude", "skills", "lint", "SKILL.md"))).toBe(false);
    },
    CLI_TIMEOUT
  );
});

describe("a recipe that requires a plugin that is not installed", () => {
  /** The plugin tooling/lint 1.4.0 requires; nothing installs it. */
  const PLUGIN = "@acme/sous-plugin-lint";

  /**
   * Pins tooling/lint at 1.4.0, whose manifest requires a plugin nothing installs; the
   * subscription is added past the check, so the next plain build meets the requirement.
   */
  async function pinRequiringPlugin(): Promise<void> {
    const requires = { plugins: { [PLUGIN]: "^2.0.0" } };
    await setUp({ version: "1.4.0", manifest: { requires }, entry: { requires } });
    sousOk("subscription", "add", "tooling/lint", "--yes", "--skip-plugin-checks");
    expect(pinnedLint()).toBe("1.4.0");
  }

  /**
   * `sous build` stops with the plugin message and its choices, before it writes anything.
   *
   * tooling/lint 1.4.0 requires @acme/sous-plugin-lint ^2.0.0; sous build
   * // -> "tooling/lint 1.4.0 requires the Sous plugin @acme/sous-plugin-lint ^2.0.0, which is not installed in this project. ..."
   */
  it(
    "should stop sous build before writing anything",
    async () => {
      await pinRequiringPlugin();
      fs.rmSync(path.join(projectRoot, ".claude"), { recursive: true, force: true });
      const before = projectFiles();

      const result = sous("build");

      expect(result.status).not.toBe(0);
      expect(result.output).toContain(
        "Error: " +
          plain(
            [
              `tooling/lint 1.4.0 requires the Sous plugin ${PLUGIN} ^2.0.0, which is not installed in this project.`,
              "Before Sous can build configs for this project, you must do one of the following:",
              "",
              `  1. Install it with \`sous plugin install ${PLUGIN}@^2.0.0\` (recommended)`,
              "  2. Disable plugin requirement checks by adding `--skip-plugin-checks`",
              "  3. Remove the recipe from the project or via an override config.",
            ].join("\n")
          )
      );
      expect(projectFiles()).toEqual(before);
    },
    CLI_TIMEOUT
  );

  /**
   * `--skip-plugin-checks` lets the build run, with its one warning.
   *
   * sous build --skip-plugin-checks // -> exit 0, the skill is built, one warning
   */
  it(
    "should build with --skip-plugin-checks and warn once",
    async () => {
      await pinRequiringPlugin();
      fs.rmSync(path.join(projectRoot, ".claude"), { recursive: true, force: true });

      const result = sousOk("build", "--skip-plugin-checks");

      expect(result.output.split(SKIP_PLUGIN_WARNING).length - 1, result.output).toBe(1);
      expect(builtSkill()).toContain("Version 1.4.0.");
    },
    CLI_TIMEOUT
  );
});
