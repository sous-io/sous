import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { parse as parseJsonc } from "jsonc-parser";
import { makeTmpDir, type TmpDir } from "../utils/tmp.js";
import { buildFixtureRepo } from "../utils/fixture-repo.js";
import { runInProcess } from "../utils/in-process.js";

import { binPath } from "../utils/sous-bin.js";

/** Per-test budget: every one of these boots the real CLI several times. */
const CLI_TIMEOUT = 90_000;

type RunResult = { stdout: string; stderr: string; status: number | null };

let tmp: TmpDir;
/** The project the commands run in. */
let projectRoot: string;
let sousDir: string;
/** The user-level sous directory, which holds the store. */
let sousHome: string;
let storeRoot: string;
/** The two local fixture repositories. */
let mainRepo: string;
let extrasRepo: string;

/**
 * Runs `sous <args...>` through the real published bin, from `cwd`, with the
 * store pointed at this test's temporary directory. The `SOUS_*` project
 * variables are stripped so the child discovers its config by walking up from
 * `cwd`, and nothing this test does can reach the developer's own store.
 */
function sous(cwd: string, ...args: string[]): RunResult {
  const env: NodeJS.ProcessEnv = { ...process.env, SOUS_HOME: sousHome };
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

/**
 * Runs `sous <args...>` exactly as `sous` does, with extra environment
 * variables layered on top. Used for the cases that are about the environment
 * itself, such as `CI`.
 */
function sousWithEnv(
  cwd: string,
  extra: NodeJS.ProcessEnv,
  ...args: string[]
): RunResult {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra, SOUS_HOME: sousHome };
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

/** Writes a file, creating its parent directories. Returns the full path. */
function write(filePath: string, contents: string): string {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, contents, "utf8");
  return filePath;
}

/** Reads a JSON file that the CLI wrote. */
function readJson(filePath: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
}

/**
 * Reads one of the managed `conf.d/` layers, which are JSON with comments.
 */
