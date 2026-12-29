# Configuration

Sous reads one configuration per project from the project's `.sous/` directory. One config
describes one project: every setting lives at the top level of a single flat object. There is no
multi-project map. Config and env files outside the project apply to it only as
[overrides](config-overrides.md), listed in `$SOUS_HOME/global.config.jsonc`.

## The config file

Exactly one primary config lives inside `.sous/`: `sous.config.js`, `sous.config.mjs`,
`sous.config.ts`, `sous.config.json`, `sous.config.jsonc`, or `sous.config.yaml`. Two or more candidates is an
error, never a silent first-match. `sous init` writes `sous.config.jsonc`: JSON with comments, which
`sous config set` can change in place, keeping the comments, as it cannot a code config. A config
written by hand may use any of the formats. A typical config, as JavaScript:

```js
export const config = {
  version: 1,                          // optional; the config's format version
  requires: { sous: ">=1.8.0" },       // optional; see "requires" below
  name: "My Project",                  // optional display name
  _env: { userHome: "HOME" },          // map config vars from env vars (top-level only)
  _vars: {
    docsDir: "${projectRoot}/docs",    // projectRoot is set by sous; order never matters
  },
  _aliases: { myDocs: "${docsDir}" },  // extra @include bases (optional)
  compilation: {
    targets: [
      {
        entryPoint: "${projectRoot}/prompts/AGENTS.md",
        outputs: [{ destinationFile: "${projectRoot}/AGENTS.md" }],
      },
      {
        entryGlob: "${projectRoot}/prompts/skills/**/*.md",
        outputs: [{ destinationDir: "${projectRoot}/.claude/skills" }],
      },
    ],
  },
  tools: {
    "claude-code": { command: "claude", args: ["--model", "opus"] },
  },
};
```

