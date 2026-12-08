# Overrides

Overrides change a project's config on your machine without changing anything the project
commits. An override is a config file or an env file outside the project, listed in one
machine-wide file, `$SOUS_HOME/global.config.jsonc` (`~/.sous/global.config.jsonc` unless you set
`SOUS_HOME`). Sous applies it to every project it matches, by the project's folder or by its name.

Use one for a preference that is yours and not the team's: turning a tool on for yourself, an
extra argument for your editor's agent, a secret every project you work on needs. The commands
that change config write overrides for you with `--for-me` and its siblings (see
[Writing overrides from the command line](#writing-overrides-from-the-command-line)).

## global.config.jsonc

The file holds this machine's sous settings and two lists, `configOverrides` and `envOverrides`.
It is JSON with comments. Sous edits it key by key, so your comments, your key order and your own
entries survive; sous only ever changes the entries it wrote itself, which carry
`"managedBy": "sous"`.

```jsonc
{
    "configOverrides": [
        {
            // Every project on this machine.
            "load": "~/.sous/overrides/everywhere/conf.d/*",
            "applyTo": { "type": "path", "target": "**" }
        },
        {
            // Every checkout and worktree of the project named Sous.
            "load": "~/.sous/overrides/projects/Sous/conf.d/*",
            "applyTo": { "type": "name", "target": "Sous" }
        },
        {
            "load": "~/work/sous-extra.config.jsonc",
            "applyTo": [
                { "type": "path", "target": "~/work/**", "includeWorktrees": false },
                { "type": "path", "target": "~/clients/acme/**" }
            ]
        }
    ],
    "envOverrides": [
        { "load": "~/.sous/overrides/projects/Sous/.env", "applyTo": { "type": "name", "target": "Sous" } }
    ]
}
```

Each entry has:

- `load` (`string`): a file, a folder or a glob; a leading `~` is your home directory, and a
  relative path is read from `$SOUS_HOME`. Every file it names is one layer. A folder stands for
  the files directly inside it, and the files a glob or a folder names are ordered and filtered
  exactly as `conf.d/` files are: by the number each name starts with, then by name; for config
  overrides, a file in a format sous does not read is skipped, and patch files work as in
  `conf.d/`.
- `applyTo` (one target or a list): the entry applies when any target matches.
  - `{ "type": "path", "target": "<glob>" }`: the glob is tested against the project's folder.
    `**` matches every folder, and `~/work/**` matches `~/work` and every folder below it.
    `includeWorktrees` (`boolean = true`) also tests the project's place in its main checkout, so a
    target naming the main checkout `/home/ada/Projects/sous` matches every linked worktree of it
    (`git worktree add`), and the same subfolder of each worktree in a monorepo. `false` matches
    the folder alone.
  - `{ "type": "name", "target": "<glob>" }`: the glob is tested against the project's `name`, as
    the project's own files set it. A project without a `name` matches no name target.

  Any other `type` stops sous with a config error naming the types it knows.
- `managedBy` (`string`): `"sous"` on an entry sous wrote. Leave it off your own entries.

## Config overrides

Config override files apply after every one of the project's own layers, `conf.d/` included, so
an override wins over anything the project sets. Entries apply in the order they are listed, and
the files of one entry in `conf.d/` order, so the last one wins. They merge like any other layer
(objects merge key by key, arrays append), and config expressions and code configs work in them
as in any config file. See [Layers and merging](config-layers.md).

The entries themselves are part of the built config, under `overrides`, so
`sous config get overrides` shows what sous read, and `sous config get <key> --layers` names the
override file that set a value.

## Env overrides

Env override files are read into the environment with the project's own env files, between them:

```text
the shell  >  .sous/.env.local  >  env override files  >  .sous/.env
```

The first of these to set a name wins. Between two env override entries, the later entry wins, as
it would in config. A recipe variable answered by an env override file says so in `sous vars show`.

Env files are read before the config is built, so a name target is tested against the `name` the
project's main config file and `conf.d/` files write as plain text. When the name is written as a
config expression, or a `.js` or `.ts` config file mentions `name`, sous cannot read it in time:
entries with a name target are skipped, with a warning, and path targets still apply. `SOUS_HOME`
for finding `global.config.jsonc` comes from the shell and the project's own env files.

## Keys an override cannot set

Some keys decide which overrides apply, or which project sous runs in, so an override file cannot
set them:

- Env: `SOUS_HOME`, `SOUS_CONFIG`, `SOUS_DIR` and `SOUS_CONFD`.
- Config: `name`, `overrides`, and turning the overrides plugin itself off
  (`plugins."@sous-io/sous-plugin-overrides".enabled`).

Sous ignores the line or value and warns, naming the file, the key and the reason:

```text
Warning: The override file ~/.sous/overrides/everywhere/.env sets SOUS_HOME, which an override cannot set, because SOUS_HOME decides where the overrides are listed. The line was ignored.
```

A plugin can reserve a key of its own the same way: it adds an `override-reserved-key` entity.

## Writing overrides from the command line

The commands that change config or answers take four flags that say who the change is for. Pass at
most one; two at once is an error naming both.

| Flag | Writes to | Applies to |
| --- | --- | --- |
| `--for-everyone` | the project's committed files (`.sous/conf.d/5xx-*.jsonc`, `.sous/.env`) | everyone using the project |
| `--for-me` | `$SOUS_HOME/overrides/projects/<name>/` | this project on this machine, in every checkout and worktree |
| `--for-me-everywhere` | `$SOUS_HOME/overrides/everywhere/` | every project on this machine |
| `--for-this-checkout` | `$SOUS_HOME/overrides/paths/<project folder>/` | this checkout only, its worktrees left out |

Each folder holds a `conf.d/`, whose managed files have the same names as the project's
(`540-tools.jsonc`, `510-subscriptions.jsonc`, and so on), and a `.env`. The first write to a folder
adds its entry to `global.config.jsonc`, marked `"managedBy": "sous"`, so the override applies from
the next command on:

```jsonc
{
    "configOverrides": [
        { "load": "~/.sous/overrides/projects/Sous/conf.d/*", "applyTo": { "type": "name", "target": "Sous" }, "managedBy": "sous" }
    ]
}
```

`--for-me` matches the project by its `name`. A project with no `name` is matched by its main
checkout's folder instead, worktrees included, and the command says so:

```text
Note: This project has no name, so the override applies to /home/ada/Projects/sous and its worktrees.
```

Its files then go to `$SOUS_HOME/overrides/paths/<main checkout folder>/with-worktrees/`. Give the
project a `name` (`sous config set name Sous`) to keep its overrides when its folder moves.

Each command's own default:

- `--for-me`: `sous tool enable|disable|add-arg|remove-arg|set`.
- `--for-everyone`: `sous plugin enable|disable`, `sous config set`, `sous set`, `sous unset`,
  `sous subscription add|remove|enable|disable` and `sous repo add|remove|trust`.
- `sous vars ask`: a shared variable's answer goes to `.sous/.env` (`--for-everyone`), a local
  variable's or a secret's to the env override for this project (`--for-me`). `--for-this-checkout`
  stores answers in `.sous/.env.local`. See
  [Where answers are stored](repositories-variables.md#where-answers-are-stored).
- `sous launch-config` commands take none of the flags: they write the project's committed config.

`sous config set` writes `conf.d/100-config.jsonc` in the override folder, or the file `--file`
names there. A subscription or repository only an override sets is pinned in the override lockfile
([Repositories](repositories.md)), so `.sous/sous.lock.json` stays the same on every machine.

A project renamed after `--for-me` wrote for it leaves its entry matching nothing. `sous doctor`
lists every entry sous wrote that matches no project sous has written overrides for, and removes
them when you agree (`--yes` agrees ahead of time).

## Seeing which overrides apply

`sous override list` lists the entries that apply to the project, and why each one matched;
`--all` lists every entry, with why each one that does not apply did not match.

```text
$ sous override list
Kind    Loads                                      Applies  Why
config  ~/.sous/overrides/projects/Sous/conf.d/*   yes      Matched the project name Sous.
          Files: ~/.sous/overrides/projects/Sous/conf.d/540-tools.jsonc
env     ~/.sous/overrides/projects/Sous/.env       yes      Matched through the main checkout /home/ada/Projects/sous.
          Files: ~/.sous/overrides/projects/Sous/.env
```

`--json` gives the same as data: each entry's list, place, `load`, whether it applies, the reasons
and the files it loads.
