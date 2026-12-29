import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { makeTmpDir, type TmpDir } from "../test/tmp.js";
import { hashDirectory, hashDirectorySync, hashesEqual, hashFiles, isContentHash, recipeHash } from "./recipe-hash.js";

const tmpDirs: TmpDir[] = [];

/** Creates a temp dir that is cleaned up after the test. */
function tmp(): string {
  const dir = makeTmpDir("sous-hash-");
  tmpDirs.push(dir);
  return dir.path;
}

/** Writes a file inside `root`, creating parent directories as needed. */
function write(root: string, relative: string, contents: string): void {
  const target = path.join(root, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, contents);
}

/**
 * Links a directory. The links in these tests are directory links made as
 * junctions: Windows lets anyone make a junction, where a file symlink needs a
 * privilege, and Node reports a junction as a symbolic link all the same.
 * Other platforms ignore the type and make an ordinary symlink.
 */
function linkDir(target: string, linkPath: string): void {
  fs.symlinkSync(target, linkPath, "junction");
}

afterEach(() => {
  while (tmpDirs.length > 0) tmpDirs.pop()!.cleanup();
});

describe("hashDirectory()", () => {
  /**
   * hashDirectory should return the canonical `sha256-<hex>` shape that
   * contentHashSchema validates.
   *
   * await hashDirectory(dirWithOneFile);
   * // -> "sha256-9f86d0...0f00a08"
   */
  it("should return sha256- followed by 64 lowercase hex characters", async () => {
    const dir = tmp();
    write(dir, "SKILL.md", "hello");

    const hash = await hashDirectory(dir);
    expect(hash).toMatch(/^sha256-[0-9a-f]{64}$/);
  });

  /**
   * hashDirectory should be order-independent: two trees holding the same files
   * with the same contents hash equal no matter which order the files were
   * created in.
   */
  it("should hash identical trees created in different orders equally", async () => {
    const first = tmp();
    write(first, "a.md", "alpha");
    write(first, "nested/b.md", "beta");
    write(first, "nested/deep/c.md", "gamma");

    const second = tmp();
    write(second, "nested/deep/c.md", "gamma");
    write(second, "nested/b.md", "beta");
    write(second, "a.md", "alpha");

    expect(await hashDirectory(first)).toBe(await hashDirectory(second));
  });

  /**
   * The hash of a known tree is pinned, so a change to how files are recorded
   * (path, length, bytes, each followed by a NUL, in bytewise path order)
   * can never go unnoticed: every published hash depends on it.
   *
   * await hashDirectory(treeOf({ "a.md": "alpha", "nested/b.md": "beta", "nested/deep/c.md": "gamma" }));
   * // -> "sha256-d3ab8b74499256aaa4426d06297ba81242ccd1cea8180778b2968515b84fc441"
   */
  it("should give the pinned hash of a known tree", async () => {
    const dir = tmp();
    write(dir, "nested/deep/c.md", "gamma");
    write(dir, "a.md", "alpha");
    write(dir, "nested/b.md", "beta");

    expect(await hashDirectory(dir)).toBe("sha256-d3ab8b74499256aaa4426d06297ba81242ccd1cea8180778b2968515b84fc441");
    expect(hashDirectorySync(dir)).toBe("sha256-d3ab8b74499256aaa4426d06297ba81242ccd1cea8180778b2968515b84fc441");
  });

  /**
   * hashDirectory should change when a single byte of a file changes.
   */
  it("should change when a file's contents change by one byte", async () => {
    const dir = tmp();
    write(dir, "a.md", "alpha");
    const before = await hashDirectory(dir);

    write(dir, "a.md", "alphb");
    expect(await hashDirectory(dir)).not.toBe(before);
  });

  /**
   * hashDirectory should change when a file is renamed, because the relative
   * path is part of the hashed stream.
   */
  it("should change when a file is renamed", async () => {
    const dir = tmp();
    write(dir, "a.md", "alpha");
    const before = await hashDirectory(dir);

    fs.renameSync(path.join(dir, "a.md"), path.join(dir, "b.md"));
    expect(await hashDirectory(dir)).not.toBe(before);
  });

  /**
   * hashDirectory should change when a file moves to another directory, even
   * with its name and contents unchanged.
   */
  it("should change when a file moves to a different directory", async () => {
    const dir = tmp();
    write(dir, "a.md", "alpha");
    const before = await hashDirectory(dir);

    fs.mkdirSync(path.join(dir, "nested"));
    fs.renameSync(path.join(dir, "a.md"), path.join(dir, "nested", "a.md"));
    expect(await hashDirectory(dir)).not.toBe(before);
  });

  /**
   * hashDirectory should distinguish trees whose concatenated bytes are the
   * same but whose file boundaries differ, because each record carries an
   * explicit byte length.
   */
  it("should distinguish differently split files with the same total bytes", async () => {
    const first = tmp();
    write(first, "a.md", "onetwo");
    write(first, "b.md", "");

    const second = tmp();
    write(second, "a.md", "one");
    write(second, "b.md", "two");

    expect(await hashDirectory(first)).not.toBe(await hashDirectory(second));
  });

  /**
   * hashDirectory should ignore the store's own `.sous.entry.json` marker, so
   * writing the marker (or touching its last-access time) never invalidates the
   * entry it describes.
   */
  it("should ignore the store entry marker", async () => {
    const dir = tmp();
    write(dir, "a.md", "alpha");
    const before = await hashDirectory(dir);

    write(dir, ".sous.entry.json", '{"formatVersion":1}');
    expect(await hashDirectory(dir)).toBe(before);
  });

  /**
   * hashDirectory should ignore `.git`, so a hashed working copy matches the
   * same files fetched without history.
   */
  it("should ignore a .git directory", async () => {
    const dir = tmp();
    write(dir, "a.md", "alpha");
    const before = await hashDirectory(dir);

    write(dir, ".git/HEAD", "ref: refs/heads/main\n");
    write(dir, ".git/objects/ab/cdef", "binary-ish");
    expect(await hashDirectory(dir)).toBe(before);
  });

  /**
   * hashDirectory should ignore empty directories, which carry no content a
   * recipe can use and do not survive every transport.
   */
  it("should ignore empty directories", async () => {
    const dir = tmp();
    write(dir, "a.md", "alpha");
    const before = await hashDirectory(dir);

    fs.mkdirSync(path.join(dir, "empty", "deeper"), { recursive: true });
    expect(await hashDirectory(dir)).toBe(before);
  });

  /**
   * A hash has to mean the same thing on the publisher's machine and the
   * consumer's. A symlink points at bytes the repository does not own, so
   * following it made the hash depend on whatever happened to be at the target;
   * the same published version then hashed differently on two machines and
   * failed its own pin on every install. Links contribute nothing at all.
   *
   * // a tree with alias -> docs, and the same tree without the link
   * hashDirectory(withLink) === hashDirectory(withoutLink);  // -> true
   */
  it("should hash a tree containing a symlink the same as one without it", async () => {
    const dir = tmp();
    write(dir, "docs/a.md", "alpha");
    linkDir(path.join(dir, "docs"), path.join(dir, "alias"));

    const plain = tmp();
    write(plain, "docs/a.md", "alpha");

    expect(await hashDirectory(dir)).toBe(await hashDirectory(plain));
  });

  /**
   * The whole point of skipping links is that the target's presence cannot
   * change the answer, so a tree hashes the same on a machine where the target
   * is missing as on one where it is there.
   *
   * // link -> /usr/share/doc/x, present on one machine and not the other
   * hashDirectory(present) === hashDirectory(dangling);  // -> true
   */
  it("should hash a tree containing a symlink the same on a machine where the target is missing", async () => {
    const target = tmp();
    write(target, "outside.md", "bytes this repository does not own");

    const present = tmp();
    write(present, "a.md", "alpha");
    linkDir(target, path.join(present, "link"));

    const dangling = tmp();
    write(dangling, "a.md", "alpha");
    linkDir(path.join(dangling, "nothing-is-here"), path.join(dangling, "link"));

    expect(await hashDirectory(present)).toBe(await hashDirectory(dangling));
  });

  /**
   * A linked DIRECTORY is skipped whole, so nothing under it is walked either.
   *
   * // linkedDir -> a directory full of files outside the recipe
   * hashDirectory(withLinkedDir) === hashDirectory(withoutIt);  // -> true
   */
  it("should not walk into a linked directory", async () => {
    const outside = tmp();
    write(outside, "deep/other.md", "not ours");

    const dir = tmp();
    write(dir, "a.md", "alpha");
    linkDir(outside, path.join(dir, "linked"));

    const plain = tmp();
    write(plain, "a.md", "alpha");

    expect(await hashDirectory(dir)).toBe(await hashDirectory(plain));
  });

  /**
   * hashDirectory should return a stable hash for an empty directory: the hash
   * of an empty stream.
   */
  it("should hash an empty directory without failing", async () => {
    expect(await hashDirectory(tmp())).toBe(await hashDirectory(tmp()));
  });
});

