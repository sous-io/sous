# The Files of a Recipe Repository

A recipe repository holds these kinds of file that sous reads:

- `sous.repo.yaml`, the **repo manifest**, written by hand, at the repository root or in its
  `.sous/` directory (the root's wins when both exist): the repository's optional suggested short
  name (the root folder's name when missing), an optional description, optional namespace
  descriptions, and `recipes`, the recipe folders or glob patterns it publishes (expanded the way a
  project expands `projectRecipes.paths`). A folder is a recipe because this list covers it; a new
  recipe folder no pattern matches MUST be added to the list, or it is not published. Only
  `recipes` is required, for the file and for a release. A pattern matching no recipe yet is a
  warning; a listed folder that is missing or holds no recipe is an error.
- `sous.recipe.yaml`, one **recipe manifest** in each recipe folder; YOU MUST load
  `about-sous-recipes` for it.
- `sous.namespace.yaml`, optional, in a folder above recipes: names the namespace of the recipes
  below it that name none, and may describe it. One namespace described in two places (here and
  `namespaces` in `sous.repo.yaml`, or two namespace files) stops a release, naming both.
- The **published data**: the catalog projects read, written only by `sous repo release`. NEVER
  edit it by hand. It lives where `index` in `sous.repo.yaml` says:
  - embedded, in a `published:` block at the end of `sous.repo.yaml`: the default for a repository
    that has published nothing (no `published:` block and no `sous.index.json` beside the
    manifest). A release then rewrites `sous.repo.yaml` whole, comments removed, hand-edited fields
    first, then a marker line, then `published:`;
  - a file: `sous.index.json` beside the manifest (an existing one keeps being used), or
    `index: <path>.json`, a path relative to the repository root;
  - the release tags alone: `index: tags`; no index is written.

## How a Project Reads a Repository

A project reads `sous.repo.yaml` first (the root's, then `.sous/`'s) and follows its `index`
setting: a `published` block or `index: embedded` holds the index in the manifest;
`index: <path>.json` names an index file; `index: tags` has projects build the index from the
release tags; with none of these, the index is the `sous.index.json` beside the manifest, and
without one nothing is published yet. A root `sous.index.json` is read only when there is no
manifest. `sous repo release` writes the published data in whichever of these forms the manifest
uses. The full rules, and what a tags-only repository costs to read:
https://sous.io/markdown/#/repositories-file-formats?id=how-a-project-reads-a-repository

## Formats

Manifests are YAML (`.yaml`, `.yml`) or JSON (`.json`, `.jsonc`, both allowing comments and
trailing commas), never JavaScript: sous reads them before anyone has trusted the repository, so
nothing in them may run. Every file sous reads (both manifests, the index, the lockfile) ignores a
key it does not know and reads the rest, warning only about a file the project wrote itself; a
file sous rewrites keeps such keys. `sous repo release` warns about each unknown key and
`--check` fails on it, so a typo is caught before it is published. Extension keys starting with
`x-` are ignored with no warning (sous 1.7.0 and earlier refuse an unknown key in the repo
manifest). Each format has its own `formatVersion`; a file in a newer one is refused, unchanged,
with a message naming `sous upgrade`. The full rules:
https://sous.io/markdown/#/repositories-file-formats?id=content-sous-does-not-know

A recipe folder MUST NOT contain a symbolic link; the release refuses one.

```yaml
formatVersion: 1
name: team-recipes
description: >-
  Review and release recipes for the Harbor Labs engineering team.
namespaces:
  review:
    description: Recipes about reviewing code.
recipes:
  - recipes/review/*
contribute: https://github.com/harbor-labs/team-recipes/blob/main/CONTRIBUTING.md
```

`contribute` is optional: a URL or a sentence saying how changes are sent, printed by
`sous repo submit` when the repository's host cannot open a proposal for the contributor.

`submissions` (in either manifest) is described in
[proposing-and-editing.md](proposing-and-editing.md); `retired` in "Retiring or Moving a Recipe"
below.

## Versions, Tags and the Index

A recipe's version lives in its manifest, which is the source of truth. A version is **published**
once a git tag shaped `namespace/recipe@version` exists for it (for example
`review/checklist@1.2.0`). The index records, for each published version:

- its content hash;
- its tag, an annotated tag whose message carries the same hash as a `Sous-Hash: sha256-...` line;
- for a recipe whose manifest has `copies`, its `copies`: `hash`, a content hash of the copied
  files at their repository paths (also in the tag message as `Sous-Copies-Hash: sha256-...`), and
  `sources`, each copy's `include` and `exclude` patterns relative to the repository's root, in
  manifest order. The version's own hash stays the hash of its folder alone, and a subscriber
  downloads exactly these files at the tag and checks them against `copies.hash`;
- the range each of its dependencies may take (the declared range, or `^<version at release>` for
  a sibling named with no range), each with the manifest entry that brought it in and whether it
  is a co-subscription or a build dependency;
- its `recommends` list, settled the same way, each `reason` included;
- the variable definitions it publishes;
- its manifest's `requires` (`sous`, `plugins`; left out when the manifest requires nothing) and,
  when above 1, its `manifestFormatVersion`, so a subscriber's sous skips a version it cannot use
  without downloading it;
- from sous 1.6.0, its `contents`: each skill, memory, prompt or config file it installs, with a
  hash per item (from the recipe's own folder; copied files are not counted). This is how a project lists what a recipe installs and asks, and says what an
  update adds, changes and removes, before fetching it. A version published before 1.6.0 has no
  `contents` and never gains them, so an update to or from it says the contents summary is not
  available.

For the length of one release commit the index also records the version each manifest declares,
whose tag that release cuts next. A published version never changes: new files need a new version,
and a release refuses to publish different content under a version already tagged, copied files
included. A lost index is
rebuilt from the tags.

## Retiring or Moving a Recipe

A recipe is **retired** when its folder and its line under `recipes` are removed from
`sous.repo.yaml`. Its tags MUST stay: the next release keeps every version it published in the
index, under `retired`, so projects whose lockfile pins it keep building on a fresh clone. To offer
subscribers something else, name replacements in `sous.repo.yaml`:

```yaml
retired:
  review/checklist:
    replacements:
      - review/checklist-v2                       # a recipe this repository publishes
      - github://harbor-labs/shared/review/lint   # a recipe in another repository
```

Zero or more replacements, each a recipe ref as `depends` takes one. A recipe that **moved** to
another repository is retired here, naming its new home as a replacement. A `retired` entry for a
recipe still listed under `recipes` is a release error. Subscribers' builds warn about the retired
recipe, name the replacements and, in a terminal, offer to swap the subscription. The next release
writes the retirement into the published data, even one that publishes no new version.
