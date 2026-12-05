---
name: about-sous-recipes
description: >
  YOU MUST load this skill when creating or changing a sous recipe: its sous.recipe.yaml, its
  version, the variables it asks for, the files it publishes, a Sous plugin it ships or requires,
  its depends, subscribes or recommends lists, or a partial or @~ include inside it.
user-invocable: false
license: Apache-2.0
compatibility:
  - claude
  - codex
---

# About Sous Recipes

A **recipe** is a versioned bundle of agent instructions that sous installs into every project
subscribed to it. It is one folder in a recipe repository, holding a `sous.recipe.yaml` manifest
beside the files it publishes. For the repository around it (the repo manifest, the index,
releasing and proposing), YOU MUST load `about-sous-repos`. For writing a skill inside it, YOU MUST
load `about-agent-skills`.

## The Manifest

The manifest is YAML or JSON, never JavaScript. A key sous does not know is skipped with a warning (a
sous older than 1.2.0 refuses it instead); extension keys starting with `x-` are carried through
with no warning. A typical one:

```yaml
formatVersion: 1
namespace: review
name: checklist
version: 1.2.0
description: >-
  A pre-merge review checklist, with a command that walks a change through it.
depends:
  - review/wording
contents:
  - kind: skills
    include:
      - skills/**/*
```

The fields in that example:

- `formatVersion` is always `1`.
- `namespace` is optional; one left out is worked out as for a project's own recipe (below), and
  the first release may write a `sous.namespace.yaml` to keep it fixed (`about-sous-repos`). `name`
  is unique inside the namespace. Both are lowercase kebab-case, and together (`review/checklist`)
  they are the recipe's identity.
- `version` is an exact semantic version (see "Raising the Version"). It is optional until the
  recipe is published: a recipe with none is released as `1.0.0`, which the release writes into
  the manifest. A recipe with release tags but no version is an error.
- `description` is optional; it is copied into the index, and shown by `sous recipe list` and
  `sous repo search`.
- `contents` is what a subscriber receives: one group per kind (`skills`, `memories`, `prompts` or
  `config`), each with `include` globs and optional `exclude` globs, relative to the recipe folder.
  The subscribing project decides where skills land (its config, and the Sous plugin for each
  coding agent it uses, such as the built-in Claude Code plugin); memories reach its instruction
  files as described in "Shipping Memories" below, and nothing takes prompts yet. A `config` file
  is added to the project's config, and the project's own config files are applied after it, so
  the project always wins. It MUST be `.json`, `.jsonc`, `.yaml` or
  `.yml`, and every key outside `_aliases`, `_vars`, `compilation`, `plugins`, `recipes`,
  `runtimeContext`, `store` and `varMappings` is dropped with a warning. Its `_vars` MUST NOT set
  `projectRoot`, which sous sets itself (to the directory holding `.sous/`); setting it is an error. A recipe that only bundles others
  may leave `contents` out. A release records each item the groups match (a skill by its folder, a memory
  or prompt by its path without extensions), so a subscriber's `sous update` and build list which skills,
  memories and other files a new version adds, updates and removes; renaming a skill's folder reads there
  as one removed and one added.
- `plugin` and `requires` are described in "Shipping Sous Plugins" below.
- `edits` declares editor edits the recipe makes to a subscriber's files (for example adding to
  `permissions.deny` in `.claude/settings.json`); see `docs/markdown/editing-files.md`.
- `depends`, `subscribes`, `recommends` and `variables` are described below; `submissions` is in
  `about-sous-repos`.

A file whose name contains `.tpl.` is rendered through LiquidJS and loses the `.tpl.`; every other
file is copied as it is. YOU MUST load `about-liquid-templates` before deciding which a file needs.

## The Project's Own Recipes

A project can keep recipes of its own, under `.sous/recipes/` by default (the config key
`projectRecipes.paths`, a list of folders or globs relative to the project root;
`projectRecipes.exclude` leaves some out). Every build uses them from the working tree, with no
subscription, release, version raise or lockfile entry, under the reserved repository name
`project`. Their manifests MAY leave out `namespace` and `version`.