describe("hashesEqual()", () => {
  /**
   * hashesEqual should be true only for identical canonical hashes.
   *
   * hashesEqual("sha256-aa", "sha256-aa"); // -> true
   * hashesEqual("sha256-aa", "sha256-bb"); // -> false
   */
  it("should compare two content hashes exactly", () => {
    expect(hashesEqual("sha256-aa", "sha256-aa")).toBe(true);
    expect(hashesEqual("sha256-aa", "sha256-bb")).toBe(false);
  });
});

describe("hashesEqual() case and isContentHash()", () => {
  /**
   * Two hashes that differ only in letter case are the same hash.
   *
   * hashesEqual("sha256-AA", "sha256-aa"); // -> true
   */
  it("should ignore case when comparing", () => {
    expect(hashesEqual("sha256-AA", "sha256-aa")).toBe(true);
  });

  /**
   * Only `sha256-` and 64 lowercase hexadecimal characters is a content hash.
   */
  it("should tell a well-formed content hash from other text", () => {
    expect(isContentHash(`sha256-${"a".repeat(64)}`)).toBe(true);
    expect(isContentHash(`sha256-${"A".repeat(64)}`)).toBe(false);
    expect(isContentHash("sha256-aa")).toBe(false);
    expect(isContentHash("md5-abc")).toBe(false);
  });

  /** The service object carries the same functions. */
  it("should expose the functions as the formats.recipe-hash service", () => {
    expect(recipeHash.hashDirectory).toBe(hashDirectory);
    expect(recipeHash.hashDirectorySync).toBe(hashDirectorySync);
    expect(recipeHash.hashFiles).toBe(hashFiles);
    expect(recipeHash.equal).toBe(hashesEqual);
    expect(recipeHash.isHash).toBe(isContentHash);
  });
});