function readJsonc(filePath: string): Record<string, unknown> {
  return parseJsonc(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
}

/**
 * The path segments of the canonical identity the `local` provider gives a
 * repository on this machine. The store and the index cache are machine-wide,
 * so they file everything under this rather than under a project's short name.
 * A Windows drive (`C:`) becomes a plain `c` segment, since a `:` cannot appear
 * in a directory name there.
 */
function identitySegments(repoPath: string): string[] {
  return [
    "localhost",
    ...repoPath
      .split(path.sep)
      .filter((segment) => segment.length > 0)
      .map((segment) => segment.toLowerCase().replace(/^([a-z]):$/, "$1")),
  ];
}

/** The store directory holding one recipe version of a fixture repository. */
function storeEntryDir(repoPath: string, key: string, version: string): string {
  return path.join(storeRoot, ...identitySegments(repoPath), ...key.split("/"), version);
}

/** The store directory holding everything fetched from a fixture repository. */
function storeRepoDir(repoPath: string): string {
  return path.join(storeRoot, ...identitySegments(repoPath));
}

/** Where the index cache keeps a fixture repository's index. */
function cachedIndexPath(repoPath: string): string {
  const segments = identitySegments(repoPath);
  const last = segments.pop()!;
  return path.join(storeRoot, "_indexes", ...segments, `${last}.json`);
}


/**
 * Drives the whole consumer surface end to end through the real CLI: adding a
 * local repository, subscribing to a recipe, compiling what it contributes,
 * addressing it from a project template, listing its variables, unsubscribing,
 * restoring a fresh clone and collecting the store.
 *
 * Everything runs against local fixture repositories read through the `local`
 * provider, so no test here touches the network.
 */
describe("the repositories consumer surface", () => {
  beforeAll(async () => {
    tmp = makeTmpDir("sous-repositories-");
    sousHome = path.join(tmp.path, "sous-home");
    storeRoot = path.join(sousHome, "cache");
    projectRoot = path.join(tmp.path, "project");
    sousDir = path.join(projectRoot, ".sous");
    mainRepo = path.join(tmp.path, "fixtures");
    extrasRepo = path.join(tmp.path, "extras");

    await buildFixtureRepo(mainRepo, "fixtures", [
      {
        namespace: "workflow",
        name: "task-files",
        version: "1.0.0",
        description: "Keeps one task file per branch",
        files: {
          "skills/task-files/SKILL.md": "# Task files\n\nA skill from the fixture repo.\n",
          "partials/shared.md": "A shared partial from the fixture repo.\n",
        },
        variables: [
          {
            name: "apiUrl",
            type: "url",
            prompt: "Where does the API live?",
            description: "The service every request this recipe generates is sent to.",
            example: "https://api.example.com",
            required: true,
          },
          {
            name: "taskFileRoot",
            type: "path",
            prompt: "Where do task files live?",
            description: "The directory holding one task file per git branch.",
            example: ".sous/tasks",
            required: false,
          },
        ],
      },
      // A dependency on a recipe in this same repository, written as a bare
      // sibling ref, which is how almost every dependency is written.
      {
        namespace: "support",
        name: "partials",
        version: "1.0.0",
        description: "Partials other recipes build on",
        files: { "partials/extra.md": "An extra partial.\n" },
      },
      {
        namespace: "workflow",
        name: "needs-partials",
        version: "1.0.0",
        description: "Depends on a sibling recipe in this same repository",
        depends: ["support/partials"],
        files: { "skills/needs-partials/SKILL.md": "# Needs partials\n" },
      },
      // A dependency on a recipe in ANOTHER repository, named by its location.
      // Nothing has added that repository, so installing this one stops at the
      // trust question.
      {
        namespace: "workflow",
        name: "needs-vendor",
        version: "1.0.0",
        description: "Depends on a recipe in a repository nothing has added",
        depends: ["github://sous-io/vendor-recipes/tooling/formatter"],
        files: { "skills/needs-vendor/SKILL.md": "# Needs vendor\n" },
      },
      // A recipe whose question nothing in the project answers, so every run
      // that installs it either answers it up front or fails saying so.
      {
        namespace: "workflow",
        name: "answers",
        version: "1.0.0",
        description: "Asks a question that has to be answered before it is usable",
        files: { "skills/answers/SKILL.md": "# Answers\n" },
        variables: [
          {
            name: "deployUrl",
            type: "url",
            prompt: "Where is this project deployed?",
            description: "The deployment every command this recipe generates targets.",
            example: "https://deploy.example.com",
            required: true,
            validate: { pattern: "^https://" },
          },
        ],
      },
      // The namespace 'formatter' shares its name with the recipe
      // 'tooling/formatter' in the other repository, which is what makes the
      // one-word ref 'formatter' ambiguous. Its recipe, 'daily', has a name
      // nothing else uses, so 'daily' on its own is not.
      {
        namespace: "formatter",
        name: "daily",
        version: "1.0.0",
        description: "Formats something once a day",
        files: { "skills/daily/SKILL.md": "# Daily\n" },
      },
    ]);

    await buildFixtureRepo(extrasRepo, "extras", [
      {
        namespace: "tooling",
        name: "formatter",
        version: "1.0.0",
        description: "A formatter recipe",
        files: { "skills/formatter/SKILL.md": "# Formatter\n" },
      },
    ]);

    // The project: one template of its own, which also includes a file from the
    // recipe through the reserved `~namespace` sigil.
    write(
      path.join(sousDir, "sous.config.js"),
      [
        "export const config = {",
        '  name: "Repositories Test Project",',
        '  _vars: { projectRoot: "${sousDir}/.." },',
        // Every project is given the official repository and the core namespace
        // unless it says otherwise. This one says otherwise, so the whole file
        // runs against its two local fixture repositories and nothing else:
        // no network, and no chance of a fixture recipe name colliding with a
        // real published one. The offline defaults are covered on their own in
        // core-namespace.test.ts.
        '  repos: { "the-pantry": { enabled: false } }, subscriptions: { core: { enabled: false } },',
        "  compilation: {",
        "    targets: [",
        "      {",
        '        entryPoint: "${sousDir}/prompts/AGENTS.md",',
        '        outputs: [{ destinationFile: "${projectRoot}/AGENTS.md" }],',
        "      },",
        "    ],",
        "  },",
        "};",
        "",
      ].join("\n")
    );
    write(
      path.join(sousDir, "prompts", "AGENTS.md"),
      "# The project\n\n@~workflow/task-files/partials/shared.md\n"
    );
    // An answer already in scope, so the required variable is inherited rather
    // than asked for; a run with no terminal cannot answer a question.
    write(path.join(sousDir, ".env"), "SOUS_VAR_API_URL=https://api.example.invalid\n");
  }, CLI_TIMEOUT);

  afterAll(() => {
    tmp.cleanup();
  });

  /**
   * `sous repo add` must not add anything without an answer to the trust
   * question, and a run with no terminal cannot answer one. It should fail
   * naming the repository and the flag that acknowledges the trust (--yes,
   * which --trust and --force also spell).
   *
   * sous repo add /path/to/fixtures   // -> exits non-zero, names --yes
   */
  it(
    "should refuse to add a repository with no terminal and no --trust",
    () => {
      const result = sous(projectRoot, "repo", "add", mainRepo);

      expect(result.status).not.toBe(0);
      expect(result.stdout + result.stderr).toContain("fixtures");
      // The error names --yes, the flag that answers the trust question. (--trust appeared only in
      // the command's help, which no longer follows a question that cannot be asked.)
      expect(result.stdout + result.stderr).toContain("--yes");
      expect(fs.existsSync(path.join(sousDir, "conf.d", "500-repos.jsonc"))).toBe(false);
    },
    CLI_TIMEOUT
  );

  /**
   * With `--trust`, the repository is written into the managed 500-repos layer
   * and exactly one file is fetched from it: its index. Nothing is installed.
   *
   * sous repo add /path/to/fixtures --trust
   */
  it(
    "should add a repository with --trust and fetch only its index",
    () => {
      const result = sous(projectRoot, "repo", "add", mainRepo, "--trust");

      expect(result.status).toBe(0);
      expect(result.stdout).toContain("workflow");

      const layer = readJsonc(path.join(sousDir, "conf.d", "500-repos.jsonc"));
      const repos = layer.repos as Record<string, { url: string; addedBy: string }>;
      expect(repos.fixtures!.url).toBe(mainRepo);
      expect(repos.fixtures!.addedBy).toBe("user");

      // The index is cached, and nothing else has been downloaded.
      expect(fs.existsSync(cachedIndexPath(mainRepo))).toBe(true);
      expect(fs.existsSync(storeRepoDir(mainRepo))).toBe(false);

      // Every directory sous created for itself explains itself: the layer
      // directory, the store root and the index cache each carry a README with
      // a one-line pointer to it. (The pointer files come from the harnesses
      // now, and only Claude Code adds one.)
      for (const directory of [
        path.join(sousDir, "conf.d"),
        sousHome,
        storeRoot,
        path.join(storeRoot, "_indexes"),
      ]) {
        for (const name of ["README.md", "CLAUDE.md"]) {
          expect(fs.existsSync(path.join(directory, name))).toBe(true);
        }
        expect(fs.readFileSync(path.join(directory, "CLAUDE.md"), "utf8")).toBe(
          "Read `./README.md` for information about this directory.\n"
        );
      }

      expect(fs.readFileSync(path.join(sousDir, "conf.d", "README.md"), "utf8")).toContain(
        "drop-in configuration layers"
      );
      expect(fs.readFileSync(path.join(storeRoot, "README.md"), "utf8")).toContain(
        "machine-wide recipe store"
      );
    },
    CLI_TIMEOUT
  );

  /**
   * `sous repo list` shows the trusted repository and where it came from, and
   * `--verbose` adds the namespaces its cached index says it publishes.
   * `sous repo search` finds a recipe by its description. All of it reads only
   * what is already on disk.
   *
   * The Provider column names the provider that actually handles the entry,
   * even though this entry never named one, and nothing is printed under the
   * table: the listing shows facts, and never closes on a hint about another
   * way to run it.
   */
  it(
    "should list and search the trusted repositories",
    () => {
      const list = sous(projectRoot, "repo", "list");
      expect(list.status).toBe(0);
      expect(list.stdout).toContain("fixtures");
      expect(list.stdout).toMatch(/fixtures\s+local\b/);
      expect(list.stdout).not.toContain("detected from the URL");
      expect(list.stdout).not.toContain("--verbose");

      const verbose = sous(projectRoot, "repo", "list", "--verbose");
      expect(verbose.status).toBe(0);
      expect(verbose.stdout).toMatch(/Namespaces: .*workflow/);

      const search = sous(projectRoot, "repo", "search", "task file per branch");
      expect(search.status).toBe(0);
      expect(search.stdout).toContain("workflow/task-files");
      expect(search.stdout).toContain("1.0.0");

      const nothing = sous(projectRoot, "repo", "search", "nothing-matches-this");
      expect(nothing.status).toBe(0);
      expect(nothing.stdout).toContain("Nothing in the repositories");
    },
    CLI_TIMEOUT
  );

  /**
   * A dependency on a recipe in a repository the project has not added stops the
   * install and asks about that repository by name, rather than fetching from
   * somewhere the project never agreed to trust. The dependency names it by
   * LOCATION, so the question can show where it lives and what it is; declining
   * writes nothing at all.
   *
   * The trust question needs a terminal, which a spawned process does not have,
   * so this runs the intent in process with the answers scripted.
   */
  it(
    "should ask about an untrusted repository a dependency needs, by its location",
    async () => {
      // The plan is accepted; the repository is not.
      const run = await runInProcess(
        projectRoot,
        { SOUS_HOME: sousHome },
        "subscription.add",
        { ref: "workflow/needs-vendor" },
        (message) => message.startsWith("Subscribe to ")
      );

      expect(run.error?.message).toMatch(/trust was declined/);

      const printed = run.printed;
      const notice = printed.join("\n");
      expect(notice).toContain("vendor-recipes");
      expect(notice).toContain("https://github.com/sous-io/vendor-recipes");
      expect(notice).toContain("github.com/sous-io/vendor-recipes");
      expect(notice).toContain("workflow/needs-vendor");

      expect(fs.existsSync(path.join(sousDir, "sous.lock.json"))).toBe(false);
      const repos = readJsonc(path.join(sousDir, "conf.d", "500-repos.jsonc"))
        .repos as Record<string, unknown>;
      expect(Object.keys(repos)).not.toContain("vendor-recipes");
    },
    CLI_TIMEOUT
  );

  /**
   * A repository trusted along the way is recorded only with the subscription
   * itself, once everything else has passed (#230 item 1). Here the person
   * trusts the vendor repository, but it cannot be read (no network), so the
   * subscription fails, and the repository is not left trusted.
   *
   * sous subscription add workflow/needs-vendor   (a terminal; yes to both questions; offline)
   * // -> fails; 500-repos.jsonc has no vendor-recipes, and there is no lockfile
   */
  it(
    "should not record trust in a repository when the subscription fails",
    async () => {
      const reposFile = path.join(sousDir, "conf.d", "500-repos.jsonc");
      const reposBefore = fs.readFileSync(reposFile, "utf8");
      const gitProtocols = process.env.GIT_ALLOW_PROTOCOL;
      const realFetch = globalThis.fetch;

      // Offline: nothing reaches GitHub, over HTTP or git.
      process.env.GIT_ALLOW_PROTOCOL = "file";
      globalThis.fetch = (() => Promise.reject(new Error("offline"))) as typeof fetch;

      try {
        const run = await runInProcess(
          projectRoot,
          { SOUS_HOME: sousHome, GITHUB_TOKEN: "offline-test-token", GIT_ALLOW_PROTOCOL: "file" },
          "subscription.add",
          { ref: "workflow/needs-vendor" },
          () => true
        );

        expect(run.error).toBeDefined();
        expect(run.asked.some((message) => message.startsWith("Do you trust"))).toBe(true);
      } finally {
        globalThis.fetch = realFetch;

        if (gitProtocols === undefined) {
          delete process.env.GIT_ALLOW_PROTOCOL;
        } else {
          process.env.GIT_ALLOW_PROTOCOL = gitProtocols;
        }
      }

      expect(fs.readFileSync(reposFile, "utf8")).toBe(reposBefore);
      expect(fs.existsSync(path.join(sousDir, "sous.lock.json"))).toBe(false);
    },
    CLI_TIMEOUT
  );

  /**
   * Once the second repository is added, the same subscription resolves the
   * whole closure: the recipe the project asked for, plus the build dependency
   * it declares, each pinned at an exact version.
   */
  it(
    "should install a dependency closure",
    () => {
      // The second repository is added here because the tests below need two of
      // them; nothing in this one depends on it.
      expect(sous(projectRoot, "repo", "add", extrasRepo, "--trust").status).toBe(0);

      // No build: the project's own template includes from workflow/task-files,
      // which the next test subscribes to, and a build with an include error fails.
      const result = sous(
        projectRoot,
        "subscribe",
        "workflow/needs-partials",
        "--yes",
        "--no-build"
      );
      expect(result.status, result.stdout + result.stderr).toBe(0);

      const lock = readJson(path.join(sousDir, "sous.lock.json"));
      const recipes = lock.recipes as Record<string, { repo: string; kind: string }>;
      expect(Object.keys(recipes).sort()).toEqual([
        "support/partials",
        "workflow/needs-partials",
      ]);
      expect(recipes["support/partials"]!.kind).toBe("depends");
      expect(recipes["workflow/needs-partials"]!.kind).toBe("subscribes");

      // The lockfile records both the project's short name for the repository
      // and the canonical identity the machine-wide store files it under.
      const repos = lock.repos as Record<string, { url: string; identity: string }>;
      expect(repos.fixtures!.identity).toBe(identitySegments(mainRepo).join("/"));
    },
    CLI_TIMEOUT
  );

  /**
   * Subscribing writes the lockfile, fills the store, records the subscription
   * in the managed 510 layer, and reports the answers it inherited rather than
   * asking for them again.
   *
   * sous subscribe workflow/task-files
   */
  it(
    "should subscribe to a recipe and record it everywhere",
    () => {
      const result = sous(projectRoot, "subscribe", "workflow/task-files", "--yes");

      expect(result.status).toBe(0);
      expect(result.stdout).toContain("workflow/task-files");

      const lock = readJson(path.join(sousDir, "sous.lock.json"));
      const recipes = lock.recipes as Record<string, { version: string; repo: string }>;
      expect(recipes["workflow/task-files"]!.version).toBe("1.0.0");
      expect(recipes["workflow/task-files"]!.repo).toBe("fixtures");

      const subscriptions = readJsonc(
        path.join(sousDir, "conf.d", "510-subscriptions.jsonc")
      ).subscriptions as Record<string, { addedBy: string }>;
      expect(subscriptions["workflow/task-files"]!.addedBy).toBe("user");

      const entryDir = storeEntryDir(mainRepo, "workflow/task-files", "1.0.0");
      expect(fs.existsSync(path.join(entryDir, "skills", "task-files", "SKILL.md"))).toBe(
        true
      );
      expect(fs.existsSync(path.join(entryDir, ".sous.entry.json"))).toBe(true);

      // The required variable already had an answer in scope, so it was
      // inherited and reported rather than asked for.
      expect(result.stdout).toContain("apiUrl");
    },
    CLI_TIMEOUT
  );

  /**
   * A recipe that asks a question nothing answers cannot be installed by a run
   * with no terminal. The failure names the variable and every environment
   * variable that would answer it, most specific first.
   *
   * sous subscribe workflow/answers --yes   // -> exits non-zero, names deployUrl
   */
  it(
    "should refuse to install a recipe whose question nothing answers",
    () => {
      const lockfile = path.join(projectRoot, ".sous", "sous.lock.json");
      const lockBefore = fs.existsSync(lockfile) ? fs.readFileSync(lockfile, "utf8") : undefined;
      const result = sous(projectRoot, "subscribe", "workflow/answers", "--yes");
      const output = result.stdout + result.stderr;

      expect(result.status).not.toBe(0);
      expect(output).toContain("deployUrl");
      expect(output).toContain("SOUS_VAR_WORKFLOW_ANSWERS_DEPLOY_URL");

      // Nothing was installed (#230 item 1): the lockfile is as it was.
      expect(fs.existsSync(lockfile) ? fs.readFileSync(lockfile, "utf8") : undefined).toBe(lockBefore);
    },
    CLI_TIMEOUT
  );

  /**
   * A supplied answer that does not fit its definition fails the run before
   * anything is installed, naming the constraint it violated and the
   * publisher's own example of a real answer.
   *
   * sous subscribe workflow/answers --yes --answer deployUrl=http://insecure.test
   */
  it(
    "should refuse a supplied answer that does not fit its definition",
    () => {
      const result = sous(
        projectRoot,
        "subscribe",
        "workflow/answers",
        "--yes",
        "--answer",
        "deployUrl=http://insecure.test"
      );
      const output = result.stdout + result.stderr;

      expect(result.status).not.toBe(0);
      expect(output).toContain("deployUrl must match the pattern ^https://");
      expect(output).toContain("https://deploy.example.com");

      const lock = readJson(path.join(sousDir, "sous.lock.json"));
      expect(Object.keys(lock.recipes as Record<string, unknown>)).not.toContain(
        "workflow/answers"
      );
    },
    CLI_TIMEOUT
  );

  /**
   * A name no recipe declares is a typo until proven otherwise: the run fails
   * and lists every variable that IS in play, grouped by the recipe that
   * declares it, rather than storing an answer nothing would ever read.
   */
  it(
    "should refuse a supplied answer whose name nothing declares",
    () => {
      const result = sous(
        projectRoot,
        "subscribe",
        "workflow/answers",
        "--yes",
        "--answer",
        "deployURL=https://deploy.test"
      );
      const output = result.stdout + result.stderr;

      expect(result.status).not.toBe(0);
      expect(output).toContain("deployURL");
      expect(output).toContain("workflow/answers");
      expect(output).toContain("deployUrl");
    },
    CLI_TIMEOUT
  );

  /**
   * With every question answered on the command line, a run with no terminal
   * installs the recipe and writes the answer into the project's env file.
   *
   * sous subscribe workflow/answers --yes --answer deployUrl=https://deploy.test
   */
  it(
    "should install a recipe with every answer supplied up front",
    () => {
      const result = sous(
        projectRoot,
        "subscribe",
        "workflow/answers",
        "--yes",
        "--answer",
        "deployUrl=https://deploy.test/?region=eu"
      );

      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(result.stdout).toContain("deployUrl");

      const env = fs.readFileSync(path.join(sousDir, ".env"), "utf8");
      expect(env).toContain("SOUS_VAR_DEPLOY_URL=https://deploy.test/?region=eu");

      const lock = readJson(path.join(sousDir, "sous.lock.json"));
      expect(Object.keys(lock.recipes as Record<string, unknown>)).toContain(
        "workflow/answers"
      );
    },
    CLI_TIMEOUT
  );

  /**
   * A dry run prints the questions the closure would ask before it asks any of
   * them: what each variable is for, where its answer would be stored, whether
   * anything answers it already, and the flag that answers it ahead of time.
   * That report is how a caller with no terminal plans the real run.
   *
   * sous subscription add workflow/answers --dry-run --non-interactive
   */
  it(
    "should print the questions a subscription would ask on a dry run",
    () => {
      const result = sous(
        projectRoot,
        "subscription",
        "add",
        "workflow/answers",
        "--dry-run",
        "--non-interactive"
      );

      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(result.stdout).toContain("Questions these recipes ask");
      expect(result.stdout).toContain("workflow/answers asks 1 question:");
      expect(result.stdout).toContain("deployUrl");
      expect(result.stdout).toContain("SOUS_VAR_DEPLOY_URL");
      expect(result.stdout).toContain("--answer deployUrl=<value>");

      // Nothing at all was written by the dry run.
      expect(sous(projectRoot, "unsubscribe", "workflow/answers").status).toBe(0);
    },
    CLI_TIMEOUT
  );

  /**
   * A recipe whose files are already in the store is described in full by a dry
   * run: its questions are grouped under the recipe that publishes them, with
   * the environment variable and the env file each answer would use, and
   * whether something already answers it. Nothing is downloaded to do it.
   *
   * sous subscription add workflow/task-files --dry-run --non-interactive
   */
  it(
    "should list an installed recipe's questions on a dry run",
    () => {
      const entryDir = storeEntryDir(mainRepo, "workflow/task-files", "1.0.0");
      expect(fs.existsSync(entryDir), "the recipe should already be in the store").toBe(
        true
      );

      const result = sous(
        projectRoot,
        "subscription",
        "add",
        "workflow/task-files",
        "--dry-run",
        "--non-interactive"
      );

      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(result.stdout).toContain("workflow/task-files asks 2 questions:");
      expect(result.stdout).toContain("apiUrl");
      expect(result.stdout).toContain("taskFileRoot");
      expect(result.stdout).toContain("SOUS_VAR_TASK_FILE_ROOT");
      expect(result.stdout).toContain(path.join(sousDir, ".env"));

      // The required question already has an answer in scope, so the plan says
      // so rather than asking for it again.
      expect(result.stdout).toContain("yes, from");
      expect(result.stdout).not.toContain(
        "Not on this machine yet, so their questions cannot be listed"
      );
      expect(result.stdout).not.toContain("None of these recipes ask any questions");
    },
    CLI_TIMEOUT
  );

  /**
   * A recipe this machine does not hold yet, whose index does not record its
   * questions, is downloaded by a dry run into a temporary directory to read
   * them, as the real run would read them. The store and the project are left
   * as they were.
   *
   * sous subscription add daily --dry-run --non-interactive
   */
  it(
    "should describe a recipe a dry run had to download, leaving the store as it was",
    () => {
      const result = sous(
        projectRoot,
        "subscription",
        "add",
        "daily",
        "--dry-run",
        "--non-interactive"
      );

      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(result.stdout).toContain("formatter/daily");
      expect(result.stdout).not.toContain("could not download them");
      expect(result.stdout).toContain("None of these recipes ask any questions");

      // Downloaded to a temporary directory, never to the machine-wide store.
      const stored = fs.readdirSync(storeRoot, { recursive: true }).map(String);
      expect(stored.some((entry) => entry.split(path.sep).includes("daily"))).toBe(false);

      const subscriptions = readJsonc(
        path.join(sousDir, "conf.d", "510-subscriptions.jsonc")
      ).subscriptions as Record<string, unknown>;
      expect(Object.keys(subscriptions)).not.toContain("formatter/daily");
    },
    CLI_TIMEOUT
  );

  /**
   * `sous vars` lists the variables the subscribed recipes publish, with the
   * environment variable that answered each one.
   */
  it(
    "should list the subscribed recipe's variables",
    () => {
      const result = sous(projectRoot, "vars");

      expect(result.status).toBe(0);
      expect(result.stdout).toContain("apiUrl");
      expect(result.stdout).toContain("workflow/task-files");
      expect(result.stdout).toContain("SOUS_VAR_API_URL");
    },
    CLI_TIMEOUT
  );

  /**
   * The canonical spellings of the same two reports, and the singular spelling
   * of the topic. Bare `sous vars` above is the shorthand for the first of them.
   *
   * sous vars list
   * sous vars show apiUrl
   * sous var list
   */
  it(
    "should list and show variables under their canonical commands",
    () => {
      const listed = sous(projectRoot, "vars", "list");
      expect(listed.status).toBe(0);
      expect(listed.stdout).toContain("apiUrl");
      expect(listed.stdout).toContain("SOUS_VAR_API_URL");

      const shown = sous(projectRoot, "vars", "show", "apiUrl");
      expect(shown.status).toBe(0);
      expect(shown.stdout).toContain("Where does the API live?");
      expect(shown.stdout).toContain("SOUS_VAR_WORKFLOW_TASK_FILES_API_URL");

      // The singular spelling of the topic reaches the same command.
      const singular = sous(projectRoot, "var", "list");
      expect(singular.status).toBe(0);
      expect(singular.stdout).toContain("apiUrl");
    },
    CLI_TIMEOUT
  );

  /**
   * The listing reports what the project subscribes to, the range it resolves
   * within, and the version the lockfile pins for it.
   *
   * sous subscription list
   * sous subscriptions list
   */
  it(
    "should list the project's subscriptions",
    () => {
      const result = sous(projectRoot, "subscription", "list");

      expect(result.status).toBe(0);
      expect(result.stdout).toContain("workflow/task-files");
      expect(result.stdout).toContain("workflow/task-files 1.0.0");
      expect(result.stdout).toContain("user");

      // The plural spelling of the topic reaches the same command.
      const plural = sous(projectRoot, "subscriptions", "list");
      expect(plural.status).toBe(0);
      expect(plural.stdout).toContain("workflow/task-files");
    },
    CLI_TIMEOUT
  );

  /**
   * Searching is reachable both under its topic and as a top-level command,
   * because it is how a person finds anything to subscribe to.
   *
   * sous search task
   */
  it(
    "should search from the top level",
    () => {
      const result = sous(projectRoot, "search", "task");

      expect(result.status).toBe(0);
      expect(result.stdout).toContain("workflow/task-files");
    },
    CLI_TIMEOUT
  );

  /**
   * A build compiles what the subscribed recipes contribute into the project's
   * skills directory, alongside the project's own targets, and resolves a
   * `@~namespace/recipe/file.md` include against the pinned recipe.
   */
  it(
    "should compile recipe skills and resolve a namespace include",
    () => {
      const result = sous(projectRoot, "build");
      expect(result.status).toBe(0);

      const skill = path.join(
        projectRoot,
        ".claude",
        "skills",
        "task-files",
        "SKILL.md"
      );
      expect(fs.readFileSync(skill, "utf8")).toContain("A skill from the fixture repo.");

      const agents = fs.readFileSync(path.join(projectRoot, "AGENTS.md"), "utf8");
      expect(agents).toContain("A shared partial from the fixture repo.");

      // The build dependency's files never enter the project's output; that is
      // the whole difference between `depends` and `subscribes`.
      expect(
        fs.existsSync(path.join(projectRoot, ".claude", "skills", "formatter"))
      ).toBe(false);
    },
    CLI_TIMEOUT
  );

  /**
   * Neither prune nor clear may ever reach into a linked checkout or the shared
   * recipe store, whatever a stale state entry claims, because both hold work
   * that is not this project's to delete.
   */
  it(
    "should never prune or clear anything under .sous/repos or the store",
    () => {
      const checkoutFile = write(
        path.join(sousDir, "repos", "someone", "checkout", "WORK.md"),
        "unpushed work"
      );
      const storeFile = path.join(
        storeEntryDir(mainRepo, "workflow/task-files", "1.0.0"),
        "skills",
        "task-files",
        "SKILL.md"
      );

      // Poison the state file with entries pointing at both, the way a bug or a
      // hand edit could.
      const statePath = path.join(sousDir, "sous.state.json");
      const state = readJson(statePath) as {
        files: Array<Record<string, unknown>>;
        dirs: string[];
      };
      const poison = (dest: string) => ({
        dest,
        srcHash: "",
        destHash: "",
        size: 0,
        builtAt: "2026-01-01T00:00:00.000Z",
      });
      state.files.push(poison(checkoutFile), poison(storeFile));
      fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf8");

      expect(sous(projectRoot, "build").status).toBe(0);
      expect(fs.existsSync(checkoutFile)).toBe(true);
      expect(fs.existsSync(storeFile)).toBe(true);

      expect(sous(projectRoot, "clear", "--force").status).toBe(0);
      expect(fs.existsSync(checkoutFile)).toBe(true);
      expect(fs.existsSync(storeFile)).toBe(true);
    },
    CLI_TIMEOUT
  );

  /**
   * A fresh clone has a lockfile and no store. A build restores exactly what the
   * lockfile pins, asking nothing, and produces the same output as before.
   */
  it(
    "should restore a fresh clone with no prompts",
    () => {
      fs.rmSync(storeRoot, { recursive: true, force: true });
      fs.rmSync(path.join(projectRoot, ".claude"), { recursive: true, force: true });

      const result = sous(projectRoot, "build");
      expect(result.status).toBe(0);
      // A build reports what it restored as it goes, on standard error.
      expect(result.stdout + result.stderr).toContain("Restoring recipes");

      const skill = path.join(projectRoot, ".claude", "skills", "task-files", "SKILL.md");
      expect(fs.readFileSync(skill, "utf8")).toContain("A skill from the fixture repo.");
      expect(
        fs.existsSync(
          storeEntryDir(mainRepo, "workflow/task-files", "1.0.0")
        )
      ).toBe(true);
    },
    CLI_TIMEOUT
  );

  /**
   * Unsubscribing is refcounted: the recipe the project asked for goes, and so
   * does the build dependency nothing else holds, while a recipe another
   * subscription still holds stays and is reported as having stayed.
   */
  it(
    "should unsubscribe with refcounting",
    () => {
      const result = sous(projectRoot, "unsubscribe", "workflow/needs-partials");
      expect(result.status).toBe(0);

      const lock = readJson(path.join(sousDir, "sous.lock.json"));
      const recipes = lock.recipes as Record<string, unknown>;
      expect(Object.keys(recipes).sort()).toEqual(["workflow/task-files"]);

      const subscriptions = readJsonc(
        path.join(sousDir, "conf.d", "510-subscriptions.jsonc")
      ).subscriptions as Record<string, unknown>;
      expect(Object.keys(subscriptions)).toEqual(["workflow/task-files"]);

      // What it used to write is pruned on the next build.
      expect(sous(projectRoot, "build").status).toBe(0);
      expect(
        fs.existsSync(path.join(projectRoot, ".claude", "skills", "needs-partials"))
      ).toBe(false);
      expect(
        fs.existsSync(path.join(projectRoot, ".claude", "skills", "task-files"))
      ).toBe(true);
    },
    CLI_TIMEOUT
  );

  /**
   * The canonical spellings of the same two commands, there and back again, so
   * the project ends exactly where the alias-driven test above left it. The
   * subscribe confirmation is answered with '--yes', because these runs have no
   * terminal to be asked on.
   *
   * sous subscription add workflow/needs-partials --yes
   * sous subscription remove workflow/needs-partials
   */
  it(
    "should add and remove a subscription under its canonical commands",
    () => {
      const added = sous(
        projectRoot,
        "subscription",
        "add",
        "workflow/needs-partials",
        "--yes"
      );
      expect(added.status, added.stdout + added.stderr).toBe(0);

      const withIt = readJson(path.join(sousDir, "sous.lock.json"));
      expect(Object.keys(withIt.recipes as Record<string, unknown>).sort()).toEqual([
        "support/partials",
        "workflow/needs-partials",
        "workflow/task-files",
      ]);

      const listed = sous(projectRoot, "subscription", "list");
      expect(listed.status).toBe(0);
      expect(listed.stdout).toContain("workflow/needs-partials");

      const removed = sous(projectRoot, "subscription", "remove", "workflow/needs-partials");
      expect(removed.status).toBe(0);

      const without = readJson(path.join(sousDir, "sous.lock.json"));
      expect(Object.keys(without.recipes as Record<string, unknown>).sort()).toEqual([
        "workflow/task-files",
      ]);
    },
    CLI_TIMEOUT
  );

  /**
   * `sous repo gc` collects the store back to its cap, protecting everything the
   * lockfile still pins. A dry run removes nothing at all.
   */
  it(
    "should collect the store while protecting what the lockfile pins",
    () => {
      const dry = sous(projectRoot, "repo", "gc", "--max-bytes", "1", "--dry-run");
      expect(dry.status).toBe(0);
      expect(
        fs.existsSync(
          storeEntryDir(mainRepo, "workflow/task-files", "1.0.0")
        )
      ).toBe(true);

      const real = sous(projectRoot, "repo", "gc", "--max-bytes", "1");
      expect(real.status).toBe(0);

      // Still pinned, so still there, however small the cap.
      expect(
        fs.existsSync(
          storeEntryDir(mainRepo, "workflow/task-files", "1.0.0")
        )
      ).toBe(true);
      // No longer pinned by anything, so collected.
      expect(
        fs.existsSync(storeEntryDir(mainRepo, "support/partials", "1.0.0"))
      ).toBe(false);
    },
    CLI_TIMEOUT
  );

  /**
   * A ref with one segment is a guess at a name. A name only one thing carries
   * resolves on its own, and the run says what it resolved to.
   *
   * sous subscribe daily --yes   // -> fixtures:formatter/daily
   */
  it(
    "should subscribe to a recipe named by a bare name",
    () => {
      const result = sous(projectRoot, "subscribe", "daily", "--yes");

      expect(result.status).toBe(0);
      // What the ref resolved to is reported as the run goes, on standard error.
      expect(result.stdout + result.stderr).toContain("fixtures:formatter/daily");

      const lock = readJson(path.join(sousDir, "sous.lock.json"));
      const recipes = lock.recipes as Record<string, { repo: string }>;
      expect(recipes["formatter/daily"]!.repo).toBe("fixtures");
    },
    CLI_TIMEOUT
  );

  /**
   * A name that is both a namespace in one repository and a recipe in another
   * cannot be resolved without asking, and a run with no terminal cannot ask.
   * It fails naming the flag that decides, and prints the command's own help so
   * every other flag is visible too.
   *
   * sous subscribe formatter --yes   // -> exits non-zero, names --accept-first
   */
  it(
    "should fail on an ambiguous bare name with no terminal, naming --accept-first",
    () => {
      const result = sous(projectRoot, "subscribe", "formatter", "--yes");
      const output = result.stdout + result.stderr;

      expect(result.status).not.toBe(0);
      expect(output).toContain("--accept-first");
      expect(output).toContain("fixtures:formatter");
      expect(output).toContain("extras:tooling/formatter");
      // The error names the flag that answers the question; no help follows it.
      expect(result.stderr).not.toContain("USAGE");

      const lock = readJson(path.join(sousDir, "sous.lock.json"));
      expect(Object.keys(lock.recipes as Record<string, unknown>)).not.toContain(
        "tooling/formatter"
      );
    },
    CLI_TIMEOUT
  );

  /**
   * `--accept-first` takes the first candidate in the documented order:
   * repositories in the order the project added them, so the namespace in
   * 'fixtures' beats the recipe of the same name in 'extras'.
   *
   * sous subscribe formatter --accept-first --yes
   */
  it(
    "should take the first candidate with --accept-first",
    () => {
      const result = sous(
        projectRoot,
        "subscribe",
        "formatter",
        "--accept-first",
        "--yes"
      );

      expect(result.status).toBe(0);
      expect(result.stdout + result.stderr).toContain("fixtures:formatter");

      const subscriptions = readJsonc(
        path.join(sousDir, "conf.d", "510-subscriptions.jsonc")
      ).subscriptions as Record<string, unknown>;
      expect(Object.keys(subscriptions)).toContain("formatter");
    },
    CLI_TIMEOUT
  );

  /**
   * The confirmation is a real gate: without an answer, and without `--yes`,
   * nothing is written at all. A run with no terminal cannot answer it, so it
   * fails naming the flag that would have.
   *
   * sous subscribe workflow/task-files   // -> exits non-zero, names --yes
   */
  it(
    "should refuse to subscribe with no terminal and no --yes",
    () => {
      const result = sous(projectRoot, "unsubscribe", "formatter");
      expect(result.status).toBe(0);

      const attempt = sous(projectRoot, "subscribe", "formatter", "--accept-first");
      const output = attempt.stdout + attempt.stderr;

      expect(attempt.status).not.toBe(0);
      expect(output).toContain("--yes");
      // The plan is printed before the question, so the reader knows what they
      // are being asked about.
      expect(output).toContain("compiled into this project");

      const subscriptions = readJsonc(
        path.join(sousDir, "conf.d", "510-subscriptions.jsonc")
      ).subscriptions as Record<string, unknown>;
      expect(Object.keys(subscriptions)).not.toContain("formatter");
    },
    CLI_TIMEOUT
  );

  /**
   * Declining the confirmation writes nothing at all: no lockfile entry, no
   * subscription record, nothing downloaded.
   *
   * The question needs a terminal, which a spawned process does not have, so
   * this one runs the intent in process with the answer scripted. The plan
   * it printed and the question it asked are the same ones the command shows.
   */
  it(
    "should write nothing when the confirmation is declined",
    async () => {
      const lockPath = path.join(sousDir, "sous.lock.json");
      const lockBefore = fs.readFileSync(lockPath, "utf8");
      const subscriptionsPath = path.join(
        sousDir,
        "conf.d",
        "510-subscriptions.jsonc"
      );
      const subscriptionsBefore = fs.readFileSync(subscriptionsPath, "utf8");

      const run = await runInProcess(
        projectRoot,
        { SOUS_HOME: sousHome },
        "subscription.add",
        { ref: "workflow/needs-partials" },
        () => false
      );

      expect(run.error?.message).toMatch(/declined/);

      const asked = run.asked;
      const printed = run.printed;
      expect(asked).toEqual(["Subscribe to 'workflow/needs-partials'?"]);
      expect(printed.join("\n")).toContain("compiled into this project");
      expect(fs.readFileSync(lockPath, "utf8")).toBe(lockBefore);
      expect(fs.readFileSync(subscriptionsPath, "utf8")).toBe(subscriptionsBefore);
    },
    CLI_TIMEOUT
  );

  /**
   * `CI` alone makes a run non-interactive, even where stdin and stdout are
   * terminals: a continuous integration job has nobody to answer a question.
   */
  it(
    "should treat a truthy CI variable as non-interactive",
    () => {
      const result = sousWithEnv(projectRoot, { CI: "true" }, "subscribe", "daily");

      expect(result.status).not.toBe(0);
      expect(result.stdout + result.stderr).toContain("CI");
      expect(result.stdout + result.stderr).toContain("--yes");
    },
    CLI_TIMEOUT
  );

  /**
   * Changing what a project subscribes to changes what it compiles, so both
   * commands finish by building it: the new recipe's skill is on disk when
   * `subscription add` returns, and it is pruned when `subscription remove`
   * returns. Neither half runs `sous build` itself.
   *
   * sous subscription add workflow/needs-partials --yes
   * sous subscription remove workflow/needs-partials
   */
  it(
    "should build the project as part of adding and removing a subscription",
    () => {
      const skill = path.join(
        projectRoot,
        ".claude",
        "skills",
        "needs-partials",
        "SKILL.md"
      );
      expect(fs.existsSync(skill)).toBe(false);

      const added = sous(
        projectRoot,
        "subscription",
        "add",
        "workflow/needs-partials",
        "--yes"
      );
      expect(added.status, added.stdout + added.stderr).toBe(0);
      // The build reports as it goes, on standard error.
      expect(added.stdout + added.stderr).toContain("Building the project");
      expect(fs.existsSync(skill)).toBe(true);

      const removed = sous(
        projectRoot,
        "subscription",
        "remove",
        "workflow/needs-partials"
      );
      expect(removed.status, removed.stdout + removed.stderr).toBe(0);
      expect(removed.stdout + removed.stderr).toContain("Building the project");
      expect(fs.existsSync(skill)).toBe(false);
    },
    CLI_TIMEOUT
  );

  /**
   * `--no-build` changes the subscription and leaves the project's outputs
   * exactly as they were, in both directions: nothing is compiled when the
   * subscription is added, and nothing is pruned when it is removed.
   *
   * sous subscription add workflow/needs-partials --yes --no-build
   * sous subscription remove workflow/needs-partials --no-build
   */
  it(
    "should leave the outputs untouched with --no-build",
    () => {
      const skill = path.join(
        projectRoot,
        ".claude",
        "skills",
        "needs-partials",
        "SKILL.md"
      );
      expect(fs.existsSync(skill)).toBe(false);

      const added = sous(
        projectRoot,
        "subscription",
        "add",
        "workflow/needs-partials",
        "--yes",
        "--no-build"
      );
      expect(added.status, added.stdout + added.stderr).toBe(0);
      expect(added.stdout + added.stderr).not.toContain("Building the project");
      expect(fs.existsSync(skill)).toBe(false);

      // A build of its own still writes it, which is what gives the removal
      // below something it could have pruned.
      expect(sous(projectRoot, "build").status).toBe(0);
      expect(fs.existsSync(skill)).toBe(true);

      const removed = sous(
        projectRoot,
        "subscription",
        "remove",
        "workflow/needs-partials",
        "--no-build"
      );
      expect(removed.status, removed.stdout + removed.stderr).toBe(0);
      expect(removed.stdout + removed.stderr).not.toContain("Building the project");
      expect(fs.existsSync(skill)).toBe(true);

      // And the ordinary build the message pointed at prunes it.
      expect(sous(projectRoot, "build").status).toBe(0);
      expect(fs.existsSync(skill)).toBe(false);
    },
    CLI_TIMEOUT
  );
});
