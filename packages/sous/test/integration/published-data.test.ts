import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { hashDirectory } from "@sous-io/sous-plugin-formats";
import { makeTmpDir, type TmpDir } from "../utils/tmp.js";
import { buildFixtureRepo, gitIn } from "../utils/fixture-repo.js";
import { binPath } from "../utils/sous-bin.js";

/** Per-test budget: every one of these boots the real CLI several times. */
const CLI_TIMEOUT = 90_000;

let tmp: TmpDir;
let projectRoot: string;
let sousHome: string;
/** A repository whose index is embedded in `.sous/sous.repo.yaml`. */
let embeddedRepo: string;
/** A repository that publishes through its tags alone. */
let tagsRepo: string;

/** Runs `sous <args...>` through the real bin, with the store in this test's temporary directory. */
function sous(cwd: string, ...args: string[]): { stdout: string; stderr: string; status: number | null } {
  const env: NodeJS.ProcessEnv = { ...process.env, SOUS_HOME: sousHome };
  delete env.SOUS_CONFIG;
  delete env.SOUS_DIR;
  delete env.SOUS_CONFD;
  const result = spawnSync(process.execPath, [binPath, ...args], { cwd, encoding: "utf8", env });
  return { stdout: result.stdout, stderr: result.stderr, status: result.status };
}

/** Writes a file, creating its directories. */
function write(filePath: string, contents: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, contents, "utf8");
}

/**
 * Reading a repository the way its `sous.repo.yaml` says: a client reads the manifest first (at the
 * root, then in `.sous/`), and follows it to an index embedded in it, or to the repository's tags.
 * Every repository here is local, read through the `local` host, so nothing touches the network.
 */
describe("reading what a repository publishes", () => {
  beforeAll(async () => {
    tmp = makeTmpDir("sous-published-data-");
    sousHome = path.join(tmp.path, "sous-home");
    projectRoot = path.join(tmp.path, "project");
    embeddedRepo = path.join(tmp.path, "embedded");
    tagsRepo = path.join(tmp.path, "tagged");

    // The embedded repository: its manifest moves to `.sous/`, and its index into the manifest.
    await buildFixtureRepo(embeddedRepo, "embedded", [
      { namespace: "inline", name: "notes", version: "1.0.0", description: "Notes kept inline", files: { "skills/notes/SKILL.md": "# Notes from the embedded repository\n" } },
    ]);

    const index = JSON.parse(fs.readFileSync(path.join(embeddedRepo, "sous.index.json"), "utf8")) as Record<string, unknown>;
    const { formatVersion: _version, name: _name, ...published } = index;

    write(path.join(embeddedRepo, ".sous", "sous.repo.json"), JSON.stringify({ formatVersion: 1, name: "embedded", namespaces: index.namespaces, recipes: ["recipes/inline/notes"], published }, null, 2));
    fs.rmSync(path.join(embeddedRepo, "sous.repo.json"));
    fs.rmSync(path.join(embeddedRepo, "sous.index.json"));
    gitIn(embeddedRepo, "add", "-A");
    gitIn(embeddedRepo, "commit", "--quiet", "-m", "Embed the index in .sous/sous.repo.json");

    // The tags-only repository: no index file; one annotated tag carries the hash, as a release writes it.
    await buildFixtureRepo(tagsRepo, "tagged", [
      { namespace: "tagged", name: "lint", version: "1.0.0", description: "Lint rules read from tags", files: { "skills/lint/SKILL.md": "# Lint from the tags-only repository\n" } },
    ]);

    const hash = await hashDirectory(path.join(tagsRepo, "recipes", "tagged", "lint"));
    const manifest = JSON.parse(fs.readFileSync(path.join(tagsRepo, "sous.repo.json"), "utf8")) as Record<string, unknown>;

    write(path.join(tagsRepo, "sous.repo.json"), JSON.stringify({ ...manifest, index: "tags" }, null, 2));
    fs.rmSync(path.join(tagsRepo, "sous.index.json"));
    gitIn(tagsRepo, "add", "-A");
    gitIn(tagsRepo, "commit", "--quiet", "-m", "Publish through tags alone");
    gitIn(tagsRepo, "tag", "--force", "--annotate", "tagged/lint@1.0.0", "--message", `Release tagged/lint@1.0.0\n\nSous-Hash: ${hash}`, "tagged/lint@1.0.0^{commit}");

    write(
      path.join(projectRoot, ".sous", "sous.config.js"),
      ['export const config = {', '  name: "Published Data Test Project",', '  repos: { "sous-recipes": { enabled: false } },', "};", ""].join("\n")
    );
  }, CLI_TIMEOUT);

  afterAll(() => {
    tmp.cleanup();
  });

  /**
   * An index embedded in a manifest in `.sous/` is found and read; the repository holds no
   * `sous.index.json` at all.
   *
   * sous repo add /path/to/embedded --trust; sous repo search "Notes kept inline"
   */
  it(
    "should read an index embedded in .sous/sous.repo.json",
    () => {
      expect(sous(projectRoot, "repo", "add", embeddedRepo, "--trust").status).toBe(0);

      const search = sous(projectRoot, "repo", "search", "Notes kept inline");

      expect(search.status).toBe(0);
      expect(search.stdout).toContain("inline/notes");
      expect(search.stdout).toContain("1.0.0");
    },
    CLI_TIMEOUT
  );

  /**
   * A repository whose manifest says `index: tags` is read from its tags: its recipe is listed at the
   * version its tag names, and what was read is kept under `$SOUS_HOME/cache/_tags/`.
   *
   * sous repo add /path/to/tagged --trust; sous repo search "Lint rules read from tags"
   */
  it(
    "should read a repository that publishes through its tags alone",
    () => {
      const added = sous(projectRoot, "repo", "add", tagsRepo, "--trust");

      expect(added.status, added.stderr).toBe(0);

      const search = sous(projectRoot, "repo", "search", "Lint rules read from tags");

      expect(search.status).toBe(0);
      expect(search.stdout).toContain("tagged/lint");
      expect(search.stdout).toContain("1.0.0");
      expect(fs.existsSync(path.join(sousHome, "cache", "_tags"))).toBe(true);
    },
    CLI_TIMEOUT
  );

  /**
   * Subscribing to a recipe from each, and building, installs both: the hash the tag carries is the
   * hash the downloaded folder has.
   *
   * sous subscribe inline/notes --yes; sous subscribe tagged/lint --yes; sous build
   */
  it(
    "should install recipes from both repositories",
    () => {
      for (const recipe of ["inline/notes", "tagged/lint"]) {
        const subscribed = sous(projectRoot, "subscribe", recipe, "--yes");

        expect(subscribed.status, subscribed.stderr).toBe(0);
      }

      const built = sous(projectRoot, "build");

      expect(built.status, built.stderr).toBe(0);
      expect(fs.readFileSync(path.join(projectRoot, ".claude", "skills", "notes", "SKILL.md"), "utf8")).toContain("embedded repository");
      expect(fs.readFileSync(path.join(projectRoot, ".claude", "skills", "lint", "SKILL.md"), "utf8")).toContain("tags-only repository");
    },
    CLI_TIMEOUT
  );
});
