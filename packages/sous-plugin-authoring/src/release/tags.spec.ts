import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { commitAll, git, initRepo, makeTmpDir, writeFile, type TmpDir } from "../../test/support/git-repo.js";
import { realGit } from "../../test/support/standins.js";
import { RepoGit } from "../shared/git.js";
import { listRecipeTags } from "./tags.js";

/** Git, bound to the test repository. */
const rg = () => new RepoGit(realGit(), repo);

let tmp: TmpDir;
let repo: string;

beforeEach(() => {
  tmp = makeTmpDir("sous-release-tags-");
  repo = tmp.path;
  initRepo(repo);
  writeFile(repo, "recipes/core/example/sous.recipe.yaml", "version: 1.0.0\n");
  writeFile(repo, "recipes/core/example/skills/one.md", "first\n");
  commitAll(repo, "first commit");
});

afterEach(() => {
  tmp.cleanup();
});

describe("listRecipeTags()", () => {
  /**
   * Only tags shaped like a recipe release are listed; anything else the
   * repository tags for its own reasons is skipped.
   *
   * listRecipeTags(rg());
   * // -> [{ tag: "core/example@1.0.0", namespace: "core", ... }]
   */
  it("should list recipe release tags and skip the repository's own tags", async () => {
    git(repo, "tag", "--annotate", "core/example@1.0.0", "--message", "release");
    git(repo, "tag", "--annotate", "v9.9.9", "--message", "not a recipe");

    const tags = await listRecipeTags(rg());

    expect(tags.map((entry) => entry.tag)).toEqual(["core/example@1.0.0"]);
  });

  /**
   * A repository with no tags at all yields an empty list rather than failing.
   */
  it("should return an empty list when nothing is tagged", async () => {
    expect(await listRecipeTags(rg())).toEqual([]);
  });
});

describe("readFileAtTag()", () => {
  /**
   * A file is read as it stood at the tag, not as it stands now, which is what
   * makes tag-to-metadata consistency checkable.
   *
   * rg().readFileAt("core/example@1.0.0", "recipes/core/example/sous.recipe.yaml");
   * // -> "version: 1.0.0"
   */
  it("should return the file as it stood at the tag", async () => {
    await rg().createAnnotatedTag("core/example@1.0.0", "release 1.0.0");
    writeFile(repo, "recipes/core/example/sous.recipe.yaml", "version: 2.0.0\n");
    commitAll(repo, "bump");

    const text = await rg().readFileAt("core/example@1.0.0",
      "recipes/core/example/sous.recipe.yaml"
    );

    expect(text).toBe("version: 1.0.0");
  });

  /**
   * A tag that does not carry the file yields undefined rather than throwing,
   * so the caller can report it as the inconsistency it is.
   */
  it("should return undefined when the tag does not carry the file", async () => {
    await rg().createAnnotatedTag("core/example@1.0.0", "release 1.0.0");
    expect(await rg().readFileAt("core/example@1.0.0", "nowhere.yaml")).toBeUndefined();
  });
});

describe("tagCommitDate()", () => {
  /**
   * The date is the commit date of what the tag points at, normalized to an ISO
   * 8601 timestamp so it can be written straight into the index.
   *
   * rg().commitDate("core/example@1.0.0"); // -> "2026-09-10T12:34:56.000Z"
   */
  it("should return the tagged commit's date as an ISO timestamp", async () => {
    await rg().createAnnotatedTag("core/example@1.0.0", "release 1.0.0");

    const date = await rg().commitDate("core/example@1.0.0");

    expect(date).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  /**
   * A tag that does not exist has no date, and that is not an error.
   */
  it("should return undefined for a tag that does not exist", async () => {
    expect(await rg().commitDate("core/example@9.9.9")).toBeUndefined();
  });
});

describe("withTaggedTree()", () => {
  /**
   * The tagged content is materialized on disk so it can be read and hashed
   * exactly as a fetched copy would be, and the temporary checkout is gone
   * afterwards.
   *
   * rg().withTree(tag, "recipes/core/example", async (dir) => read(dir));
   */
  it("should hand the caller the tagged folder and clean up after itself", async () => {
    await rg().createAnnotatedTag("core/example@1.0.0", "release 1.0.0");
    writeFile(repo, "recipes/core/example/skills/one.md", "changed\n");
    commitAll(repo, "edit after the tag");

    let seenDir = "";
    const contents = await rg().withTree("core/example@1.0.0",
      "recipes/core/example",
      async (dir) => {
        seenDir = dir;
        return fs.readFileSync(path.join(dir, "skills", "one.md"), "utf8");
      }
    );

    expect(contents).toBe("first\n");
    expect(fs.existsSync(seenDir)).toBe(false);
    expect(git(repo, "worktree", "list").split("\n")).toHaveLength(1);
  });

  /**
   * A failure inside the callback still leaves no worktree behind; the cleanup
   * runs whatever happened.
   */
  it("should clean up when the callback throws", async () => {
    await rg().createAnnotatedTag("core/example@1.0.0", "release 1.0.0");

    await expect(
      rg().withTree("core/example@1.0.0", "recipes/core/example", async () => {
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");

    expect(git(repo, "worktree", "list").split("\n")).toHaveLength(1);
  });
});