describe("hashDirectorySync()", () => {
  /**
   * hashDirectorySync should compute exactly the hash hashDirectory computes,
   * skipping `.git` the same way, so a synchronous caller and an asynchronous
   * one can never disagree about a recipe folder.
   *
   * hashDirectorySync(dir) === (await hashDirectory(dir))
   * // -> true
   */
  it("should equal the asynchronous hash of the same tree", async () => {
    const dir = tmp();
    write(dir, "SKILL.md", "hello");
    write(dir, "nested/deep/notes.md", "world");
    write(dir, ".git/HEAD", "ref: refs/heads/main");

    expect(hashDirectorySync(dir)).toBe(await hashDirectory(dir));
  });
});

describe("hashFiles()", () => {
  /**
   * The hash of a list of files, each under the path it is given, equals the
   * hash of a folder holding exactly those files at those paths, whatever
   * folders the files really live in.
   *
   * await hashFiles([{ path: "docs/a.md", file: "/elsewhere/a.md" }]);
   * // -> await hashDirectory(folderHolding({ "docs/a.md": <the same bytes> }))
   */
  it("should equal hashDirectory of a folder holding the same files at the same paths", async () => {
    const scattered = tmp();
    write(scattered, "one/x.txt", "alpha");
    write(scattered, "two/y.txt", "beta");
    write(scattered, "three.txt", "gamma");

    const folder = tmp();
    write(folder, "docs/guides/install.md", "alpha");
    write(folder, "docs/a.md", "beta");
    write(folder, "README.md", "gamma");

    const hash = await hashFiles([
      { path: "docs/guides/install.md", file: path.join(scattered, "one/x.txt") },
      { path: "README.md", file: path.join(scattered, "three.txt") },
      { path: "docs/a.md", file: path.join(scattered, "two/y.txt") },
    ]);

    expect(hash).toBe(await hashDirectory(folder));
  });

  /**
   * The order the files are given in never matters: they are recorded in
   * bytewise order of their paths, as hashDirectory records them.
   */
  it("should not depend on the order the files are given in", async () => {
    const dir = tmp();
    write(dir, "B.md", "b");
    write(dir, "a.md", "a");
    write(dir, "a/b.md", "ab");
    const files = ["B.md", "a.md", "a/b.md"].map((relative) => ({ path: relative, file: path.join(dir, relative) }));

    expect(await hashFiles(files)).toBe(await hashFiles([...files].reverse()));
    expect(await hashFiles(files)).toBe(await hashDirectory(dir));
  });

  /**
   * The pinned tree hashes to the same value given as a list of files.
   */
  it("should give the pinned hash of the known tree", async () => {
    const dir = tmp();
    write(dir, "a.md", "alpha");
    write(dir, "nested/b.md", "beta");
    write(dir, "nested/deep/c.md", "gamma");
    const files = ["a.md", "nested/b.md", "nested/deep/c.md"].map((relative) => ({ path: relative, file: path.join(dir, relative) }));

    expect(await hashFiles(files)).toBe("sha256-d3ab8b74499256aaa4426d06297ba81242ccd1cea8180778b2968515b84fc441");
  });

  /**
   * The path a file is given decides its record, not where it lies: the
   * same file under two different paths hashes differently.
   */
  it("should record each file under the path it is given", async () => {
    const dir = tmp();
    write(dir, "a.md", "alpha");
    const file = path.join(dir, "a.md");

    expect(await hashFiles([{ path: "docs/a.md", file }])).not.toBe(await hashFiles([{ path: "a.md", file }]));
  });

  /**
   * No files hash the same as an empty folder.
   *
   * await hashFiles([]);  // -> await hashDirectory(emptyFolder)
   */
  it("should hash no files the same as an empty folder", async () => {
    expect(await hashFiles([])).toBe(await hashDirectory(tmp()));
  });

  /**
   * Two files given the same path are refused, naming the path: a folder can
   * never hold both.
   */
  it("should refuse two files given the same path", async () => {
    const dir = tmp();
    write(dir, "a.md", "alpha");
    write(dir, "b.md", "beta");

    await expect(
      hashFiles([
        { path: "docs/x.md", file: path.join(dir, "a.md") },
        { path: "docs/x.md", file: path.join(dir, "b.md") },
      ])
    ).rejects.toThrow("The path 'docs/x.md' is given to the content hash twice.");
  });
});
