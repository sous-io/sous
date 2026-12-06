---
summary: Every report of an update says what it changes, and a release records each version's contents.
related: ["0042"]
issues: [108]
---

# ADR 0052: Every report of an update says what it changes, and a release records each version's contents

The issue is [gh-108](https://github.com/sous-io/sous/issues/108) (Say what a recipe update changes, not only
its version numbers).

## Context

Sous reported an update in three places, each naming only the recipe and both versions: the `sous update`
plan (and `--dry-run`), a pin a build moves because its recipe prefers newer versions (always-pull), and the
newer versions a build finds and does not install. A user could not tell whether an update adds a skill,
drops one, asks a new question or stops being maintained. The index already recorded each version's
variables and dependencies, but not what it installs. The user ruled:

> "#108 is in this session, in full: summaries of variables and dependencies from the index now, and a
> release records each version's contents (skills, memories, other files) so content changes show for
> versions released after that; older versions say the contents summary is not available. Shown under the
> `sous update` plan, an always-pull move and the newer-versions report."
>
>   -- **Luke Chavers** in an agent session (2026-12-05), decision 16 of the session's task file, choosing option 1

## Decision

1. **A release records each new version's contents** in the published data, under `contents`: one entry per
   item the version installs (a skill, a memory, a prompt, a config file, or an item of a kind a plugin
   adds), with its `kind`, its `name` and a `hash` over its files. Every form records it: embedded, a
   separate file, and an index a client builds from tags, which works it out from each tag's tree.
2. **A version published before contents were recorded keeps its entry as it is.** An update to or from it
   says `the contents summary is not available for version ...`, and still shows the variable and
   dependency changes.
3. **One summary, from the indexes alone**, shown under the line naming each update in all three reports:
   the items added, updated and removed; the questions added, dropped and changed; the dependencies and
   recommendations added, dropped and changed; and first, when its repository retired the recipe, the
   retirement and its replacements, from the facts the retired check gives (ADR 0042).
   It is a summary, never a diff, and never shows a file's contents. Nothing is fetched to make it.
4. **The first release that records `contents` in a repository's published data warns** that only sous
   1.6.0 or later reads it. An older sous keeps the field and ignores it.

The following are agent decisions the user has not ruled on:

- An item's name follows its kind: a skill is its folder under the pattern's static base (as the skills
  plugin names skills), a memory or a prompt its path without extensions, any other kind its path with
  `.tpl.` removed. Every branch of an expression in `contents` counts, since a release cannot evaluate one.
- An item's hash is built from each file's path inside the item and its git object id, so a working tree
  and a tag's listing give the same hash without reading file contents twice, and a tags-only repository
  costs no extra download.
- The variable comparison `sous repo submit`'s changelog used moved to `recipes.published`, so the
  changelog and the summary share one implementation.

## Alternatives Considered

- **Working out an older version's contents from its files** (the store's copy, or a download into a
  temporary directory) when its index entry records none. Proposed during the work; the user declined it,
  choosing "2" (the summary says it is not available) over comparing files, on 2026-12-05.
- **Leaving tags-only repositories without contents.** Not needed: the client building their index already
  holds each tag's tree listing.

## Consequences

- Indexes grow by one short entry per item per version.
- A project on sous older than 1.6.0 sees no contents summaries; nothing else changes for it.
