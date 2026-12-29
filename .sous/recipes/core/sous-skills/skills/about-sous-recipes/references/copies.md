# Copies: Files From Elsewhere in the Repository

`copies` is a top-level key of `sous.recipe.yaml` that brings files from outside the recipe's folder, anywhere
in the same repository, into the recipe. Use it to ship a project's docs inside a skill, or to share one partial
among several recipes, without a second copy kept by hand. It needs Sous 1.8.0 or later. The page for people is
https://sous.io/markdown/#/repositories-authoring?id=copy-files-from-elsewhere-in-the-repository.

## A Complete Example

A repository with `docs/` at its root and a recipe at `recipes/widget/api-docs/`:

```yaml
formatVersion: 1
namespace: widget
name: api-docs
version: 1.0.0
requires:
  sous: ">=1.8.0"
copies:
  - include:
      - docs/**/*.md
    exclude:
      - docs/adrs/**
    destination: skills/about-widget-api/references/project-docs
    verbatim: true
contents:
  - kind: skills
    include:
      - skills/**/*
```

`docs/guides/install.md` lands in the recipe at `skills/about-widget-api/references/project-docs/guides/install.md`,
and the `skills` group publishes it with the skill. ALWAYS write `copies` above `contents` in an example or a
manifest: the order means nothing to sous, but it reads as what happens (copy, then publish).

## The Fields of One Copy

- `include` (`string[]`, required, at least one): globs naming the files. They match dot files and dot folders
  like any other name.
- `exclude` (`string[] = []`): globs the copy leaves out. An excluded file is never copied, hashed, downloaded or
  cached.
- `relativeTo` (`"repo" | "recipe" = "repo"`): where the patterns start. `repo` is the repository's root (the
  folder holding `sous.repo.yaml`; for a project's own recipe, the project root), and a pattern MUST NOT start
  with `..` there. `recipe` is the recipe's own folder; a pattern may start with `..` segments
  (`../../docs/**/*.md`), only at the start, and never above the repository's root.
- `destination` (`string`, required): the folder inside the recipe the files land in. A plain relative path: no
  glob characters, no `.` or `..` segment, no leading or trailing slash.
- `verbatim` (`boolean = false`): `false` treats the files as the recipe's own (a `.tpl.` file is rendered and
  loses `.tpl.`; any other text file is read for include lines). `true` writes each byte for byte under its own
  name, `.tpl.` kept, never read for includes. Use `true` for docs, which may hold `{{`, `@` lines or `.tpl.`
  names of their own. A template that includes a `verbatim: true` file gets its text as written, frontmatter
  included.
- `modifyPath` (optional): changes where each file lands; below.

## Where a File Lands

