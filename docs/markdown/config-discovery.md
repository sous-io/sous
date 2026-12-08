# Discovery and Location Flags

How sous locates a project's configuration, and every flag and variable that points it somewhere else. Discovery runs on
every command; there is no opt-out. It runs once, when sous starts, and finds exactly one project:
every sous process (a CLI run, watch mode, or `sous mcp` for its whole life) serves the project it
started in.

## Locating the primary config

Precedence, highest first. Flags beat env vars; both beat walk-up discovery:

1. `--config <path>` (`-c`), or its verbose alias `--sous-config <path>`
2. `SOUS_CONFIG` environment variable
3. `--sous-dir <path>` flag
4. `SOUS_DIR` environment variable
5. Walk UP from the working directory to the filesystem root, taking the first `.sous/`
   directory that holds a primary config. A `.sous/` without one does not stop the walk.

A primary config is named `sous.config.ts`, `sous.config.mts`, `sous.config.js`, `sous.config.mjs`,
`sous.config.jsonc`, `sous.config.json`, `sous.config.yaml` or `sous.config.yml`, looked for in that order;
two of them in one `.sous/` is an error. The `.jsonc` form is JSON with comments: line comments,
block comments and trailing commas are all allowed in it.

## The project root

The project root is the directory that holds the `.sous/` directory the config was found in. When
`--config` names a file outside any `.sous/`, the root is the parent of the directory holding that
file. A project cannot set its root anywhere else: sous publishes it as the auto-variable
`${projectRoot}`, and setting `projectRoot` in any `_vars` block to anything else is an error. An entry that
names the same directory, such as `projectRoot: "${sousDir}/.."` in older configs, is ignored.

## How a location value is read

Every flag or env value resolves with the same rules. It may point at:

- a config file directly,
- a directory holding one of the primary config names, or
- a directory whose `.sous/` child holds one (so `--config .` works from a project root).

A leading `~` expands to your home directory. An empty or whitespace-only value (for example a
bare `export SOUS_CONFIG=`) is treated as unset and falls through to the next tier; it never
hijacks resolution. Error messages name the source that was actually set (`--sous-dir`,
`SOUS_CONFIG`, and so on), not a generic flag.

## Locating the conf.d directory

Precedence: `--sous-confd <path>` flag, then `SOUS_CONFD` env var, then the default
`<sousDir>/conf.d`. A location given this way applies everywhere the default would: finding the `conf.d` files,
the check for file names that differ only by extension (below), and reloading in watch mode.

## Env file layering

After discovery, sous reads two optional files from the discovered `.sous/` into the environment
every plugin sees:

- `.env.local`: gitignored; machine-specific values and secrets
- `.env`: committed; team-shared defaults

Between them it reads the env override files that apply to the project, listed in
`$SOUS_HOME/global.config.jsonc` (see [Overrides](config-overrides.md)).

Load order is `.env.local` first, then the env override files, then `.env`, and no load ever
overwrites a value that is already set. Config expressions read the result as `env.<NAME>`.
Effective precedence is therefore: real shell environment, then `.env.local`, then the env override
files, then `.env`. The syntax is deliberately small (not a shell): `KEY=value` lines, `#` comments, an
optional `export ` prefix, single or double quoted values (`\n` and `\t` expand inside double
quotes), and inline `# comment` stripped from unquoted values. Lines without `=` are ignored.

!> The location vars (`SOUS_CONFIG`, `SOUS_DIR`, `SOUS_CONFD`) are read from the real shell
environment only, never from the env files. Finding `.env.local` requires knowing `sousDir`
first, so setting a location var inside `.env.local` has no effect on discovery.

## Discovery errors

All are hard `ConfigError`s; sous never guesses:

- **No config found**: the error lists every directory checked during the walk and names the two
  fixes: run `sous init` in the project's root directory, which writes the config and everything
  else a first build needs, or pass `--config <path>`.
- **Multiple primary configs**: two or more of `sous.config.js|mjs|ts|json|jsonc|yaml` in the same
  `.sous/` is an error naming every candidate.
- **Names that differ only by extension**: any two loaded files (primary or conf.d) whose names
  differ only by extension is an error naming both files, because their merge order would
  otherwise depend on the extension. `500-repos.json` and `500-repos.jsonc` collide for the same reason, which
  is what keeps a file sous is migrating to `.jsonc` from being loaded twice.

## Interaction with `sous launch` pass-through

`sous launch` forwards unrecognized arguments to the launched tool. The `--sous-config`,
`--sous-dir` and `--sous-confd` flags are declared on every command, so launch consumes them
rather than forwarding. To pass a literally-named flag through to the tool, put it after a bare
`--`, which forwards everything following it verbatim.
