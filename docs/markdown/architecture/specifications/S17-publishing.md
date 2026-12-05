# S17: Publishing

**Status:** Accepted on 2026-12-03, from Luke's rulings quoted below. From now on, a change to this
specification is recorded under "Changes".

**Serves:** G3 (versatility, always: any project can publish recipes, and chooses where the published data
lives), G9 (very fast: reading a repository costs one small read, or one tag listing and only the manifests
not seen before), G10 (config as desired state: the project's own manifest enters the config).

**Trades:** G3 against G9. A repository that publishes through its tags alone costs a client more on its
first read than one file does. It is kept because a project with its own release pipeline then needs no
commit from sous at all; the cost is held down by reading each tag once, forever.

**Related:** S2 (the built-in entries), S3 (the core recipe), S12 (manifests as config).

**Shaped by:** L1 (one owner for where the published data is: `formats.repo-location`), L5 (reading a
repository by its tags has a budget), L8 (the project's own `sous.repo.yaml` and `sous.namespace.yaml` enter
the config through the `recipes.project` contributor; copies at old tags and in other repositories are read
as published data, as an index is).

## What This Specifies

How a repository publishes recipes: the manifest that says what it publishes, the three places the
published data may live, what `sous repo release` writes for each and when it commits, the tags it cuts, and
how a client reads a repository.

## The Manifest

`sous.repo.yaml` (or `sous.repo.json`) is what makes a repository publish recipes. A recipe is published
only when the manifest lists it.

> "I think we keep `sous.repo.yaml` as required, though. I think this is the thing necessary to declare
> project recipes as "published". If one does not exist, `sous repo release` could offer to create one."
>
>   -- **Luke Chavers** in an agent session (2026-12-01)

- It sits at the repository root or in `.sous/`. Both readers, the release and the client, look at the root
  first, then in `.sous/`; when both hold one, the root's is used.
- Only `recipes` is required: one or more recipe folders or glob patterns, relative to the repository
  root. Every other field (`name`, `description`, `contribute`, `submissions`, `index`, `namespaces`,
  `retired`) is optional. A recipe's namespace, when its own manifest names none, is worked out by the finder
  (`recipes.finder`, S6); `namespaces` only adds descriptions.
- When sous writes the file it writes it whole: first the line
  `# Note: Comments are systematically removed from this file.`, then the hand-edited fields in the order
  above (after `formatVersion`), then the line
  `# Everything below is written by Sous when it publishes recipes. Do not edit it by hand.` and the
  `published:` block, when there is one.

```yaml
# Note: Comments are systematically removed from this file.
name: team-recipes
recipes:
  - recipes/*
# Everything below is written by Sous when it publishes recipes. Do not edit it by hand.
published:
  generatedAt: "2026-12-03T10:00:00.000Z"
  generator: 1.2.0
  namespaces:
    review: {}
  recipes:
    review/checklist:
      path: recipes/checklist
      versions:
        1.2.1:
          hash: sha256-3f0c...
          prerelease: false
          tag: review/checklist@1.2.1
```

## Where the Published Data Lives

The published data is what a client needs to resolve and download a recipe: each version, its content
hash, its tag, its folder, its dependencies and its questions, the namespaces, and the retired recipes. It
is the same data in every form.

> "Could those files be combined? i.e. `sous.repo.yaml` can either: a) stay as is, `sous.index.json` is
> looked for in the root. b) sous.repo.yaml points to a non-default location for `sous.index.json` or
> explicitly calls out that clients should use the tags approach c) sous.repo.yaml embeds all of the same
> data as sous.index.json [...]"
>
>   -- **Luke Chavers** in an agent session (2026-12-01)

> "`index: embedded` should be allowed, but not required."
>
>   -- **Luke Chavers** in an agent session (2026-12-03)

The manifest's `index` setting and what sits beside it decide the form, first match wins:

| The manifest says | The published data is | Form |
|---|---|---|
| `index: tags` | the repository's annotated tags, and the manifests at those tags | tags only |
| `index: <path>.json` | that file, relative to the repository root | a separate file |
| `index: embedded`, or a `published:` block | the `published:` block of the manifest itself | embedded |
| nothing, and a `sous.index.json` beside the manifest | that file | a separate file |
| nothing, and no `sous.index.json` | nothing yet; the first release embeds it | embedded |

Embedded is the default for a new repository. A `published:` block beside `index: tags` or `index: <path>`
is an error. `formats.repo-location` (`publishedData`) is the one owner of this table.

## What a Release Writes

`sous repo release` publishes every new version: it validates, raises versions, writes the published data,
commits, and cuts one annotated tag per new version, dependencies first. What it writes, and whether it
commits, depends on the form:

- **Embedded:** it rewrites `sous.repo.yaml` whole, as "The Manifest" shows, and commits it with the recipe
  manifests it changed.
