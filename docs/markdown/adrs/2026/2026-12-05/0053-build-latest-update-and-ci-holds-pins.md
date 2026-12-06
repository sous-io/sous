---
summary: sous build gets --latest and --update, sous update always builds, and in CI always-pull moves nothing.
related: ["0050", "0051"]
issues: [333]
packages: ["sous-plugin-api"]
---

# ADR 0053: `sous build --latest` and `--update`, `sous update` always builds, and CI holds pins

The issue is [#333](https://github.com/sous-io/sous/issues/333) (sous build --latest and sous build --update,
and in CI always-pull moves nothing unless asked for).

## Context

A build read upstream only when the cached index was older than `store.freshnessSeconds` (300 seconds), so its
notices about newer versions could be five minutes old, and updating before a build took two commands. `sous
update` returned without building when nothing moved, so it was not the same as "update, then build". In
continuous integration (CI), always-pull could move a pin during a build, so a CI build could use versions
nobody committed. The user ruled:

> "1: `--latest`, refreshes the cache so its notices about versions and such are fresh, 2: `--update` runs `sous
> update` before the build; `--latest` is implicit in this case; it should also be implicit for any call to `sous
> update`"
>
>   -- **Luke Chavers** in an agent session (2026-12-05)

> "sous build --update would do the same as plain sous update. I'll have it call the update command rather than
> add a second way of updating. Its --yes, --answer and recommendation flags would then need to work on build
> --update too, because the update can ask questions. <- agreed"
>
>   -- **Luke Chavers** in an agent session (2026-12-05)

> "In CI, always-pull moves nothing unless asked for, so a CI build uses exactly the committed lockfile (fits
> #104, `sous lock verify`)."
>
>   -- ruling by **Luke Chavers** in an agent session (2026-12-05), "include 2, 3, and 4"

> "yes, add that"
>
>   -- **Luke Chavers** in an agent session (2026-12-05), agreeing to: "make `sous update` always build unless
>   `--no-build` is given, including when nothing moved"

> "I want the end state of our new worktree script running this: `sous build --update --rebuild`"
>
>   -- **Luke Chavers** in an agent session (2026-12-05), then "fine, add `--yes`, too"

## Decision

1. **`sous build --latest`** reads every trusted repository's index upstream before building, whatever its
   age, and writes the cache; locking, always-pull and the newer-version report use what it read. A dry run
   keeps what it read in memory (ADR 0050).
2. **`sous build --update`** runs the `update` intent first, with no second way of updating, then builds. It
   takes the update's answering flags (`--yes`, `--answer`, `--answers-file`, `--accept-recommendations`,
   `--decline-recommendations`, `--accept-first`), and one of them without `--update` is an error naming
   `--update`. `--latest` is implied: the update reads every index upstream, so the build does not read them a
   second time. `--dry-run` applies to both.
3. **`sous update` always builds afterwards**, also when nothing moved, unless `--no-build`. Under `sous build
   --update` the update runs no build of its own (a hidden input, `buildFollows`), so the project is built once.
4. **In CI, always-pull moves nothing.** A build uses exactly the committed lockfile and lists what always-pull
   would have moved, saying CI holds the pins. Only `sous update` or `sous build --update` moves pins there.
   (Agent decision, which the user may overrule: there is no separate switch for always-pull in CI.)
5. **One place decides whether sous runs in CI**: `inContinuousIntegration` in sous-plugin-api, true when `CI`
   is set, not empty, and not a "no" spelling of `indicatesEnabled` (ADR 0051). The terminal prompter and the
   build both call it.
6. **This repository's `scripts/init-new-worktree.mjs` runs `sous build --update --rebuild --yes` every time**,
   after any install, and nothing else to build. The script `sous init hooks` generates for other projects is
   unchanged.

## Consequences

- `sous build --update` and `sous update` do the same thing, and `sous build --update` adds the build's own
  flags, such as `--rebuild`.
- `sous update` with nothing to update now takes as long as a build.
- A CI build that relied on always-pull to move pins no longer does; such a pipeline runs `sous build --update`.
- Preparing a build still locks a subscription the lockfile does not pin yet, in CI too: the lockfile cannot
  build without it. (Agent decision, which the user may overrule.)
