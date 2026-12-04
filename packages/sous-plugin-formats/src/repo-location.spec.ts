import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { makeTmpDir, type TmpDir } from "../test/tmp.js";
import { locateRepoManifest, publishedDataOf, REPO_MANIFEST_DIRECTORIES, repoManifestCandidates } from "./repo-location.js";
import type { RepoManifest, RepoManifestLocation } from "./types.js";

let tmp: TmpDir;

beforeEach(() => {
  tmp = makeTmpDir("sous-repo-location-");
});

afterEach(() => {
  tmp.cleanup();
});

/** Writes a file into the temp directory and returns its absolute path. */
function write(name: string, contents: string): string {
  const filePath = path.join(tmp.path, name);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, contents, "utf8");
  return filePath;
}

describe("locateRepoManifest()", () => {
  /**
   * A caller reading another tree (a git commit) says which paths are files; the disk is not read.
   *
   * locateRepoManifest("/repo", (file) => file === "/repo/.sous/sous.repo.json");
   * // -> { path: "/repo/.sous/sous.repo.json", directory: "/repo/.sous", root: "/repo" }
   */
  it("should look through the file probe it is given", () => {
    write("sous.repo.yaml", "recipes: []\n");
    const root = path.resolve(tmp.path);
    const wanted = path.join(root, ".sous", "sous.repo.json");
    const asked: string[] = [];
    const found = locateRepoManifest(root, (file) => {
      asked.push(file);
      return file === wanted;
    });
    expect(found).toEqual({ path: wanted, directory: path.join(root, ".sous"), root });
    expect(asked).toContain(path.join(root, "sous.repo.yaml"));
  });

  /**
   * The manifest is looked for at the repository root first.
   *
   * locateRepoManifest("/repo");
   * // -> { path: "/repo/sous.repo.yaml", directory: "/repo", root: "/repo" }
   */
  it("should find the manifest at the root", () => {
    const file = write("sous.repo.yaml", "recipes: []\n");
    expect(locateRepoManifest(tmp.path)).toEqual({ path: file, directory: tmp.path, root: tmp.path });
  });

  /**
   * When the root holds none, the manifest is looked for in `.sous/`.
   *
   * locateRepoManifest("/repo");
   * // -> { path: "/repo/.sous/sous.repo.json", directory: "/repo/.sous", root: "/repo" }
   */
  it("should find the manifest in .sous/ when the root holds none", () => {
    const file = write(".sous/sous.repo.json", "{}");
    expect(locateRepoManifest(tmp.path)).toEqual({
      path: file,
      directory: path.join(tmp.path, ".sous"),
      root: tmp.path,
    });
  });

  /**
   * When both hold one, the root's is used.
   */
  it("should prefer the root over .sous/", () => {
    const file = write("sous.repo.yaml", "recipes: []\n");
    write(".sous/sous.repo.yaml", "recipes: []\n");
    expect(locateRepoManifest(tmp.path)?.path).toBe(file);
  });

  /**
   * With no manifest in either place, the answer is `undefined`; the order
   * looked in is exported for messages.
   */
  it("should return undefined when there is none", () => {
    expect(locateRepoManifest(tmp.path)).toBeUndefined();
    expect(REPO_MANIFEST_DIRECTORIES).toEqual([".", ".sous"]);
  });
});

describe("publishedDataOf()", () => {
  const root = "/repo";
  const atRoot: RepoManifestLocation = { path: "/repo/sous.repo.yaml", directory: "/repo", root };
  const inSous: RepoManifestLocation = { path: "/repo/.sous/sous.repo.yaml", directory: "/repo/.sous", root };
  const none = () => false;
  const published = { generatedAt: "2026-12-03T10:00:00.000Z", generator: "1.2.0", namespaces: {}, recipes: {} };

  /**
   * `index: tags` means the tags alone; `index: <path>.json` a file at that
   * path from the repository root, wherever the manifest sits.
   *
   * publishedDataOf({ index: "out/index.json", recipes: [] }, inSous);
   * // -> { kind: "file", path: "/repo/out/index.json" }
   */
  it("should follow an index setting of tags or a path", () => {
    expect(publishedDataOf({ index: "tags", recipes: [] }, atRoot, none)).toEqual({ kind: "tags" });
    expect(publishedDataOf({ index: "out/index.json", recipes: [] }, inSous, none)).toEqual({
      kind: "file",
      path: "/repo/out/index.json",
    });
  });

  /**
   * A `published:` block, or `index: embedded`, means the manifest holds the
   * data, even when a `sous.index.json` sits beside it.
   */
  it("should read a published block or index embedded as embedded", () => {
    const manifest = { recipes: [], published } as RepoManifest;
    expect(publishedDataOf(manifest, atRoot, () => true)).toEqual({ kind: "embedded" });
    expect(publishedDataOf({ index: "embedded", recipes: [] }, atRoot, none)).toEqual({ kind: "embedded" });
  });

  /**
   * Otherwise a `sous.index.json` beside the manifest is the separate file,
   * and with none, nothing is published yet.
   *
   * publishedDataOf({ recipes: [] }, inSous);  // -> { kind: "file", path: "/repo/.sous/sous.index.json" }
   */
  it("should use a sous.index.json beside the manifest, or report nothing published", () => {
    const beside = (file: string) => file === "/repo/.sous/sous.index.json";
    expect(publishedDataOf({ recipes: [] }, inSous, beside)).toEqual({
      kind: "file",
      path: "/repo/.sous/sous.index.json",
    });
    expect(publishedDataOf({ recipes: [] }, atRoot, beside)).toEqual({ kind: "none" });
  });
});

describe("repoManifestCandidates()", () => {
  /**
   * repoManifestCandidates lists every path a manifest may have, in the order
   * locateRepoManifest looks, so a client that cannot list a repository's files
   * reads them in the same order.
   *
   * repoManifestCandidates()[0];  // -> "sous.repo.yaml"
   * repoManifestCandidates()[4];  // -> ".sous/sous.repo.yaml"
   */
  it("should list the root's manifest names before those in .sous/", () => {
    expect(repoManifestCandidates()).toEqual([
      "sous.repo.yaml",
      "sous.repo.yml",
      "sous.repo.json",
      "sous.repo.jsonc",
      ".sous/sous.repo.yaml",
      ".sous/sous.repo.yml",
      ".sous/sous.repo.json",
      ".sous/sous.repo.jsonc",
    ]);
  });

  /**
   * Each candidate, made absolute under a root, is a path locateRepoManifest
   * accepts: the two lists never drift apart.
   */
  it("should name exactly the paths locateRepoManifest looks at", () => {
    const asked: string[] = [];

    locateRepoManifest("/repo", (file) => {
      asked.push(path.relative("/repo", file).split(path.sep).join("/"));
      return false;
    });

    expect(asked).toEqual(repoManifestCandidates());
  });
});