- A namespace the manifest leaves out is worked out: the nearest `sous.namespace.yaml` above the
  recipe that sets a `name`, else the first folder under the path that found it
  (`.sous/recipes/tooling/review-helpers` gives `tooling`), else the project's own name (its sous
  config's `name`, its `package.json`, its git `origin`, its folder). `sous recipe show
  project:<namespace>/<recipe>` says which.
- A project recipe with the same key as a subscribed recipe replaces it, and every build says so.
- Its `depends` and `subscribes` may name recipes in the project's trusted repositories; sous pins
  them in the lockfile with the project recipe as their holder. A bare `namespace/recipe` means a
  project recipe first.
- Its plugin and handlers run with no trust question.
- It is published only when the project's own `sous.repo.yaml` lists it (a folder or a glob
  such as `.sous/recipes/*`), through `sous repo release`, which offers to create that file when
  there is none (`--create-manifest`).

The rest of this skill applies to it as to any recipe, except "Raising the Version", which applies
only once it is published.

## Raising the Version

Every change to a published recipe raises its version, in the same change. Versions are semantic:

- **patch** for wording and fixes;
- **minor** for new files or a new optional variable;
- **major** for anything that breaks an existing subscriber: removing or renaming a file, renaming or
  removing a variable, or tightening a variable's validation.

NEVER raise a recipe's major version without asking the user first, even when the rules above call
for it. Ruling by the user (2026-12-05): "never increment a major without asking me first". Ask
before the change is proposed: the user may prefer a change that avoids the break (keeping the old
name beside the new one, for example) over a major release.

The version rises once per release. When several changes to one recipe travel together, it rises
once, by the largest step any of them needs. A version already raised past the recipe's last tag
is left alone by every later release run.

A contributor proposing a change edits `version` by hand. A maintainer releasing from the
repository itself may instead commit the change and run
`sous repo release --recipe <namespace>/<recipe> --bump <level>` (`patch` by default, `minor`,
`major` or `prerelease`), which raises every changed recipe in scope whose version still equals its
last tag and commits the raise together with the published data. A proposal MUST NOT carry that
published data change, because `sous repo submit` refuses one that edits it (`sous.index.json`, or
the `published:` block of `sous.repo.yaml`); `about-sous-repos` describes the rest of that run.

Example: `review/checklist` is at `1.2.0`, its last tag. One pull request fixes a typo (a patch) and
adds a command (a minor). The manifest goes to `1.3.0`, once.

Renaming, removing or moving a whole recipe is not a version raise: the old recipe is retired in
its repository's `sous.repo.yaml`, which may name its replacements (`about-sous-repos`, "Retiring
or Moving a Recipe").

## Variables

A recipe that needs a value from the project declares a **definition**; the project stores the
answer in its env files, and a `.tpl.` file renders it by the definition's name.

```yaml
variables:
  - name: reviewNotesDir
    type: path
    prompt: Where should review notes be kept?
    description: >-
      The checklist command writes one note per branch into this directory. The
      default keeps them inside the project's .sous directory. Any path works,
      relative to the project root or absolute.
    example: docs/review-notes
    default: .sous/review-notes
    scope: shared
```

The fields in that example, and the ones it leaves out:

- `name` is camelCase. `type` is `string`, `number`, `boolean`, `enum`, `path` or `url`; an `enum`
  MUST list its options under `validate.enum`. `required` defaults to true.
- `description` and `example` are REQUIRED; a manifest missing either is refused. The description
  says, in full sentences, what the setting is for, what the default does, and what else is
  acceptable; the `prompt` is one plain question. An example is only shown beside the question,
  never stored or offered as an answer; a `default` is the answer of last resort. Both MUST fit the
  declared type.
- Every variable MUST either provide a conservative default (the answer that does the least harm
  when the project never chose one: a setting for whether the agent may merge pull requests on its
  own defaults to "only when asked", never to "always"), or every known use of it MUST handle a
  missing value. Handling means more than still working: the result tells the agent what is
  missing and how to make it whole, in this order of preference:
  1. the agent works the value out itself, and says so;
  2. the agent offers to find the value and fill the answer in for the user
     (`sous vars ask <name> --answer <name>=<value>`, then a build);
  3. only when the user alone can supply it (a secret, a personal choice), the agent asks the user
     and points at `sous vars ask <name>`.

  A missing value MUST NEVER produce a broken command, a wrong path, an invalid file, or text that
  reads as if the value were known. Sous itself allows a variable with no default (`default` is
  optional): this is a rule for agents, so never add a release check or a schema change to enforce
  it. In a template, test {% raw %}`{% if v == blank %}`{% endraw %} or `!= blank`, never a bare
  {% raw %}`{% if v %}`{% endraw %}: an unanswered variable is undefined, and an empty answer `""`
  passes a bare `if`. [variables-without-a-default.md](references/variables-without-a-default.md)
  shows five template cases, and the rules for hooks, scripts, plugin code and recipes passing a
  value on.
- `priority` (`standard` when absent, or `high`) decides whether `sous subscription add` and
  `sous update` ask the variable. A `standard` variable whose default fits is not asked: its default
  is used, not stored, and listed under "Defaults used". A `high` variable is asked even when it has
  a default (offering it) and even when it is optional. Mark a variable `high` when the subscriber
  should confirm its default, for example a placeholder such as `my-team` that every project is
  expected to replace. Only sous 1.4.0 or later reads `priority`, and `sous repo release` warns
  about every recipe that uses it. When several recipes define one name, it is `high` if any
  definition is.
- `allowEmpty: true` makes an empty answer (`NAME=""`) valid. Without it an empty answer is not
  valid, for an optional variable too: it is refused when given up front, Enter with nothing typed
  skips an optional question, and an empty value already stored counts as unanswered (the build
  warns). So `""` reaches a template only for a variable with `allowEmpty: true`; set it only when
  "deliberately empty" means something other than "not answered". When several recipes define one
  name, empty is allowed only if every definition allows it. Only sous 1.5.0 or later reads it,
  and `sous repo release` warns about every recipe that uses it; taking it away is a major bump.
- `scope: local` stores the answer in the gitignored `.sous/.env.local`; use it for anything that
  belongs to one person or one machine. `scope: shared`, the default, stores it in the committed
  `.sous/.env`.
- `secret: true` hides the value wherever sous prints it. A secret MUST also set `scope: local`
  explicitly; a secret left at the default scope is refused.
- `env` names the environment variable the answer binds to, for example to reuse a `GITHUB_TOKEN`
  the environment already carries. Left out, it is `SOUS_VAR_` plus the name in upper snake case
  (`reviewNotesDir` becomes `SOUS_VAR_REVIEW_NOTES_DIR`). Two definitions of different names MUST
  NOT claim the same environment variable.
- `validate` takes `pattern`, `minLength`, `maxLength`, `min`, `max` and `enum`. Within a major
  version a definition MAY only loosen; tightening is a major bump, because an answer a project
  already stored may stop fitting, and `sous vars ask` then asks it again.

A template may also read a variable another recipe defines. List that recipe under `depends`, so
the variable is there wherever this recipe is, and MUST NOT redefine it; branch on it in the
template rather than telling the agent to look the setting up (`about-liquid-templates` shows how).

When two recipes do define one name, the project is asked one question built from the strictest
combination: secret, `local`, required or `high` priority if any definition is, an empty answer allowed only if
every definition allows it, and only the values every definition accepts. When no value can satisfy both (different types, no shared `enum` option), each recipe is
asked separately under its recipe-scoped name.

## Depends, Subscribes and Recommends

The three lists name other recipes, and they do different things:

- `depends` makes the other recipe a **library** for this one. It is fetched and pinned, and its
  files can be included from this recipe's templates, but its files never reach the subscriber's
  output.
- `subscribes` is a **co-subscription**. The other recipe's files land, as if the project had
  subscribed to it too.
- `recommends` is an **offer**. Sous asks the subscriber about each recommended recipe, showing its
  `reason`, and subscribes to it only on a yes; a no is remembered, and never asked again.

Under either list, the other recipe's questions are asked, and its answers are in this recipe's
templates.

Each entry names its target by where it lives:

- a bare `namespace/recipe` (or `namespace` for all of it) for a sibling in the same repository.
  With no range it means `^<the sibling's version at release>`, the same major version. An `@`
  range follows npm's rules and MAY be exact (`workflow/qa-helper@1.2.0`) when this recipe needs
  certainty; the subscribing project's lockfile is the only thing that pins an exact version.
- a location for a recipe in another repository, such as
  `github://example-org/team-recipes/review/wording@^1.0`, an HTTPS or SSH URL, or a URL copied
  from the browser. A ref is stored and printed as its published identity (namespace and recipe),
  never as a folder path. Any spelling that settles to one identity is accepted, including a
  folder path or a pasted browser URL; `sous repo release` settles one that needs the other
  repository's index, and fails rather than guess.

`local://` locators and `repo:` short names are refused: both are one project's private view of a
repository, and a published manifest is read everywhere.

A `recommends` entry is a ref, written as above, or `{ ref, reason }`. Use it for a recipe that makes
this one work better but that a subscriber could do without, and keep `subscribes` for what this
recipe needs. The `reason` tells the subscriber what the other recipe adds and when to skip it; put
the point in its first sentence, because a long one is shortened when shown.

```yaml
recommends:
  - quality/lint-rules
  - ref: quality/test-coverage
    reason: >-
      /review flags untested changes much more precisely when the coverage skill is present. Skip
      it if your project has no test suite.
```

A recommended recipe may be missing, because the subscriber declined it: this recipe MUST NOT
include its files or read its variables, and its instructions MUST read correctly without it. A
sous older than 1.2.0 refuses a manifest holding `recommends`, and `sous repo release` warns about
every recipe that uses it.

## Shipping Sous Plugins

A recipe MAY ship a Sous plugin (code that extends sous itself, for example to add a Liquid
filter), and MAY install tool plugins (a plugin for a coding agent tool, such as a Claude Code
plugin).

A recipe's plugin is ONE self-contained bundled file, since sous never runs `npm install` for a
recipe; the same holds for every helper script a recipe ships. A `.d.ts` file beside it is
optional; sous copies it into the subscriber's `.sous/types/`, so other plugins in that project
get its types.

```yaml
plugin:
  bundle: plugin/index.js
  types: plugin/index.d.ts
```

Sous loads the plugin while it builds the subscriber's config, and only from a trusted
repository or the project's own recipes: nothing inside a repository runs before it is trusted. A recipe held only through
`depends` is a library and adds nothing to the subscriber, so its plugin NEVER loads.

A recipe can also require plugins from npm, each with a version range:

```yaml
requires:
  plugins:
    sous-plugin-claude-code: "^1.0.0"
```

`sous subscription add` refuses such a recipe while a required plugin is missing or outside its
version range. Run in a terminal, it offers to install the plugin; `--install-plugins` installs it
without asking. If a required plugin later goes missing, the build fails and names the plugin and
the command that installs it.

## Shipping Memories

A memory is a fragment of an agent's always-loaded instructions. Publish one with a `contents`
group of `kind: memories`, for example `include: [memories/**/*.md]`. A plain `.md` file is copied
as it is; name a file `*.tpl.md` when it needs the subscriber's answers. The recipe never says where
a memory lands. A subscribing project can include the memories of every recipe it holds directly
with one line, `@#memories/**/*.md`, at the virtual path `#memories/<namespace>/<recipe>/<path>`
(the path being relative to the pattern's static base). The Sous plugin for a coding agent also
compiles one memories file that agent reads in every session (`.claude/rules/SOUS-MEMORIES.md` for
Claude Code, `AGENTS.override.md` for Codex), whose default source holds that line, so the active
recipes' memories reach the agent without a line of the subscriber's own. A recipe held only through `depends` is a library and
contributes none, and the subscriber's build warns about a published memory no output includes.

## Includes and Partials

A line holding only `@~<namespace>/<recipe>/<path>.md`, starting at the first column, includes that
file from a recipe at its pinned version. Inside a recipe it resolves only against the recipe
itself and the recipes it lists under `depends` or `subscribes`; the path may not be absolute or
contain `.` or `..` segments, and it MUST end in `.md` (`notes.md` also finds `notes.tpl.md`). Any
part may be a glob, which includes every match. A line inside a fenced code block is never an
include, and a line that looks like an include but cannot be read as one fails the build.

A **partial** is a short piece of text several skills share, kept in the recipe's `_partials/`
folder beside `skills/`. As long as no `contents` glob covers `_partials/`, it is never installed on
its own; it reaches a project only inside the skills that include it:

```markdown
What to review: $ARGUMENTS

@~review/checklist/_partials/review-rules.md
```

A file's own name decides whether it renders: a `.tpl.` file always renders as Liquid, and any other
file never does, wherever it is included from. So a partial that uses template variables MUST be named
`*.tpl.md`, and it renders with the including output's variables in every file that includes it. For
example, a partial holding
`{% raw %}Task files live in {{ taskFileRoot }}.{% endraw %}` renders with the project's answer wherever it is included.

## Source for this Skill

This skill comes from the `core/sous-skills` recipe, installed by sous from a recipe
repository. It was compiled from a template, so edit the source, never this output file. To
change it, propose the change to `sous-io/sous`, under `.sous/recipes/core/sous-skills/`.

- Source Path: {{ sousTemplatePath }}
