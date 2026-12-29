---
summary: A recipe manifest's new top-level `copies` list brings files from elsewhere in the recipe's repository into the recipe; an installed recipe gets them at fetch, from the same tag, checked against a second hash, so older versions of Sous build the recipe without them and nothing is duplicated in the repository.
related: ["0080"]
issues: [358]
packages: ["sous-plugin-recipes", "sous-plugin-formats", "sous-plugin-authoring", "sous-lib-repository-hosts"]
laws: ["L6"]
---

# ADR 0081: A recipe copies files from elsewhere in its repository, combined at fetch

The work was tracked in [gh-358](https://github.com/sous-io/sous/issues/358) ("A recipe can ship
files from elsewhere in its repository, such as the project's docs, inside a skill"). This record
was written alongside the implementation, which ships in Sous 1.8.0. How it works is in the recipe
authoring docs.

## Context

A recipe could publish only files inside its own folder, so a skill that wanted to carry the
project's `docs/` as reference files needed a second, hand-maintained copy. The maintainer set two
limits first:

> "we're going to rule 2 things out in this: 1) existing versions of Sous cannot break. 2) we're
> not duplicating the content within the repo"
>
>   -- **Luke Chavers** in an agent session (2026-12-19)

## Decision

1. **A new top-level manifest key, `copies`.** Each entry names files by `include` and `exclude`
   patterns and a `destination` folder inside the recipe.

   > "ok, copies, then"
   >
   >   -- **Luke Chavers** in an agent session (2026-12-28)

2. **A copy only places files; `contents` publishes them.** A copied file is an ordinary file of
   the recipe at its destination, and `contents` still decides what reaches a subscriber.

   > "in all examples we author, even though order does not, technically matter, we will place
   > `copies` above `contents` so that it's [more] obvious to the user that we copy, then include."
   >
   >   -- **Luke Chavers** in an agent session (2026-12-28)

3. **An installed recipe gets its copied files at fetch.** Release records the copies' patterns
   and a second hash on the index version entry (in the tag message for a tags-only repository);
   the fetch downloads those files from the same tag, checks them, and stores them as a separate
   store entry, `<version>+copies`. The recipe folder's own hash is unchanged. A project's own
   recipe and a linked recipe read the files from the working copy.

   > "My intuition tells me that the most versatile version of this is likely "combine at fetch"."
   >
   >   -- **Luke Chavers** in an agent session (2026-12-19)

   He chose the option "Combined at fetch" on 2026-12-28.

4. **`relativeTo`** (`"repo" | "recipe" = "repo"`) says where a copy's patterns start. He chose
   "Add `relativeTo`, defaulting to `repo`", from his own idea:

   > "what if kind:link has another property: `relativeTo` (or similar) that defaults to `repo` but
   > may also be `recipe`?"
   >
   >   -- **Luke Chavers** in an agent session (2026-12-19)

5. **`verbatim`** (`boolean = false`): copied files are processed like the recipe's own unless a
   copy sets it.

   > "o1, but verbatim defaults to false"
   >
   >   -- **Luke Chavers** in an agent session (2026-12-28)

6. **Two files at one path.**

   > "The copied file wins, and Sous reports it. etween two copies, the one listed later in copies
   > wins. sous repo release --check lists every such path with both sources."
   >
   >   -- **Luke Chavers** in an agent session (2026-12-28)

7. **`modifyPath`** rewrites each file's path: a string removed from the start, a regular
   expression removed, an object `{ find, replace }`, or an array of these applied in order.

   > "Suppose we add a propery: `modifyPath`. If given a string, that string is removed from the
   > start of the relative path of the file. If given a regex, that pattern is found, anywhere in the
   > relative path, and removed."
   >
   >   -- **Luke Chavers** in an agent session (2026-12-28)

8. **A copied file cannot be a handler or a plugin bundle**; those are looked up in the recipe's
   own folder only.

   > "ok, fine, we will live with this limitation, for now"
   >
   >   -- **Luke Chavers** in an agent session (2026-12-28)

9. **A path that leaves the repository is refused** at release and at build, through `..` or a
   symbolic link: a recipe must build the same from a working copy as installed, and a linked
   recipe written by someone else could otherwise read any file on the machine. It is an exception
   to L6 ("Sous never forbids something a user or a plugin may want to do, unless a law requires
   it"), recorded with its ruling in `docs/markdown/architecture/law-exceptions.md`.

10. **Each chosen with "o1", the recommended option:** a symbolic link among the matched files is
    refused, not followed; `requires.sous` stays the author's choice, and `sous repo release
    --check` prints a note for a recipe that uses `copies` without requiring Sous 1.8.0; `exclude`
    applies everywhere (an excluded file is not hashed, downloaded or cached); there is no size
    limit, and `--check` lists each copy's files, count and total size.

11. **Decided by the agent while planning** (Agent decision; the maintainer has not ruled on it):
    a copy takes only files git tracks; `copies` holds plain values, no expressions; offline, a
    cached `+copies` entry is accepted on its marker's hash; a version released by an older Sous
    builds without its copied files, with a warning; the index's `contents` summary does not count
    copied files.

## Rejected Alternatives

- **A new content kind, `link`.** Every released Sous, 1.7.1 included, fails the build on a
  `contents` kind no plugin registers (`unknownKindsError` in
  `packages/sous-plugin-recipes/src/part-a/manifests.ts`), so it would break older versions. A new
  top-level key is dropped whole by Sous 1.2.0 to 1.7.1, which then build the recipe without the
  copied files (ADR 0080).
- **A generated copy committed in the repository.** Ruled out as duplication.
- **Generating the files into the tag at release.** Release would create commits nobody wrote, and
  the tag's tree would hold each file at two paths.
- **One hash covering the recipe folder and the copied files.** Older versions hash the recipe
  folder alone and would refuse the recipe as damaged.
- **Storing the copied files inside the cached version folder.** An older Sous on the same machine
  re-hashes that folder and would find it changed.
- **A symbolic link as a second way to declare a copy.** On Windows, git can write a link as a
  small text file, which every released Sous would hash as an ordinary file; this was not tested.

## Consequences

- Sous 1.2.0 to 1.7.1 build a recipe that uses `copies` without the copied files, silently. An
  author who needs them everywhere sets `requires.sous`.
- An edit to only a copied file changes the recipe: release, the check on a submitted change and
  the check on recipes with `submissions.allowed: false` compare the copies hash too.