`${projectRoot}` is the directory that holds `.sous/`. Sous sets it, and setting `projectRoot` in any
`_vars` block is an error; see [Variables](config-variables.md#auto-vars).

The `.claude/skills` target above compiles the project's own skills. Skills from subscribed recipes
need no target of their own: the built-in Claude Code plugin sends them to `.claude/skills`, and
`recipes.skills.outputs` adds destinations of your own (see
[Consuming recipes](repositories-consuming.md)).

A target in your config wins over a plugin's or a recipe's target that would write the same file. A
project that compiles its own memories file replaces the one the Claude Code plugin would build; the
config `sous init` writes compiles none, and leaves the memories to the plugin. A project skill with the same name as a recipe skill
replaces it too, and the build warns that the recipe's copy was not written.

### `requires`: what the project needs

`requires` states what the project needs to be built correctly, so that a teammate on an older sous is
stopped instead of getting wrong output:

- `requires.sous` (`string`, unset by default): a range of Sous versions, with its plain npm meaning, as in a
  recipe's `depends`: `">=1.9.0"` is 1.9.0 and later, `"1.9"` is any 1.9.x, and a bare `"1.9.0"` is exactly
  1.9.0 (which shuts out every later sous, so prefer `>=`).
- `requires.plugins` (`Record<string, string>`, unset by default): npm Sous plugins by package name, each with
  a range. `sous build` and `sous update` check them, with every active recipe's, before writing anything.

```yaml
requires:
  sous: ">=1.9.0"
  plugins:
    "@acme/sous-plugin-lint": ^2.0.0
```

`requires.sous` is checked first, before the rest of the config is validated. When the running sous is outside
it, every command stops, `sous migrate` included, except `sous upgrade`, `sous doctor`, `sous --help` and
`sous --version`:

```text
Error: This project requires Sous >=1.9.0, via .sous/sous.config.yaml. Your current version of Sous (1.8.3) does not meet the requirement.
Before Sous can run commands for this project, you must do one of the following:

  1. Update Sous to >=1.9.0 using the `sous upgrade` command (recommended)
  2. Disable Sous version dependency checks by adding `--skip-sous-version-checks`
  3. Change or remove `requires.sous` in .sous/sous.config.yaml
```

When the running sous is newer than every version in the range, the first choice installs a version in it
instead (`sous upgrade --version "<range>"`). An unmet `requires.plugins` stops `sous build` and `sous update`
the same way, offering `sous plugin install <plugin>@<range>`, `--skip-plugin-checks`, or a change to `requires.plugins`. The
two skip flags are described in [Commands](commands.md#flags-that-skip-requirement-checks).

A `version` higher than this sous reads stops every command the same way, with a message naming
`sous upgrade`; no flag gets past it.

### Keys sous does not know

A top-level key no plugin defines (a typo, a key for a plugin that is not installed or is switched off, or a
key a newer sous reads) is left out of the built config with a warning, and the command runs:

```text
Warning: Sous ignored the config key "complation", set by .sous/sous.config.yaml, because Sous 1.8.3 does not know it. It may be a typo, it may belong to a plugin that is not installed or is switched off in this project, or it may be a key that a newer version of Sous reads.
```

`sous config validate` fails on such a key, so a typo is caught by the check. A key inside a known key is
checked by that key's own schema, which may refuse it.

### The memories file

Each coding tool's plugin compiles one memories file, the file that tool reads into every session.
For Claude Code it is `.claude/rules/SOUS-MEMORIES.md`, which Claude Code loads beside any `CLAUDE.md`
the project has, so Sous never writes over the project's own instructions. Its source is
`.sous/MEMORIES.tpl.md` when that file exists (`sous init` creates it). Otherwise the source is
these two lines, read as if they were written in a file inside `.sous/`:

```markdown
@memories/**/*.md
@#memories/**/*.md
```

The first line includes the project's own files under `.sous/memories/`, the second the memories of
every recipe the project subscribes to. Remove a line to leave that part out; move a line to change
the order. When the result is empty, no file is written, and a copy an earlier build wrote is
removed. Sous creates the `.claude/rules/` folder.

The Claude Code plugin's options move the file or switch it off:

```jsonc
{
    "plugins": {
        "options": {
            "@sous-io/sous-plugin-claude-code": {
                // Where the memories file goes. Default: ${projectRoot}/.claude/rules/SOUS-MEMORIES.md
                "memoriesOutputPath": "${projectRoot}/CLAUDE.md",
                // false writes no memories file for Claude Code at all.
                "memories": true
            }
        }
    }
}
```

A file Sous did not write that is already at `memoriesOutputPath` is backed up to `.sous/backups/`,
with a warning, and replaced.

?> Before version 1.1.0 the recipes' memories went into the root `CLAUDE.md`. A project upgraded
from then is asked once, by the first command it runs (or by `sous migrate`, `sous doctor` or `sous upgrade`),
whether to move them to the new file (the default) or keep them in `CLAUDE.md`
(`sous migrate --answer claude-code.memories=keep`).

A JSON config may set `"$schema"` to bind the `sous.config.schema.json` artifact shipped with
sous for editor autocompletion; sous accepts and ignores the key.

?> Configs use `${var}` syntax. Template files use LiquidJS double-brace syntax instead; the two
are resolved at different stages and never mix.

### The project's own recipes

`projectRecipes` says where the project keeps recipes of its own, which every build reads from the
working tree with no subscription, release or lockfile entry. See
[Your project's own recipes](project-recipes.md).

- `projectRecipes.paths` (`string[] = [".sous/recipes/*"]`): folders or glob patterns, relative to
  the project root. A matched folder holding a recipe manifest is a recipe; any other matched
  folder is searched for recipe folders beneath it (never inside a recipe, `node_modules`, or a
  folder whose name starts with a dot). `[]` turns the project's own recipes off.
- `projectRecipes.exclude` (`string[] = []`): recipes to leave out. Each entry is a namespace (every
  recipe in it), a `namespace/recipe` key, a glob over keys, or a regular expression between two
  slashes; the same forms as `recipes.memories.exclude`, plus bare namespaces.

```jsonc
{
  "projectRecipes": {
    "paths": [".sous/recipes/*", "tools/agent-recipes"],
    "exclude": ["tooling/draft-*"]
  }
}
```

The repository name `project` is reserved for these recipes, so a `repos.project` entry is an
error.

## Templates and the `.tpl.` convention

A file's own name decides whether sous renders it, every time. A file with `.tpl.` in its name is rendered
through LiquidJS and lands with that segment stripped, so `SKILL.tpl.md` compiles to `SKILL.md`; a file
without it is never rendered, however much it looks like a template, even when a template includes it. A
`.tpl.` file included from a plain file still renders, by its own name, before its text is placed. The
convention applies to `entryPoint` and `entryGlob` targets alike, and to the files a recipe brings into your
project.

A file that is not a template and includes nothing is copied byte for byte, so an image or any other binary
file reaches the project unchanged. A source file that is executable gives an executable output, templated or
not (`probe-info.tpl.py` as well as `run.sh`).

A target in `compilation.targets` may set `verbatim` (`boolean = false`). With `true`, each source is written byte
for byte: never rendered, even when its name holds `.tpl.`, never read for include lines, and its output keeps
its name, `.tpl.` included. A template that includes such a file gets its text as written. Sous sets it itself
on the targets of a recipe's files that a copy marks `verbatim: true` (see
[Copy files from elsewhere in the repository](repositories-authoring.md#copy-files-from-elsewhere-in-the-repository)).

```jsonc
{ "compilation": { "targets": [
    { "entryGlob": "${projectRoot}/vendor-docs/**/*", "verbatim": true,
      "outputs": [{ "destinationDir": "${projectRoot}/.claude/skills/vendor/references" }] }
] } }
```

## Outputs and the files a build writes

Each output of a target writes one file per source: `destinationFile` names it, or `destinationDir` mirrors
the source's path under the glob's base (or `globBase`) inside it. An output may also say which harness it
belongs to, with `harness` (`"claude-code"`, `"codex"`); a template reads it as `harness.id`. The plugins that
write a harness's skills and memories set it.

Sous lists every file a build writes while it builds the config, matching each `entryGlob` against the disk
then, and keeps the list under `compilation.files`, one entry per output of each source. The compiler writes
exactly what that list holds, so `sous config get compilation.files` shows what a build will write, and
`--layers` names the `compiler.files` contributor that listed them:

```jsonc
// sous config get compilation.files (excerpt)
[
    {
        "target": "1",
        "targetIndex": 1,
        "source": "/home/me/app/prompts/skills/review/SKILL.tpl.md",
        "output": 0,
        "destination": "/home/me/app/.claude/skills/review/SKILL.md"
    }
]
```

Sous sets `compilation.files` and `compilation.listing` (what went wrong listing them, such as a glob that
matched nothing, reported when a build runs); anything written there in a config file is replaced. A file
added or removed under a glob target's folder is picked up by the next command, and `sous build --watch`
rebuilds the config when it sees one.

To write an output only under a condition, put a [config expression](#config-expressions) on the output
itself. The output setting `_if` was removed; a config that still uses it is refused with the `$if` to write
instead. `sous migrate` (and `sous doctor` and `sous upgrade`) runs a migration that rewrites it for you in a `.json`, `.jsonc` or
`.yaml` config file, changing only that output; for a config written as JavaScript or TypeScript it lists each
`_if` with its line and the expression to write. An `_if` on a variable named `env` or `host` is left for you,
since an expression reads those names as sous's own values:

```jsonc
"outputs": [
    {
        "$if": {
            "expr": "stage == 'prod'",
            "then": { "destinationFile": "${projectRoot}/prod.md" }
        }
    }
]
```

### Variables by output path

`compilation.varOverrides` sets variables for every output whose path matches a pattern, including outputs a
plugin or a recipe adds. Each rule has `match`, an optional `exclude`, and `_vars`. `match` and `exclude` each
take one entry or a list, and an entry is a glob, or a regular expression when written between two slashes
(the convention `recipes.memories.first` uses):

```js
compilation: {
    varOverrides: [
        {
            match: "${projectRoot}/.claude/**",
            exclude: [
                "${projectRoot}/.claude/desktop.md",
                "/\\.local\\./",
            ],
            _vars: { tool: "claude" },
        },
        {
            match: "${projectRoot}/.codex/**",
            _vars: { tool: "codex" },
        },
    ],
},
```

- A rule's variables win over the output's own `_vars`, so a project can change a variable on outputs it did
  not write.
- When several rules match one output, a later rule wins for a variable both set; a variable only one rule
  sets is kept. Your own config files apply after plugins and recipes, so your rules win over theirs.
- A rule matches the path Sous planned to write. A transform (a function a plugin attaches to an output) runs
  after rendering and may rename the file; the rule still matched the path from before it.
- A glob is matched against the absolute path, and a relative one is relative to the project root. A regular
  expression is tested against the absolute path, written with `/`.

The variables a rule set show on each matching entry of `compilation.files`, as its `_vars`.

## Include syntax

Sous reads `@path` the way Claude Code reads an import, and puts the file's text where the name stands. An
`@path` counts anywhere in a line of Markdown text when the `@` starts the line or follows a space:

```markdown
@sections/context.md
- @sections/rules.md
See @docs/guide.md for details.
```

A name alone on a line is replaced by the file's whole text. A name inside a line is replaced by the file's text
with its leading and trailing whitespace trimmed, so `See @docs/guide.md for details.` reads as one sentence.

A plain path may be:

- relative to the including file (`@sections/context.md`, `@../shared/rules.md`);
- home-relative (`@~/notes/private.md`) or absolute (`@/srv/notes.md`);
- an alias from `_aliases`, by its first segment (`@myAlias/doc.md`).

The path ends at the first space (write `@my\ file.md` for a space in a name) and at the first `#`
(`@guide.md#setup` includes `guide.md`). Punctuation right after it is part of the path, so `see @guide.md.` names
a file called `guide.md.`, which does not exist. The file may be of any text type Claude Code imports (`.md`,
`.txt`, `.json`, `.yaml`, `.sh`, `.py` and about a hundred more, in any case) or have no extension (`@README`).

**A plain path that names no file is left as written, with no message**, as Claude Code does, so a mention such as
`@alice` or `@scope/package` stays text. A typo in a file name therefore does not fail the build; the text simply
does not appear.

Sous's own forms count only on a line that holds nothing else, and are checked before the plain path:

- `${var}` substituted (`@${projectRoot}/prompts/x.md`);
- a name sous or a plugin registers, written with the `#` sigil: `#project` is the project root
  (`@#project/prompts/intro.md`);
- a recipe file, written with the `~` sigil and the recipe's namespace (`@~workflow/task-files/_partials/resume.md`);
- a view: `@#memories/**/*.md` includes every active recipe's memories (see
  [Recipe memories](repositories-consuming.md#recipe-memories));
- glob syntax (`*`, `**`, `?`, `[..]`, `{a,b}`), which includes every text file it matches;
- a `?name=value` query after the path (`@part.md?mood=calm`); the query is accepted on any `.md` include path and removed before the file is looked up. Its values are not passed to the included file, which renders with the including file's own variables.

One of these forms that cannot be resolved fails the build, naming the file and the line. A glob that matches
nothing does nothing: its line is removed from the output, with no message. A glob's files come in this order: at
each folder its own files first, then its sub-folders, with the same rule inside each; names are compared one
character at a time ignoring case, with `_` before every other character and digits before letters, so
`_intro.md`, `0002-setup.md`, `0010-setup.md`, `10-setup.md`, `2-setup.md`, `apple.md`, `Zebra.md`, then
`api/routes.md`.

A recipe's template includes a file the recipe
[copies](repositories-authoring.md#copy-files-from-elsewhere-in-the-repository) from elsewhere in its repository
by the path it lands at in the recipe, relative or through `~`, as if it were in the recipe's folder; a copied
file marked `verbatim: true` is included exactly as written, frontmatter included, not rendered and not read for
include lines.

The frontmatter of every other included file is removed; the including file keeps its own. The same file may be
included in more than one place; a circular include is an error. An alias name may not start with `~` or `#`.
[Including recipe files in your own templates](repositories.md#including-recipe-files-in-your-own-templates) has
the namespace rules.

To write an `@path` as text, escape it the way you would for Claude Code: put it in backticks (`` `@docs/x.md` ``)
or put a backslash before the `@` (`\@docs/x.md`). Sous also leaves alone a name in a fenced or indented code
block, an HTML block or comment, the frontmatter at the top of the file, a link's destination or an image's text,
and an `@` that follows anything but a space (`(@x.md)`, `"@x.md"`, `name@x.md`). Sous does not escape text it
leaves in its output: a name Sous left as text is read again by Claude Code, from the output file's folder.

## Composition

The primary config is optionally extended by drop-in files: every `*.js|mjs|ts|json|jsonc|yaml`
file directly inside `.sous/conf.d/` is applied after the primary config, in the order of the
number its name starts with (`500-repos.jsonc` before `610-mac.jsonc`), and merged into it. Recipes and plugins can change the config too, and your own files are always
applied again after them, so a value you set wins. A
`.js`, `.mjs` or `.ts` file can also change the config through a `configure()` function, and a
`.patch.json` or `.patch.jsonl` file holds raw edits. [Layers and merging](config-layers.md) covers
the full semantics.

## Config expressions

A value in a JSON, JSONC or YAML config file may be an expression object, decided when sous builds
the config instead of when the file is written. The reserved keys are `$expr`, `$if`, `$elseif`,
`$else` and `$file` (each `$if` and `$elseif` may carry a `:<name>` qualifier, and `$expr` a `:<language>` one).
Liquid is the expression language. An expression can read `host.platform`, `harness.id`,
`env.<NAME>`, variables by their bare name, and recipe answers (except under `subscriptions` and
`repos`).

A subscription switched off on a Mac only:

```jsonc
// conf.d/610-mac.jsonc
{
    "subscriptions": {
        "tool-usage/automated-browser-tasks": {
            "enabled": {
                "$if": {
                    "expr": "host.platform == 'darwin'",
                    "then": false
                }
            }
        }
    }
}
```

On a Mac, `enabled` is `false`. Elsewhere the condition is false and there is no `$else`, so the key
is dropped and the subscription stays on. An expression may appear at any depth, including inside
arrays. An object mixing a reserved key with any other key is an error, so a typo such as `"$iff"`
written beside `"$if"` stops the load instead of passing through as config.

`$if` chooses between values; `$expr` computes one, and an object holding `$expr` holds no other
reserved key:

```jsonc
{
    "label": { "$expr": "host.platform | upcase" }
}
```

On Linux, `label` is `"LINUX"`.

### The forms of a condition

Each `$if` or `$elseif` key holds one or more branches. A branch is a condition and the value it
gives when the condition is true. Every key below holds one branch:

```jsonc
{
    "a": { "$if": "host.platform != 'win32'" },
    "b": { "$if": { "expr": "host.platform != 'win32'" } },
    "c": { "$if": { "expr": "host.platform != 'win32'", "then": "bar" } },
    "d": { "$if": { "$expr": "host.platform != 'win32'", "$then": "bar" } },
    "e": { "$if": { "expr:liquid": "host.platform != 'win32'", "then": "bar" } }
}
```

- `a` and `b` are the condition alone, as a string and as a block. A true condition with no `then`
  gives `true`.
- `c` is the condition and its value.
- `d` is `c` with the optional `$`: inside a block, `$expr` and `expr` mean the same, as do `$then`
  and `then`. A block holding both spellings of one key, or any other key, is an error.
- `e` names the expression's language after a colon; `liquid` is the default.

A key may also hold an array of branches, in any of those forms, tried in array order. An item with
no `expr` is a fallback: it gives its `then` when no branch before it matched. It is allowed only as
the last item of the last key in the chain, and never together with `$else`.

```jsonc
{
    "shell": {
        "$if": [
            { "expr": "host.platform == 'win32'", "then": "pwsh" },
            { "expr": "host.platform == 'darwin'", "then": "zsh" }
        ],
        "$else": "bash"
    }
}
```

### Which branch wins

JSON allows a key only once, so a name after a colon (`$if:<name>`, `$elseif:<name>`) lets one
object hold several `$if` or `$elseif` keys. Sous tries the branches in this order, and the first
whose condition is true gives the value; no later condition is evaluated:

1. `$if`, then every `$if:<name>` in name order.
2. `$elseif`, then every `$elseif:<name>` in name order.
3. Inside a key holding an array, the array's order.
4. `$else`, when nothing before it matched. With no `$else`, the key is dropped.

The order the keys are written in the file does not matter. After `$if:` and `$elseif:` the text is
always a name, never a language, and an empty name (`"$if:"`) is an error.

!> Names sort bytewise, as `conf.d/` file names do (see
[Load order](config-layers.md#load-order-and-why-your-files-win)), so `$if:10` comes BEFORE `$if:2`.
Zero-pad numbered names: `$if:02`, `$if:10`.

### What counts as true

A condition is true or false by Liquid's rules, as in a template's `{% if %}`: only `false`, `null`
and a missing value are false. The empty string `""`, the number `0` and the text `"false"` are all
true.

!> An environment variable always holds text, so `SKIP_BROWSER=false` makes `"$if": "env.SKIP_BROWSER"`
TRUE. Compare the text instead: `"$if": "env.SKIP_BROWSER != 'true'"`. The same goes for a variable
whose value is the text `"false"` rather than the value `false`.

```jsonc
{
    "enabled": {
        "$if": "env.SKIP_BROWSER != 'true'"
    }
}
```

### Conditions on the harness

A "harness" is a coding tool sous writes files for, such as Claude Code or Codex; each one is
registered by the plugin that knows it. Sous builds the config once with no harness, then once more
for every registered harness. `harness.id` is the harness of the build: `""` (the empty string) in
the build with no harness, and the harness's id in its own build. It is never `undefined`, so a
condition on it never fails as an unknown variable.

The config every command reads is the build with no harness, plus what belongs to each harness taken
from that harness's build:

- a compilation output marked with a harness (`"harness": "codex"`) comes from that harness's build,
  with the `_vars` written on it;
- a compilation target whose outputs are all marked with one harness comes whole from that
  harness's build, so a memory a condition gives one harness reaches that harness's memories file;
- a compilation target only a harness's build holds (a condition on `harness.id` left it out of the
  build with no harness, such as a recipe's skills folder excluded for every other harness) is
  added after the other targets, with only its outputs marked with that harness; a target with no
  such output is left out;
- an entry of `editor.edits` or `recipes.contents` that only a harness's build holds (a condition on
  `harness.id` put it there) is added, marked with that harness;
- everything else keeps the value of the build with no harness.

So a condition on `harness.id` takes effect in the merged config only for those lists. A setting
such as this one is `true` only in the `codex` build, which plugins acting for Codex can read, while
the merged config keeps `false`:

```jsonc
{
    "compilation": {
        "includeSourceComments": { "$if": "harness.id == 'codex'" }
    }
}
```

`sous config show --harness codex` prints the `codex` build itself. With no harness registered,
sous builds the config once.

### Values from a file: `$file`

An object whose only key is `$file` stands in for the value a file holds, anywhere a value may go:

```jsonc
// conf.d/700-rules.jsonc
{
    "_vars": {
        "banner": { "$file": "banner.txt" }
    },
    "recipes": {
        "skills": {
            "outputs": { "$file": "${projectRoot}/shared/skill-outputs.json" }
        }
    }
}
```

The path is relative to the file that holds it (a leading `~` is your home directory), and `${name}`
variables in it are filled in. A `.json`,
`.jsonc`, `.yaml` or `.yml` file gives its structured value; any other file gives its text. A file whose name
contains `.tpl.` is rendered as a Liquid template first; no other file's content is interpolated, so
`${CLAUDE_PLUGIN_ROOT}` in it arrives as it is written. Watch mode rebuilds when the file changes. In a recipe
manifest's `contents` or `edits`, the path is relative to the recipe's folder, and it may name a file the recipe
[copies](repositories-authoring.md#copy-files-from-elsewhere-in-the-repository) there from elsewhere in its
repository.

### Writing a literal `${`

Write `$${name}` where a value must hold the text `${name}` for another tool to fill in:

```jsonc
{
    "_vars": {
        "startHook": "bash \"$${CLAUDE_PLUGIN_ROOT}/scripts/start.sh\""
    }
}
```

`${startHook}` gives `bash "${CLAUDE_PLUGIN_ROOT}/scripts/start.sh"`.

## Plugins

Sous is a small engine plus plugins; the CLI, recipes, the compiler, skills, memories, Claude Code
support and the package-manager and repository-host integrations are all built-in plugins. Which
plugins load is an ordinary config key, so it may be set in any config file, a recipe's included.
There is no separate bootstrap config and no `"sous"` key in `package.json`.

- `plugins.discover` (`"dependencies" | "scan" = "dependencies"`): `"dependencies"` loads the
  built-ins, the plugins in the project's `package.json` dependencies (and the workspace root's) and
  those under `load`; `"scan"` also looks for installed plugins through the package managers.
- `plugins.load` (`string[]`): plugins to load though `package.json` does not list them.
- `plugins."<name>".enabled` (`boolean = true`): `false` keeps that plugin from loading, built-ins included.
  `<name>` is the plugin's package name, or for a plugin listed under `load`, its specifier there.
  `sous plugin disable <name>` and `sous plugin enable <name>` write it.
- `plugins.options` (`Record<string, object>`): each plugin's own options, keyed by plugin name.

```jsonc
// .sous/sous.config.jsonc
{
    "plugins": {
        "load": [
            "sous-plugin-bun"
        ],
        "sous-plugin-old-thing": {
            "enabled": false
        },
        "options": {
            "@sous-io/sous-plugin-claude-code": {
                "memoriesOutputPath": "${projectRoot}/CLAUDE.md"
            }
        }
    }
}
```

?> Before version 1.1.0 the built-in plugins were named `@sous-io/plugin-<name>`, such as
`@sous-io/plugin-claude-code`; they are now `@sous-io/sous-plugin-<name>`. A config that still uses the old
name under `plugins.options`, `plugins."<name>".enabled`, `services.replace` or `intents.replace` keeps
working, and the new name wins when both are written. The package plugins are written against moved too, from
`@sous-io/plugin-api` to `@sous-io/sous-plugin-api`; a plugin that still imports the old name keeps working
with the copy it installed.

?> In a project set up by an older sous, `sous upgrade` (or `sous migrate`) rewrites a `plugins.disabled` list
as `plugins."<name>".enabled: false` in the same file; a `.js` or `.ts` config file is named instead, for you to
change by hand.

Two more keys settle what plugins do:

- `services.replace` picks the winner when two plugins both take over the same piece of sous's
  work. Each piece has a name, such as `git.runner` (how sous runs git), and two plugins replacing
  the same one stops sous with an error until you choose one:
  `"services": { "replace": { "git.runner": "sous-plugin-fast-git" } }`. Sous then warns on every
  run that the other plugin may not work as expected.
- `budgets` changes how long a step may take before sous reports that it is slow (at the `debug`
  level, so only with `--debug`); a budget set to `false` turns that report off. `--timings` on any
  command prints how long every step took.
- `limits` (`object = {}`) changes when sous decides that plugins are stuck in a loop and stops
  with an error naming what kept repeating. Each key is a positive whole number; a key left out, or
  set to `0` or less, keeps its default:
  - `configPasses` (`10`): passes one stage of the config build may take before the config is said
    not to settle.
  - `rebuildsChanging` (`10`): rebuilds in a row that each produce a different config.
  - `rebuildsRepeating` (`5`): rebuilds in a row that produce a config already seen, which means
    plugins keep undoing each other's changes.
  - `runDepth` (`32`): commands and steps nested inside each other.
  - `sameIntentDepth` (`2`): one step calling itself again with the same input.
  - `eventDepth` (`5`): an event sent again while its own listeners are still running.

  Raise a limit only when a plugin is known to need it, for example
  `"limits": { "rebuildsChanging": 20 }` for a plugin that settles its config over many rebuilds.

`sous plugin show` lists every plugin and what it adds. Recipes may ship plugins too; see
[Recipes that ship sous plugins](repositories-authoring.md#recipes-that-ship-sous-plugins).

## Tools and launch configs

The coding agents sous builds for and starts are tools, under `tools.<id>`; `sous launch <name>` starts one
through a launch config, under `launch.<name>`.

- `tools.<id>.enabled` (`boolean`): whether the tool is on. When it is not set, the tool's plugin decides:
  Claude Code (`claude-code`) is on, Codex (`codex`) and Oh My Pi (`ohmypi`) are off. A tool no plugin knows, written under `tools`
  with a `command`, is on. While a tool is off, its plugin adds nothing: no memories file, no skills folder,
  no launch config, and no extra config build for it.
- `tools.<id>.command` (`string`), `args` (`string[]`), `promptFile` (`string`) and `headless`
  (`{ command?, args? }`): how the tool starts. A tool's plugin writes its defaults, such as
  `tools.claude-code.command: "claude"`, as config that your files override; `args` from several files are
  joined, the plugin's first.
- `launch.<name>` (`{ tool, args?, command?, promptFile? }`): a name `sous launch` takes. `tool` is a key under
  `tools`; `args` come after the tool's; `command` and `promptFile` replace the tool's. Each tool that is on has
  one named after it (`launch.claude-code: { tool: "claude-code" }`), which stays while the tool is on.

```jsonc
// .sous/sous.config.jsonc
{
    "tools": {
        "codex": { "enabled": true, "args": ["--full-auto"] },
        "aider": { "command": "aider" }
    },
    "launch": {
        "review": { "tool": "claude-code", "args": ["--model", "opus"], "promptFile": ".sous/review.md" }
    }
}
```

`sous tool` and `sous launch-config` change these settings from the command line, writing
`.sous/conf.d/540-tools.jsonc`; see the [command reference](commands.md#tool). `sous tool list` shows which
tools are on and which file set each.

## Declined recommendations

`declinedRecommendations` (`string[]`, default `[]`) lists the recipes this project said no to when a
subscribed recipe [recommended](repositories-consuming.md#recommended-recipes) them, so sous does not offer
them again. Each entry is a recipe (`namespace/recipe`) or a whole namespace (`namespace`), in canonical form.

Sous writes it to `.sous/conf.d/510-subscriptions.jsonc` when you decline a recommendation, or pass
`--decline-recommendations` to `sous subscription add` or `sous update`. `sous subscription add` with a
declined ref removes that entry. You may edit the list by hand too; once an entry is deleted, sous offers
that recommendation again the next time a subscription or an update brings it.

```jsonc
{
  "declinedRecommendations": ["quality/lint-rules", "workflow"]
}
```

## Outputs, the state file and backups

Sous records every file it writes in the state file, `.sous/sous.state.json` by default
(`compilation.stateFile` moves it), along with a hash of the content it wrote. `prune` and `clear` read
it to know which files are sous's to remove.

When a target's output already exists and sous did not write it, sous overwrites it and takes it
over by default. Set `compilation.overwriteUntracked: false` to have sous leave such a file alone
and warn instead.

Sous never destroys content it did not produce. Before it overwrites or removes a file that it did
not write, or one that was edited by hand since sous wrote it, it copies the file to
`.sous/backups/<YYYY-MM-DD>/<HHMM-SS>/<path relative to the project root>` and lists the backup in
the command's output. See [Backups before overwriting or
removing](commands.md#backups-before-overwriting-or-removing) for the details.

## Where to go next

- [Discovery and location flags](config-discovery.md): how sous finds the config, and the flags and
  environment variables that override it
- [Layers and merging](config-layers.md): the order files apply in, how values merge, the
  `configure()` function, patch files
- [Variables](config-variables.md): where `${var}` values come from, the variables sous sets
  (`projectRoot` among them), and variables that refer to other variables
- [Inspecting and validating](config-inspection.md): the `sous config` commands and the
  validation pipeline

## Rules of the road

- Hand-written config belongs in the primary file or your own `conf.d/` files. The
  `conf.d/500-*` through `conf.d/599-*` band is reserved for files the sous CLI itself writes.
  Sous edits those by key, so you may edit them too and your comments, key order and formatting
  survive; put a file of your own outside the band.
- A config problem halts sous with a `ConfigError` naming the offending file. The one exception is a
  top-level key sous does not know, which is left out with a warning (see
  [Keys sous does not know](#keys-sous-does-not-know)); `sous config validate` still fails on it.
- A path you write (in a config value, an env file, a flag such as `sous config set --file`, or the
  answer to a `path` recipe variable) may start with `~`: a lone `~` or a leading `~/` is your home
  directory (`$HOME`), so `~/notes/tasks` becomes `/home/you/notes/tasks`. `~user/...` and a `~`
  anywhere else are left as written.
