---
summary: Browsing commands refresh a stale index like a build, and every dry run reads upstream when the real run would and writes nothing.
related: ["0053"]
issues: [327, 332]
---

# ADR 0050: Browsing refreshes a stale index, and every dry run reads upstream and writes nothing

The issues are [#327](https://github.com/sous-io/sous/issues/327) (Browsing commands refresh a stale cached
index before answering, as builds do) and [#332](https://github.com/sous-io/sous/issues/332) (Every --dry-run
reads upstream when the real run would, and writes nothing).

## Context

The browsing commands (`sous search`, `recipe list` and `show`, `namespace list` and `show`, `repo list`,
`subscription list`) read only the cached indexes unless given `--latest`, and `--latest` wrote nothing to the
cache. What they showed depended on whether a build had run in the last few minutes, so someone who released a
recipe and searched for it did not see it. The user ruled:

> "`sous search` is meant to search upstream repos. 300 seconds is good enough to be "basically current", so its
> fine, but if users dont see something they added to a repo, they'll be confused, and needing to add `--latest`
> to the search is unintuitive."
>
>   -- **Luke Chavers** in an agent session (2026-12-05), followed by "recommendation accepted"

A dry run did not show what the real run would do: `sous build --dry-run` never looked upstream, so it could
not show what always-pull would move, and `sous update --dry-run` wrote what it read to the index cache. The
user ruled:

> "I think, in every relevant context, that `--dry-run` should _pull_ the cache IF the command would pull the
> cache without it, but not write it. This will ensure that `--dry-run` is a real simulation of the event, while
> keeping it non-mutating."
>
>   -- **Luke Chavers** in an agent session (2026-12-05), then "yes" to the agent's design below

## Decision

1. **A browsing command reads an index the way a build does.** The cached copy while it is younger than
   `store.freshnessSeconds`; an older one, or one never read, is read upstream and written to the cache
   first. A failed read answers from the cached copy and says the repository was not checked.
2. **`--latest` reads upstream whatever the age, and writes the cache.** `--installed` alone never goes
   upstream; with `--latest` it is the out-of-date view.
3. **Every dry run reads upstream exactly when the real run would, uses what it read, and writes nothing**:
   not the index cache, the lockfile, the config, the store or any output.
4. **One in-memory mode on the index cache gives every command this** (the design the user agreed to). For
   code running inside an intent run with `dryRun: true`, or in the config built before an intent the command
   line plans as a dry run, the cache keeps every index it reads in memory instead of on disk, and every later
   read in the run sees it. The mode covers only that run: a real command running beside it in the same
   process writes as usual.
5. **A recipe a dry run has to read** (its dependencies or questions, which its version's index does not
   record) is downloaded into a temporary directory, removed when the dry run ends and at the latest when the
   process exits, never into the store.
6. **A repository the project does not trust yet is never read by a dry run**, and the output says which one
   it did not read.

## Consequences

- `sous build --dry-run` lists the pins always-pull would move and the newer versions published.
- A browsing command can now take as long as a build's upstream check, once every freshness window.
- What a dry run read is not cached, so the real run that follows reads it again.
- A doctor dry run no longer downloads into the store, which replaces the user's ruling of 2026-11-20 that
  allowed it.
- Issue #103 (sous repo refresh updates the cached indexes without moving pins) is superseded by #327, by the
  user's ruling (2026-12-05): `sous repo list --latest` refreshes the cache and moves no pin.
