---
summary: A repository's published data lives in the manifest, in a separate index file, or only in its tags; clients read the manifest sous.repo.yaml first and follow it, and release writes the published data where the manifest keeps it.
related: ["0045"]
issues: [207]
packages: ["sous-plugin-formats", "sous-plugin-recipes"]
---

# ADR 0062: A repository's published data lives in one of three forms, read from its manifest first

The work was tracked in [#207](https://github.com/sous-io/sous/issues/207) (The sous repository publishes its
own recipes, and any project can easily be a recipe repository).

## Context

Published data is what a client needs to resolve and download a recipe: each version, its content hash, its
tag, its folder, its dependencies and questions, the namespaces and the retired recipes. It lived only in a
`sous.index.json` beside the manifest. A project with its own release pipeline had to commit that file, and a
client could not tell where a repository kept it. Luke asked:

> "Could those files be combined? i.e. `sous.repo.yaml` can either: a) stay as is, `sous.index.json` is
> looked for in the root. b) sous.repo.yaml points to a non-default location for `sous.index.json` or
> explicitly calls out that clients should use the tags approach c) sous.repo.yaml embeds all of the same
> data as sous.index.json [...]"
>
>   -- **Luke Chavers** in an agent session (2026-12-01)

## Decision

1. **The manifest `sous.repo.yaml` (or `.json`) is what makes a repository publish recipes,** and it stays
   required:

   > "I think we keep `sous.repo.yaml` as required, though. I think this is the thing necessary to declare
   > project recipes as "published". If one does not exist, `sous repo release` could offer to create one."
   >
   >   -- **Luke Chavers** in an agent session (2026-12-01)

2. **The published data lives in one of three forms,** chosen by the manifest's `index` setting, first match
   wins:
   - `index: tags`: the repository's annotated tags and the manifests at those tags.
   - `index: <path>.json`: a separate file at that path.
   - `index: embedded`, or a `published:` block: the manifest itself, under `published:`.
   - With no setting, a `sous.index.json` beside the manifest is used; with none, the first release embeds.

   Embedded is the default for a new repository, and is allowed but not required:

   > "`index: embedded` should be allowed, but not required."
   >
   >   -- **Luke Chavers** in an agent session (2026-12-03)

   A `published:` block beside `index: tags` or `index: <path>` is an error.
3. **The setting is named `index`, and embedded data goes under `published:`.** (Agent decision, which the
   user may overrule.)
4. **Clients read the manifest first,** at the root and then in `.sous/`, and follow it to the published data.
   Only when neither manifest exists do they read a root `sous.index.json`. Luke asked:

   > "why wouldnt clients try `sous.repo.yaml` first?"
   >
   >   -- **Luke Chavers** in an agent session (2026-12-02)

5. **`sous repo release` writes the published data where the manifest keeps it:** embedded, into the manifest;
   a separate file, into that file; tags only, nowhere. It commits the published data only when it changed.
6. **With tags only, a release commits only recipe file changes** (a raised version, a first `1.0.0`, a
   namespace file, a new manifest) and, under `--ci`, changes no file and makes no commit: it only creates and
   pushes the tags. A project with its own release pipeline therefore needs no commit from sous.
7. **Each published version is one annotated tag, `<namespace>/<recipe>@<version>`,** whose message carries a
   `Sous-Hash` line holding the version's content hash. A published tag never moves.
8. **For tags only, a client builds the same published data a release would write,** reading each tag's
   manifest once and caching it forever, in one blobless fetch for the tags not seen before.

## Consequences

- Any project can be a recipe repository without committing generated data, by choosing `index: tags`.
- A client's first read of a tags-only repository costs more than reading one file; the cost is held down by
  reading each tag once. Luke's fallback, approved with the budget (50 recipes and 500 tags in under 10
  seconds cold and 2 seconds from the cache), is that the client reads only the versions it needs if a test
  shows the budget cannot be met.
- The built-in repositories use the forms this allows: the pantry is embedded, and the sous repository is tags
  only (ADR 0045).
