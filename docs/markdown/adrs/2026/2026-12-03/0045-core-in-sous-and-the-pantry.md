---
summary: The `core` recipe is published from the `sous` repository, and the official recipe repository is renamed `the-pantry`.
supersedes: ["0001: the official repository, seeding and deploy-key decisions listed under Superseded", "0006: sous-recipes as the model a scaffold follows"]
related: ["0042"]
issues: [207, 134]
---

# ADR 0045: `core` comes from `sous`, and `the-pantry` replaces `sous-recipes`

The living answers are [The built-in repositories, and core](../repositories.md#the-built-in-repositories-and-core),
[S2](../architecture/specifications/S2-config-building.md) ("The built-in entries"),
[S3](../architecture/specifications/S3-packaging-and-releases.md) ("The core recipe"),
[S11](../architecture/specifications/S11-migrations-and-doctor.md) ("The move off `sous-recipes`") and
[S17](../architecture/specifications/S17-publishing.md). The work is
[gh-207](https://github.com/sous-io/sous/issues/207) ("The sous repository publishes its own recipes, and any
project can easily be a recipe repository").

## Context

`sous-io/sous-recipes` was the one official repository. Its `core` recipe was a machine-written copy: the
sous release pipeline pushed it there with a deploy key, while its source lived in `sous-io/sous`. Once any
project can publish its own recipes (S17), sous can publish `core` itself, and the official repository was
to be renamed `the-pantry` ([gh-134](https://github.com/sous-io/sous/issues/134), "Consider renaming the
official recipe repository from `sous-recipes` to `the-pantry`").

## Decision

> "we'd pull out the logic in this repo that publishes the core recipes to the `sous-recipes` repo and,
> instead, core stuff would just be served by this repo. (both repos would be auto-trusted by Sous clients,
> but only this one would be subbed automatically, after the change)"
>
>   -- **Luke Chavers** in an agent session (2026-11-20)

> "1, but that means we can just create a new repo called `the-pantry`, point everything in `sous-recipes` at it
> using retired/replace whatever, except `core` would point at Sous, itself, eh?"
>
>   -- **Luke Chavers** in an agent session (2026-12-01)

> "There will be no way to turn off the new, core, repo. But you can disable it via `{ "subscriptions": {
> "core": { "enabled": false } } }`. Nothing else will "automatically" disable the core recipe
> subscription(s)."
>
>   -- **Luke Chavers** in an agent session (2026-12-03)

> "switch `the-pantry` to embedded. It starts fresh, with every recipe's version increased by 1. It does not
> maintain `sous-recipes` history. [...] NEW REPO with the old stuff retired and poiting at the new stuff."
>
>   -- **Luke Chavers** in an agent session (2026-12-03)

"Increased by 1" means the next patch version: "raised by one means the next revision" (**Luke Chavers**,
2026-12-03). On subscriptions, Luke proposed "We basically just re-point all `sous-recipes` subscriptions to
`the-pantry`" and, offered the exact-pin rule below, replied "do it" (2026-12-03).

1. **Two built-in repositories, both trusted by every project.** `sous` (`https://github.com/sous-io/sous`)
   publishes only `core/sous-skills`; `the-pantry` (`https://github.com/sous-io/the-pantry`) is the official
   recipe repository. Only `core` is subscribed automatically, at exactly the running sous version.
2. **`sous` cannot be switched off.** `repos: { sous: { enabled: false } }` is a config error naming
   `subscriptions: { core: { enabled: false } }`, the only way to drop `core`.
   `repos: { "the-pantry": { enabled: false } }` switches the official repository off.
3. **`the-pantry` is a new repository**, not a rename: a copy of every `sous-recipes` recipe except `core`,
   under the same key, each at one patch above its last `sous-recipes` version (1.4.2 becomes 1.4.3), with
   no older version and no history. It publishes embedded in its `sous.repo.yaml`.
4. **`sous-recipes` retires every recipe** (ADR 0042), each naming its copy in
   `the-pantry` as its replacement, and `core` naming `sous`.
5. **This repository publishes `core` itself, tags only**, from `.sous/recipes/core/sous-skills/`: the last
   job of `publish.yml` runs `sous repo release --ci --push` and pushes `core/sous-skills@<version>` with the
   workflow's own token. No deploy key and no second repository are involved.
6. **One migration moves each project** (sous 1.3.0): lockfile pins move to `the-pantry` at its versions and
   the `core` pin is dropped, to be pinned again from `sous`; `repos.sous-recipes.enabled: false` gains
   `repos.the-pantry.enabled: false` beside it; `repos.sous.enabled: false` is removed; `varMappings` targets
   follow the recipes; and a subscription's exact version that matches nothing in `the-pantry` (`1.2.0`) is
   raised to the new one (`1.2.1`), while a range that still matches (`^1.2.0`) is left alone.

The agent's choices the user did not object to: the built-in entries name no `provider`, so a project that
points `repos.the-pantry.url` elsewhere gets the host that URL needs; a `repos` entry holding only
`enabled: false` needs no `url`; `sous-recipes` stays unarchived, so its tags stay readable; `the-pantry` is
the model `sous repo init` follows.

## Superseded

From ADR 0001, "The official repo and seeding":

- "There is one official public repo, the literal GitHub repository **`sous-io/sous-recipes`**." Replaced by
  decision 1: two built-in repositories, `sous` and `the-pantry`.
- "The sous release pipeline pushes the core namespace to the public repo [...] Deploy parity is implemented
  as a `publish-recipes.yml` workflow [...] authenticating with a write deploy key". Replaced by decision 5.
  The core recipe's source moved from `recipes/core/` to `.sous/recipes/core/`, and the package still
  carries a copy that seeds the store.
- "the same field on the `repos.sous-recipes` entry removes the built-in repository altogether". Replaced by
  decision 2.
- "it publishes six recipes: `core/sous-skills`, `workflow/task-files`, [...]". `core/sous-skills` is in
  `sous`; every other recipe is in `the-pantry` (decision 3).

From ADR 0001, "Consequences":

- "the deploy key the parity pipeline authenticates with must be generated, added to `sous-io/sous-recipes`
  [...]". No longer needed: no deploy key exists.

From ADR 0006:

- "**`sous-recipes` is the model a scaffold follows.**", and the `CONTRIBUTING.md`, `CLAUDE.md` and README
  "Contributing" text it copies from `sous-recipes`. `the-pantry` is the model now; its root files come from
  `sous repo init` and that same text.

## Consequences

- Every project's lockfile changes once, when its migration runs: pins move to the new versions in
  `the-pantry`. The migration reads `the-pantry` once, so it needs the network; until it runs, the old pins
  keep resolving from `sous-recipes`.
- Sous 1.1.7 and older cannot read an embedded index or a tags-only repository, so they cannot install
  from `the-pantry` or `sous`; their packaged `core` copy still seeds the store. Sous 1.1.0 and older also
  fail to download a pinned non-core recipe from the retired `sous-recipes` on a fresh machine until the
  project upgrades sous.
- A project that wrote `repos: { "sous-recipes": { enabled: false } }` keeps a valid entry that now names
  nothing, and the migration adds the matching entry for `the-pantry`.
