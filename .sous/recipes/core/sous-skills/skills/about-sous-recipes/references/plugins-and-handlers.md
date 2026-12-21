# Code in a Recipe: Plugins, Required Plugins and Handlers

A recipe can carry code three ways, all declared in `sous.recipe.yaml`:

- `plugin`: a Sous plugin (code that extends sous itself, for example to add a Liquid filter or a
  content kind) that the recipe ships.
- `requires.plugins`: Sous plugins from npm that the recipe needs installed.
- `handlers`: plain functions sous runs at set points (checking prerequisites, cleaning up on
  removal, migrating after a version change), without writing a whole plugin.

Rules shared by all three:

- **Trust.** Code runs only from a repository the project trusts, or from the project's own
  recipes (which run with no trust question). Nothing inside a repository runs before it is
  trusted.
- **One self-contained file.** Sous never runs `npm install` for a recipe, so a plugin, a handler
  file and every helper script MUST be one bundled file that imports no packages.
- **Only subscribed recipes.** A recipe held only through `depends` is a library: its plugin never
  loads and its handlers never run.

## Shipping a Plugin

```yaml
plugin:
  bundle: plugin/index.js
  types: plugin/index.d.ts
```

Sous loads the bundle while it builds the subscriber's config. The `.d.ts` beside it is optional;
sous copies it into the subscriber's `.sous/types/`, so other plugins in that project get its
types. A plugin ships inside its recipe, so it changes only when the recipe's version does.

## Requiring npm Plugins

```yaml
requires:
  plugins:
    sous-plugin-claude-code: "^1.0.0"
```

`sous subscription add` refuses such a recipe while a required plugin is missing or outside its
version range. Run in a terminal, it offers to install the plugin; `--install-plugins` installs it
without asking. If a required plugin later goes missing or out of range, `sous build` and
`sous update` stop before writing anything, naming the plugin and the command that installs it
(`sous plugin install <plugin>@<range>`); `--skip-plugin-checks` runs one command past the check, with a warning.
A project's own config can require plugins the same way (`requires.plugins` at its top level).

## Handlers

Each purpose takes a list of `{ file, handler }` entries: a file in the recipe and the name of the
function it exports. They run in the order listed.

```yaml
handlers:
  check:
    - file: handlers/prerequisites.js
      handler: checkCommands
  uninstall:
    - file: handlers/cleanup.js
      handler: removeSessionFiles
```

The purposes (the set is fixed):

- `check`: prerequisites (commands, versions, sign-in). Runs on every build (the one after
  subscribing included), on `sous build --dry-run` and in `sous doctor`. A reported error stops the build before anything is
  written; a warning does not. `sous build --ignore-failed-checks` (or `--keep-going`) builds
  anyway, printing the errors as warnings.
- `configure`: adds config from code while the config is built, for example to declare edits. It
  receives the config builder as `config`; what it adds goes away when the recipe stops listing
  it. There is no finished config yet, so it cannot edit files directly.
- `beforeBuild` and `afterBuild`: actions around the build. `--dry-run` and `sous prune` run
  neither, and a compile error skips `afterBuild`.
- `uninstall`: runs before the recipe is removed through sous (`sous subscription remove`), to undo
  what its own code did. Removing a recipe any other way runs nothing.
- `migrate`: runs once per version change, after the recipe moves to a new version in a project
  (`sous update`, a subscription that always pulls, or subscribing again at another version), with
  the new files in place. It receives `{ from, to }`.

A handler receives sous's tools as its first argument and reports what it finds; it never prints.

```js
/** Reports the commands this recipe's scripts call. */
export async function checkCommands(sous) {
    for (const command of ["git", "jq"]) {
        if (!(await sous.utils.system.isAppAvailable(command))) {
            sous.report.error(`${command} is not installed. This recipe's hooks cannot run without it.`);
        }
    }
}
```

What a handler can use, beyond everything a plugin's code receives:

- `sous.report.error`, `.warn` and `.info`: report a result, printed with the recipe and handler
  in front.
- `sous.utils.system.isAppAvailable(name)` and `.appVersion(name)`: whether a command is on
  `PATH`, and its `--version`.
- `sous.utils.process.run(command, args)`: run a command in the project's folder, giving
  `exitCode`, `stdout` and `stderr`.
- `sous.utils.file.exists`, `.read` and `.remove`, and `sous.utils.files.removeMatching(glob)`:
  work with files in the project, by paths relative to its folder.
- `sous.editor.file(path)`: edit a document directly (not in `configure`).
- `sous.project.root`, `sous.config.get(path)` and `sous.vars.get(name)` (the recipe's own view of
  its variables).

A handler that throws is reported as an error, and the handlers after it still run. A plugin a
recipe ships declares its `uninstall` and `migrate` handlers in the recipe's manifest (an entry may
point at a function the plugin's bundle exports), because a plugin cannot register those two
itself. The full reference is https://sous.io/markdown/#/handlers.
