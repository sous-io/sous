---
summary: A machine-wide `$SOUS_HOME/global.config.jsonc` lists override files that apply, by path or by project name, on top of a project's committed config and env files, and every command that writes config can write to them instead.
related: ["0001", "0058"]
issues: [353, 352]
packages: ["sous-plugin-overrides", "sous-plugin-git", "sous-plugin-confd", "sous-plugin-recipes", "sous-plugin-config-files"]
laws: ["L1", "L4", "L6", "L8"]
---

# ADR 0077: Overrides change a project's config without changing what it commits

The issue is [gh-353](https://github.com/sous-io/sous/issues/353) ("Overrides: change a project's
sous config for yourself without changing what it commits"); the design was settled with Luke
Chavers in the session that planned [gh-352](https://github.com/sous-io/sous/issues/352).

## Context

Which agent tool a person uses, the recipes they add for themselves and their own answers and
secrets were all committed project config, or lived in `.sous/.env.local`, which every worktree
needs its own copy of. ADR 0001 created `$SOUS_HOME` and left a user-level config layer for later.

> "In an ideal world, users would be able to have both per-project config overrides and global
> config overrides, for just about anything, without affecting what gets comitted."
>
>   -- **Luke Chavers** in an agent session (2026-12-06)

## Decision

- `$SOUS_HOME/global.config.jsonc` is sous's machine-wide master config. It holds machine-wide
  settings, never project config values, plus `configOverrides` and `envOverrides`.

  > "This file will do more than just provide project overrides, it's a master config file for Sous
  > across the machine. [...] Among those settings will be a `configOverrides` property that
  > specifies any number of config file or conf.d locations and information about how, and to
  > what, those paths apply."
  >
  >   -- **Luke Chavers** in an agent session (2026-12-07)

- An entry is a `load` glob (one file, or a conf.d-style set ordered like conf.d) and `applyTo`:
  `{ type: "path", target, includeWorktrees = true }` or `{ type: "name", target }`, or a list of
  them. Anything about the run itself (the tool, the platform, CI) is written as config
  expressions inside the loaded files, not as matchers.

  > "I think each entry should be a glob that tells Sous what config files to load, then another
  > glob that tells Sous which checkouts to apply it to."
  >
  >   -- **Luke Chavers** in an agent session (2026-12-07)

- Config overrides apply after every project layer; env overrides sit between `.sous/.env.local`
  and `.sous/.env`. A name is matched as the project's own layers settle it.
- Override files cannot set reserved keys (`SOUS_HOME`, `SOUS_CONFIG`, `SOUS_DIR`, `SOUS_CONFD`;
  `name`, `overrides`); each is ignored with a warning, as is an override that turns the overrides
  plugin off.
- Every command that writes config takes `--for-everyone`, `--for-me`, `--for-me-everywhere` or
  `--for-this-checkout`, writing sous-managed entries and files under `$SOUS_HOME/overrides/`.
  `sous vars ask` writes local variables and secrets `--for-me` by default.
- Subscriptions and repositories that only overrides set are pinned in an override lockfile, never
  in `.sous/sous.lock.json`.

## Consequences

- One answer or switch covers every worktree of a project, and nothing personal is committed.
- Env files load before any config exists, so a `name` written as an expression or in a `.js` or
  `.ts` file cannot match env overrides; path entries still do.

## Rejected Alternatives

- **Matching by the `origin` remote's identity.** Forks, missing remotes and SSH host aliases make
  it unreliable: "I'm not feeling the repo url path. It feels too messy." (Luke Chavers, 2026-12-07)
- **Per-checkout overrides inside the checkout.** A path entry under `$SOUS_HOME` covers the same
  need without anything in the repository folder.