Without `modifyPath`: the file's path below the fixed part of the first `include` pattern that matches it
(`docs/**/*.md` keeps `guides/install.md` of `docs/guides/install.md`; `**/*.md` keeps the whole path; a pattern
with no wildcard keeps the file's name), under `destination`.

With `modifyPath`, that rule is replaced: it is applied to the file's WHOLE path from where the patterns start,
and the result goes under `destination`. For `relativeTo: recipe` that path starts with the `..` segments
(`../../docs/guides/install.md`), so a string to remove is `../../docs/`. Each example below has
`include: [docs/**/*.md]` and `destination: references`:

| `modifyPath` | `docs/guides/install-draft.md` lands at |
|---|---|
| `docs/` (a string: removed from the start only) | `references/guides/install-draft.md` |
| `/-draft/g` (a regular expression between slashes, JavaScript syntax; its match removed, every match with `g`) | `references/docs/guides/install.md` |
| `{ find: '/^docs\/(\w+)\//', replace: "$1-" }` (`find` a string or a regular expression, `replace` `string = ""`, captured groups allowed) | `references/guides-install-draft.md` |
| `[docs/, { find: '/-draft(\.md)$/', replace: "$1" }]` (a list, applied in order) | `references/guides/install.md` |

Write a regular expression in single quotes in YAML. A result that is empty, absolute, holds a backslash
or a NUL, or holds an empty, `.` or `..` segment is refused, naming the file. A copied file whose own name
holds a backslash is refused too (Windows reads it as a separator).

## Rules

- **`contents` decides what subscribers receive.** A copied file reaches a project only when a `contents` group
  matches its landing path, as that group's kind. One no group matches is still fetched, and the recipe's
  templates can include it by its landing path (`@~<namespace>/<recipe>/<landing path>`, or relative). To share
  a partial, copy it to `_partials/` and leave `_partials/` out of `contents`:

  ```yaml
  copies:
    - include:
        - shared/partials/review-rules.md
      destination: _partials
  contents:
    - kind: skills
      include:
        - skills/**/*
  ```

  ```markdown
  @~review/checklist/_partials/review-rules.md
  ```

- **Every kind takes copied files.** A copied file can be a skill file, a memory, a `config` layer, a Claude Code
  agent or plugin file, and a `$file` in the recipe's `contents` or `edits` can name one by its landing path.
- **It can never be a handler or the plugin bundle.** `handlers` and `plugin` are looked up in the recipe's own
  folder only.
- **Only files git tracks are copied.** An untracked or ignored file is never shipped (a working copy that is
  not a git checkout takes every file on disk). `.git` folders and the repository's `sous.index.json` are never
  copied.
- **A copied file wins over the recipe's own file** at the same path; a later copy wins over an earlier one. To
  keep the recipe's own file, add its path to the copy's `exclude`. `sous repo release --check` lists each such
  path, and a build from a working copy (the project's own recipe, or a linked one) warns about it; a
  subscriber's build of an installed recipe does not.
- **A copy's `exclude` keeps a file out of the recipe entirely.** A `contents` group's `exclude` only keeps a file
  from being installed; it stays includable.
- **Plain values only.** An expression (`$if`, `$expr`, `$file`) anywhere in `copies` refuses the whole manifest.
  Any other mistake in one copy leaves that copy out alone, with the reason, and `--check` fails on it.
- **A copy stays inside its repository.** A pattern climbing above the root, a matched file whose real path is
  outside the repository, a symbolic link among the matched files and a file reached through a linked folder
  are all refused, at release and at build, naming the recipe and the path. Name the real files instead.
- **An edit to a copied file changes the recipe**, so it needs a version raise ("Raising the Version" in the
  skill). One docs folder copied by three recipes means all three are raised; `sous repo release --bump patch`
  raises each changed one. A release also refuses to run while a copied file has uncommitted changes.
- **Older Sous versions build the recipe without the copied files.** Sous 1.2.0 to 1.7.1 drop `copies`
  silently. Set `requires.sous: ">=1.8.0"` when the recipe needs them: Sous 1.7.1 then takes the newest version it
  can use instead; Sous 1.2.0 to 1.7.0 ignore `requires` and still build without them. A sous older than 1.2.0
  refuses the manifest.

## Telling the Agent the Docs Are There

A skill MUST say where its copied reference files are and when to read them. In the skill's `SKILL.tpl.md`,
`{{ sousOutputDir }}` is the folder the compiled `SKILL.md` is written to:

```markdown
The Widget API's own documentation is in `{{ sousOutputDir }}/references/project-docs/`, one file per
page of the project's `docs/` folder. Read `guides/install.md` there before changing the installer.
Links inside those files point at the project's repository layout, so a link to a file outside `docs/`
may not resolve here; search the folder for the page instead.
```

A link inside a copied doc works only when its target was copied too, at the same relative place.

## What `sous repo release --check` Lists

For each recipe with copies, on stdout (and as `copies` in `--json`): each copy's files with count, total size
and landing path; every path where two files land; copied files no `contents` group publishes (a listing, not a
problem); and a note when `requires.sous` admits a Sous before 1.8.0. From a release test:

```text
The copy copies[0] of core/example ships 1 file (8 bytes) into skills/example/references:
- docs/guides/usage.md, landing at skills/example/references/guides/usage.md

In core/example, two files land at the same path. The file that replaces the other is the one shipped:
- In the recipe core/example, two copied files land at 'skills/example/references/install.md': 'notes/install.md' (copies[1]) replaces 'docs/install.md' (copies[0]).

No contents entry of core/example publishes these copied files. They are still fetched with the recipe, and its templates can include them:
- copies[2]: partials/install.md (its only file)

core/example uses 'copies', and its requires.sous does not limit it to Sous 1.8.0 or later. Sous versions before 1.8.0 drop 'copies' and build this recipe without the copied files. If the recipe needs them, require Sous 1.8.0 in its manifest with requires: { sous: ">=1.8.0" }.
```

Read it as: the first block is what subscribers will get from each copy (check the landing paths); the second
means a file is shadowed (exclude the loser if that is wrong); the third is fine for partials, and a mistake for
anything meant to be installed (widen `contents`); the note means older subscribers build without the files
(add `requires.sous` if they need them); it is the only message about older Sous versions, and a `requires.sous`
admitting only 1.8.0 or later removes it. `The copy copies[0] of core/example ships no files into references: its
patterns match no file git tracks.` means the patterns are wrong, or the files are not committed;
`... ships no files into references: a later copy replaces every file it matches, as listed below.` means every
file it matches is shadowed by a later copy (see the second block).

Without a version raise, `--check` refuses a published version whose copied files changed
(`... a file its copies bring in from elsewhere in this repository has changed since.`), and `--ci` or
`--no-bump` refuses it with `... this recipe's files, or the files its copies bring in from elsewhere in this
repository, have changed since it.`

A release records the copies' patterns (relative to the repository's root) and a hash of the copied files in
the version's index entry, and a `Sous-Copies-Hash:` line in its tag; a subscriber downloads exactly those files
from that tag. In a tags-only repository (`index: tags`), a version whose tag has no `Sous-Copies-Hash:` line
(a tag made by hand, or by Sous 1.7.x) gets its copies hashed from a checkout of the tag, so it still builds
with its copied files, on a fresh clone's first build too. The fields are in `repository-files.md` of
`about-sous-repos`.