- **A separate file:** it rewrites the JSON file, and commits it with the recipe manifests it changed.
- **Tags only:** it writes no published data. Run on a machine, it commits only the recipe files it changes
  (a raised version, a first `1.0.0`, a `sous.namespace.yaml`, a new `sous.repo.yaml`) before tagging. Under
  `--ci` it changes no file and makes no commit; it only creates the tags, and pushes them with `--push`.

Rules for every form:

1. `version` is optional in a recipe manifest until the recipe is published; the first release writes
   `1.0.0`.
2. A release with no new version still rewrites and commits the published data when it changed, so a
   retirement or a new replacement is published without a version.
3. When `sous.repo.yaml` is missing, the release offers to create it; `--create-manifest` answers yes.
4. When a published recipe depends on one that is not published, the release asks whether to publish that one
   too (`--publish-dependencies` answers yes), refuses without a terminal, and `--check` reports it.
5. Under `--ci` (a merge's pipeline) it raises no version and asks nothing; for embedded and file forms it
   commits the published data only when it changed.
6. A project with its own release pipeline adds one step to it: `sous repo release --ci --push`.
7. Each new version's entry records `contents`: one item per skill, memory, prompt, config file or kind a
   plugin adds that its `contents` groups match (every branch of an expression), each with its kind, its
   name and a hash over its files (each file's path inside the item and its git object id). A published
   version's entry is frozen, so a version published before `contents` existed never gains it. Consumers
   compare two versions' items to say what an update adds, updates and removes before fetching anything;
   a version without `contents` is reported as "the contents summary is not available". The first release
   that records `contents` in a repository warns that only sous 1.6.0 or later reads it.

   > "#108 is in this session, in full: summaries of variables and dependencies from the index now, and a
   > release records each version's contents (skills, memories, other files) so content changes show for
   > versions released after that; older versions say the contents summary is not available."
   >
   >   -- **Luke Chavers** in an agent session (2026-12-05)

## Tags

Each published version is one annotated tag, `<namespace>/<recipe>@<version>` (`review/checklist@1.2.1`),
on the commit it was published from. Its message carries one line with the version's content hash:

```text
Release review/checklist@1.2.1

Sous-Hash: sha256-3f0c...
```

A published tag never moves. `formats.tags` owns the tag names and the `Sous-Hash` line.

## How a Client Reads a Repository

1. Read `sous.repo.yaml` at the root of the repository's default branch, then in `.sous/`, and follow it to
   the published data as the table above says.
2. Only when neither manifest exists, read a root `sous.index.json`.

> "why wouldnt clients try `sous.repo.yaml` first?"
>
>   -- **Luke Chavers** in an agent session (2026-12-02)

For tags only, the client builds the same published data a release would write, with the same code
(`recipes.published`):

- one `git ls-remote --tags` lists every tag;
- a cache per repository under `$SOUS_HOME/cache/_tags/` keeps each tag's entry forever, keyed by the tag and
  checked against the object it points at, so each version's manifest is read once;
- the manifests of tags not seen before arrive in one blobless fetch (commits and trees, then only the
  manifest files);
- a version's hash is its tag's `Sous-Hash` line; a tag made by hand without one has its recipe folder
  downloaded and hashed once, and the hash is cached;
- a version's `contents` is worked out from the listing of its tag's tree (object ids, no file contents),
  for every version, old ones included, and cached with the tag's entry.

Budget (L5): 50 recipes and 500 tags load in under 10 seconds cold and under 2 seconds from the cache. If a
test shows the budget cannot be met, the client reads only the versions it needs instead of every one.

## The Built-in Repositories

Both built-in repositories (S2) publish this way:

- `the-pantry` (`https://github.com/sous-io/the-pantry`), the official recipe repository: embedded.
- `sous` (`https://github.com/sous-io/sous`), this repository, which publishes only `core/sous-skills`:
  tags only. Its manifest is `.sous/sous.repo.yaml`, and the release workflow's last job (`publish.yml`)
  runs `sous repo release --ci --push` after the package reaches npm, pushing `core/sous-skills@<version>`
  with the workflow's own token (S3, "The core recipe").

## Changes

### 2026-12-05: Each version records its contents

Rule 7 of "What a Release Writes" and the last item of the tags-only reading are new, from Luke's ruling
quoted under rule 7. The item names, the hash over git object ids, and the warning given once per repository
are agent decisions the ruling left open.

### 2026-12-03: Written

New, from Luke's rulings of 2026-12-01 to 2026-12-03 quoted above, and these: the setting is `index:` and
embedded data goes under `published:`; tags only commits only recipe file changes, and nothing under `--ci`;
each tag carries a `Sous-Hash` line; every version's manifest is read once and cached forever, with the
budget above. The reading of only needed versions, if the budget fails, is Luke's fallback, approved with the
budget.
