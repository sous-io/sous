# The Configuration Commands

The commands that read, check and change a project's config, its version settings and its recipe
variables, grouped by task. Each accepts the global flags (`--json` prints the result as JSON,
`--non-interactive` fails with the flag that answers a question instead of asking it). Run
`sous <command> --help` for the exact flags of the installed version. Every argument a command
takes can also be passed as a flag of the same name (`sous config get --path name` is
`sous config get name`), which helps when a value starts with a dash.

## Reading the Built Config

The built config is what sous does on this machine: every file, recipe and plugin applied, with
secrets shown as `(hidden)`.

- `sous config show` prints the whole built config.
  - `--layers` adds each contributor's changes (a plugin, a recipe, a config file), in the order
    they applied, and the passes of the build.
  - `--raw` adds each config file as written, in order.
  - `--harness <id>` prints the config built for one agent tool (such as `claude-code` or `codex`)
    instead of the merged one. Sous builds the config once per agent tool a plugin registers, so a
    `$if` on the harness can give each tool its own value; an id with no build is an error that
    lists the ids built.
- `sous config get <path>` prints one value. The path uses dots and `[n]` for list items, and
  quotes for a key holding a slash or a dot: `repos.the-pantry.url`,
  `subscriptions."workflow/task-files".enabled`, `compilation.targets[0]`.
  - `--layers` shows who changed that value, in order: the first thing to run when a value is not
    what a file says.
  - `--raw` and `--harness <id>` work as for `config show`.
- `sous override list` lists the overrides from `$SOUS_HOME/global.config.jsonc` that apply to this
  project, why each matched and the files it loads; `--all` also lists those that do not apply,
  and why.

## Checking the Config

`sous config validate` builds the config, checks it against the schema of every config key, then
resolves every `${var}` the way a build would (compilation, tools and watch settings included). It
reports cycles, names defined nowhere and unknown keys (with the file or plugin that set each one;
every other command only warns about an unknown top-level key), and exits with code 1 when
anything is wrong. Run it after every hand edit to a config file.

## Changing the Config

`sous config set <path> <value>` writes one value into a config file, changing only that key, so
comments, key order and formatting stay. The value is read as JSON when it is valid JSON
(`false`, `3`, `["a"]`), else as text.

- `--file <name>` picks the file: a bare name is a file in `conf.d/` (created when missing), any
  other path is read from the project root. Without it, the main config is written; a main config
  written as code (`.js`, `.ts`) cannot be edited, so pass `--file` there.
- `--unset` removes the key instead of setting it.
- `--dry-run` shows the change and writes nothing.
- `--for-me`, `--for-me-everywhere` or `--for-this-checkout` writes an override instead of the
  project's files: `conf.d/100-config.jsonc` in the override folder, or the name `--file` gives
  there (see "Writing Overrides" in `location-and-environment.md`). `--for-everyone` is the default.

```bash
sous config set compilation.includeSourceComments false
sous config set name "Widget API" --file 600-local.jsonc
sous config set watch.debounceMs --unset
```

Do not use `config set` for subscriptions, repositories or version settings: the commands that own
them keep the lockfile in step.

## Version Settings: get, set and unset

A setting here is one of four values a repository, a namespace or a recipe can carry:

- `always-pull`: install the newest version in range whenever one is published (boolean).
- `range` (also spelled `max-version` or `version`): the npm version range a recipe may be locked
  at, such as `^1.2.0`, `<2.0.0` or `any`.
- `prerelease`: let prerelease versions match the range (boolean; namespaces and recipes only).
- `enabled`: switch a subscription or a repository on or off (boolean).

A boolean accepts `true`/`false`, `yes`/`no`, `on`/`off`, `1`/`0` and similar spellings. A ref is a
repository name, a namespace or a `namespace/recipe` key.

- `sous get <setting> <ref...>` shows one setting for those refs and where its value comes from;
  `sous get <ref>` shows every setting of one ref; `sous get <setting>` shows one setting for
  everything the project holds. `--words` is the flag form of those words.
- `sous set <setting> <ref...> <value>` changes it: `sous set always-pull workflow on`. Each word
  may also carry its own value as `<ref>@<value>` (`sous set range core@^1.6.0`). The values
  `default`, `inherit`, `null` and `unset` clear the setting instead.
