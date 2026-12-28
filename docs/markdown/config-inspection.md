# Inspecting and Validating

## The validation pipeline

Every command builds and validates the config before it does its work, in this order:

1. Sous builds the config from every file, recipe and plugin (any config file failure names the
   file; see [Layers and merging](config-layers.md)). Config expressions are evaluated as each file
   is applied.
2. Before anything is validated, the project's `version` and `requires.sous` are checked: a `version`
   newer than this sous reads, or a running sous outside `requires.sous`, stops the command with a message
   naming `sous upgrade` (see [`requires`](configuration.md#requires-what-the-project-needs)). Checking them
   first means a key a newer sous added cannot hide the real cause behind a validation error.
3. A check for the old config format rejects the removed multi-project keys (`projects`,
   `defaultProject`) with a migration message.
4. The built config is checked against the schema of every config key. Each plugin declares the
   keys it reads, with their schema and defaults, so a key no loaded plugin declares is unknown.
   An unknown top-level key is left out of the config with a warning naming it and the file that set
   it ([Keys sous does not know](configuration.md#keys-sous-does-not-know)); a key inside a known key is
   checked by that key's schema, which names the full path. A target must have exactly one of
   `entryPoint`, `entryGlob` or `content`. Validation runs after values resolve, so a value built from a
   variable is checked.
5. Variable resolution and substitution run as values are used; `sous config validate` runs them
   eagerly (below).

Validation applies to the BUILT config only. A `conf.d/` file on its own does not need to be a
complete config; it only needs to use known keys.

## The JSON Schema artifact

Sous ships `sous.config.schema.json` at the package root, for editor autocompletion and external
tooling. A JSON config can bind it:

```json
{ "$schema": "./path/to/sous.config.schema.json" }
```

The `$schema` key is accepted at the top level and ignored by sous itself. Point it at the
package-local copy, or at the artifact published on GitHub for the version you run.

?> Because each plugin declares its own config keys, the published schema file may not know a key
that a plugin adds. An editor may flag such a key even though sous accepts it; `sous config validate`
is the check that counts.

## sous config show

Prints the full built config as pretty JSON, with config expressions evaluated: what sous will do on
this machine. Output is machine-readable by contract: the decorative header and any error text go to
stderr, so `sous config show | jq .` always receives either valid JSON or nothing. Colorized only
when stdout is a TTY.

- `--layers` shows each change, in order, and what made it (a file, a recipe or a plugin): for a
  config file, the expression as written, what it evaluated to and the values it read; for code,
  each builder operation it ran and the primitive patches it made
  ([Patches](config-layers.md#patches) explains both). It ends with the result and the number of passes the config took to
  settle.
- `--raw` prints each config file as written, in order.
- `--harness <id>` prints that harness's own config build instead of the merged config (see
  [Conditions on the harness](configuration.md#conditions-on-the-harness)). A harness with no build
  is an error that names the harnesses built.

Once any change came from a harness's build, `--layers` names the build of every change
(`no harness`, `harness codex`). Changes a harness's build made to a list the merge takes from it
(compilation outputs, `editor.edits`, `recipes.contents`) are listed after the others, with the
indices of that harness's own build.

```text
confd/620-no-diagrams.js
  removeWhere compilation.targets                  ← a builder operation
    removeIndex compilation.targets[7]             ← a primitive patch
```

## sous config get

Prints one value by dot-path, with `[n]` for array indices:

```bash
sous config get name
sous config get repos.the-pantry.url
```

Scalars print raw (no quotes); objects and arrays print as pretty JSON. A missing path exits
non-zero with a message on stderr.

`--layers` adds where the value came from: every file, recipe or plugin that changed the value at
that path, in order, with its change. For a path with an index, such as `compilation.targets[0]`, it
lists only the changes to the item that ends up at that index, starting with the one that added
it. An [override](config-overrides.md) file, which lies outside the project, is named by its full
path. This answers "which file or plugin set this?" directly:

```text
$ sous config get subscriptions."tool-usage/automated-browser-tasks".enabled --layers
conf.d/510-subscriptions.jsonc   (not set)
conf.d/610-mac.jsonc             {
                                   "$if": {
                                     "expr": "host.platform == 'darwin'",
                                     "then": false
                                   }
                                 }
                                 → false   (host.platform = "darwin")
result                           false     (settled after 1 pass)
```

Each layer is named in full, wrapping onto a second line when the column is too narrow for it, and each
value is pretty-printed JSON, never cut short.

`--harness <id>` reads the value from that harness's own config build:

```bash
sous config get compilation.includeSourceComments --harness codex
```

`sous plugin show` lists every plugin and what it adds or replaces, and `--timings` on any command
prints how long each step took, each config file included. Each harness's build shows as
`config.harness:<id>`, its stages and passes as `config.stage:<id>/0` and `config.pass:<id>/0.1`, and
the merge as `config.merge:config`.

## sous config validate

Runs every check above at once: discovery, the config build, the requirement check, the old-format
check, schema (where an unknown top-level key is an error, not a warning), then FULL
variable resolution including compilation, tools and watch config. This surfaces the errors
schema validation alone cannot: variable cycles, undefined `${refs}`, and bad substitutions in
entry points and destinations. On success it prints a short summary of the config and exits 0; on failure it prints the `ConfigError` and exits non-zero.

All three commands honor the same config-locating flags and env vars as every other command; see
[Discovery and location flags](config-discovery.md).

## sous config set

`sous config set <path> <value>` writes one value into a config file, changing only that key, so
comments, key order and formatting stay. The value is read as JSON when it is valid JSON, else as
text. Without `--file` it writes the main config (`sous.config.json`, `.jsonc` or `.yaml`), which
is `sous.config.jsonc` in a project `sous init` set up. Sous cannot edit code; for a project whose
main config is a `sous.config.js` written by hand, pass `--file` with a JSON, JSONC or YAML file,
which is created in `.sous/conf.d/` when it does not exist:

```bash
sous config set compilation.includeSourceComments false --file 600-settings.jsonc
```

With `--for-me`, `--for-me-everywhere` or `--for-this-checkout` the value goes to an
[override](config-overrides.md#writing-overrides-from-the-command-line) instead, outside the project:
`conf.d/100-config.jsonc` in the override folder, or the file name `--file` gives there. Its number puts it
before the managed `5xx` files in that folder, as the main config comes before the project's own `conf.d/`.

```bash
sous config set compilation.includeSourceComments true --for-me
```

Every other line of the file stays byte for byte, in YAML as in JSON. Two YAML cases are the
exception. A key written with `?` cannot be edited line by line, so the whole file is written again;
its comments are kept, but its spacing may change. A value shared through a YAML anchor (`&name`) and
its aliases (`*name`) is not set at all, since setting it would change every copy: the command stops
with an error naming the key.