- `sous unset <setting> <ref...>` clears it, so the next less specific setting applies.

Flags both `set` and `unset` take:

- `--all` applies the change to every target the setting covers, in place of refs.
- `--dry-run` shows what would change in the config and the lockfile, writing nothing.
- `--no-build` skips the build that otherwise follows the change.
- `--yes` answers yes to every confirmation.
- `--accept-first` takes the first match when a ref matches several things (also on `get`).
- `--setting` and `--refs` are the flag forms of the words.
- `--for-everyone` (the default), `--for-me`, `--for-me-everywhere` or `--for-this-checkout`: where
  the change is written; any but the first writes an override outside the project.

The change is written to the file sous keeps for it: a repository's entry in
`conf.d/500-repos.jsonc`, a subscription's entry in `conf.d/510-subscriptions.jsonc`, and any other
namespace or recipe under `versions` in `conf.d/530-versions.jsonc`. When another file also sets
the same field, the command says so, since that file may still win.

## Recipe Variables: the vars Commands

Recipes ask for values (a team name, a URL, a token). The answers are environment variables stored
in `.sous/.env` (committed, shared) or, for every secret and every answer a recipe marks local, the
env override for this project on this machine (`$SOUS_HOME/overrides/projects/<name>/.env`). Each answer is also a config variable under the
variable's own name, usable as `${name}` in a config file and in config expressions. A config
expression under `subscriptions` or `repos` may not read an answer: which recipes are active
depends on those keys, so an answer could switch off the recipe that asked for it.

- `sous vars list` (also `sous vars`) lists every variable the project's recipes define, with its
  answer. A name as argument (or `--name`) shows that one in full.
- `sous vars show <name>` shows everything about one variable: its definition, its answer and which
  environment variable and file gave it. The name may be the variable's name, its
  `namespace/recipe.name` key or an environment variable that answers it.
- `sous vars ask [name]` asks for what is unanswered or no longer fits its definition. The name
  narrows the run to a variable, an environment variable name, a recipe, a namespace or a
  repository.
  - `--all` asks every variable again, answered ones included.
  - `--repo`, `--namespace`, `--recipe <namespace/recipe>` and `--var <name>` (repeatable) narrow
    the run.
  - `--answer <name>=<value>` (repeatable) and `--answers-file <file>` (YAML, JSON or `.env` of
    name and value pairs) answer ahead of the question. An agent MUST answer this way: it cannot
    type into a prompt.
  - `--for-everyone` stores every answer of the run in `.sous/.env`, `--for-me` in the env
    override for this project, `--for-me-everywhere` in the env override for every project, and
    `--for-this-checkout` in `.sous/.env.local`. Without one, each answer goes where its
    definition calls for. `--save-shared` and `--save-locally` are older spellings of
    `--for-everyone` and `--for-this-checkout`.
  - `--yes` allows a secret or machine-specific answer into the committed `.sous/.env`.
  - `--dry-run` reports what would be asked and written.
- `sous vars map <ENV_NAME> <target>` binds an environment variable of any name to one variable,
  for example a name the team already uses: `sous vars map TEAM_API_URL the-pantry:misc/stuff/apiUrl`.
  The target is `namespace/recipe/variableName`, optionally prefixed by `<repo>:`. The mapping is
  written under `varMappings` in `conf.d/520-var-mappings.jsonc` and wins over every generated name.
  `--remove` deletes it; `--dry-run` writes nothing.

`--file <path>` on `vars list`, `vars show` and `vars ask` reads variable definitions from a
standalone file holding a `variables:` list, the same shape a recipe manifest uses, instead of the
project's recipes: a way to try out a recipe's questions before publishing it.

```bash
sous vars ask --answer teamName="Platform" --answer apiUrl=https://api.example.com
sous vars show SOUS_VAR_API_URL
```

Without a mapping, a variable is answered by the most specific of these that is set:
`SOUS_VAR_<NAMESPACE>_<RECIPE>_<NAME>`, `SOUS_VAR_<NAMESPACE>_<NAME>`, `SOUS_VAR_<NAME>`, then the
name the recipe's definition gives in its `env` field. Within each name, the shell environment wins
over `.sous/.env.local`, which wins over the env override files, which win over `.sous/.env`.
