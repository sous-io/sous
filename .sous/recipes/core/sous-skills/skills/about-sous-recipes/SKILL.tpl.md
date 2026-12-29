---
name: about-sous-recipes
description: >
  YOU MUST load this skill when subscribing a project to a sous recipe, updating, switching off or
  removing one, looking up which recipes or namespaces exist or are installed, or creating or
  changing a recipe: its sous.recipe.yaml, version, variables, published files, Sous plugin or
  handlers, its depends, subscribes or recommends lists, or a partial or @~ include inside it.
user-invocable: false
license: Apache-2.0
compatibility:
  - claude
  - codex
---

# About Sous Recipes

A **recipe** is a versioned bundle of agent instructions (skills, memories, config and more) that
sous installs into every project subscribed to it. It is one folder in a recipe repository,
holding a `sous.recipe.yaml` manifest beside the files it publishes, and its identity is
`namespace/recipe` (such as `review/checklist`). For the repository around it (adding and trusting
one, the index, releasing and proposing changes), YOU MUST load `about-sous-repos`. For writing a
skill inside it, YOU MUST load `about-agent-skills`.

## Using Recipes in a Project

- `sous recipe list`, `sous recipe show <ref>`, `sous namespace list` and
  `sous namespace show <namespace>` show what the trusted repositories publish; `recipe show` also
  says what subscribing would install and ask.
- `sous subscription add <ref>` subscribes to one recipe or a whole namespace, then builds.
- `sous update [ref]` moves pins to the newest versions their ranges allow, then builds.
- `sous subscription list` shows every subscription with its pinned and newest versions;
  `sous subscription disable`, `enable` and `remove` switch one off, back on, or drop it.

An agent runs `--dry-run` first, then passes `--yes` with every answer (`--answer <name>=<value>`
or `--answers-file`) and `--accept-recommendations` or `--decline-recommendations`, since `--yes`
does not answer recommendations. YOU MUST read
[references/subscribing.md](references/subscribing.md) before running any of these commands for
the first time in a session: it covers ref forms, version ranges, every flag, and what each
command writes.

## The Manifest

The manifest is YAML or JSON, never JavaScript. A typical one:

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

- `formatVersion` is the manifest format's version; write `1`. A sous that reads only older
  versions leaves a recipe version in a newer one out.
- `namespace` and `name` are lowercase kebab-case, and `name` is unique inside the namespace.
  `namespace` is optional; one left out is worked out as for a project's own recipe (below), and
  the first release may write a `sous.namespace.yaml` to keep it fixed (`about-sous-repos`).
- `version` is an exact semantic version (see "Raising the Version"). It is optional until the
  recipe is published: a recipe with none is released as `1.0.0`, which the release writes into
  the manifest. A recipe with release tags but no version is an error.
- `description` is optional; it is copied into the index and shown by `sous recipe list`,
  `sous recipe show` and `sous repo search`.
- `contents` is what a subscriber receives: groups of `kind` (`skills`, `memories`, `config`, and
  kinds plugins add, such as `claude-code-agent`), `include` globs and optional `exclude` globs,
  relative to the recipe folder. The subscribing project decides where skills land. A recipe that
  only bundles others may leave `contents` out.
- `copies` (Sous 1.8.0 or later) brings files from elsewhere in the recipe's repository into the
  recipe, such as the project's `docs/` as a skill's reference files, or one partial several
  recipes share; `contents` still decides what is published. YOU MUST read
  [references/copies.md](references/copies.md) before writing or changing a `copies` entry, or
  diagnosing a warning about copied files.
- `requires.sous` names the Sous versions the recipe works with, as a range with plain npm
  meaning (`">=1.9.0"`, never a bare `"1.9.0"`, which means exactly that version). Set it when the
  recipe would do the wrong thing on an older sous; the manifest reference says when.
- `variables`, `depends`, `subscribes`, `recommends`, `plugin`, `requires.plugins` and `handlers` are
  described below; `edits` (changes to files the recipe does not own, such as
  `.claude/settings.json`) is in the manifest reference; `submissions` is in `about-sous-repos`.

A file whose name contains `.tpl.` is rendered through LiquidJS and loses the `.tpl.`; every other
file is copied as it is. YOU MUST load `about-liquid-templates` before deciding which a file needs.

[references/manifest.md](references/manifest.md) holds the rest: unknown and `x-` keys, every
content kind, `$if` expressions and inline content in `contents`, what a `config` file may set,
`edits`, and every way to name another recipe. YOU MUST read it before adding a `config`, `edits`
or non-`skills` group, or naming a recipe in another repository.

## The Project's Own Recipes

A project can keep recipes of its own, under `.sous/recipes/` by default (the config key
`projectRecipes.paths`, a list of folders or globs relative to the project root;
`projectRecipes.exclude` leaves some out). Every build uses them from the working tree, with no
subscription, release, version raise or lockfile entry, under the reserved repository name
`project`. Their manifests MAY leave out `namespace` and `version`.

- A namespace the manifest leaves out is worked out: the nearest `sous.namespace.yaml` above the
  recipe that sets a `name`, else the first folder under the path that found it
  (`.sous/recipes/tooling/review-helpers` gives `tooling`), else the project's own name (its sous
  config's `name`, its `package.json`, its git `origin`, its folder).
  `sous recipe show project:<namespace>/<recipe>` says which.
- A project recipe with the same key as a subscribed recipe replaces it, and every build says so.
- Its `depends` and `subscribes` may name recipes in the project's trusted repositories; sous pins
  them in the lockfile with the project recipe as their holder.
- Its plugin and handlers run with no trust question.
- It is published only when the project's own `sous.repo.yaml` lists it (a folder or a glob such
  as `.sous/recipes/*`), through `sous repo release`, which offers to create that file when there
  is none (`--create-manifest`).

The rest of this skill applies to it as to any recipe, except "Raising the Version", which applies
only once it is published.

## Raising the Version

Every change to a published recipe raises its version, in the same change:

- **patch** for wording and fixes;
- **minor** for new files or a new optional variable;
- **major** for anything that breaks an existing subscriber: removing or renaming a file, renaming or
  removing a variable, or tightening a variable's validation.

NEVER raise a recipe's major version without asking the user first, even when the rules above call
for it. Ask before the change is proposed: the user may prefer a change that avoids the break
(keeping the old name beside the new one, for example) over a major release. Ruling by the sous
maintainer:

> "never increment a major without asking me first"
>
>   -- **Luke Chavers** in an agent session (2026-12-05)

The version rises once per release, by the largest step any change in it needs. Example:
`review/checklist` is at `1.2.0`, its last tag. One pull request fixes a typo (a patch) and adds a
command (a minor). The manifest goes to `1.3.0`, once.

A contributor proposing a change edits `version` by hand. A maintainer releasing from the
repository itself may instead run `sous repo release --bump <level>`, which raises every changed
recipe whose version still equals its last tag; a version already raised is left alone. A proposal
MUST NOT carry the published data that release writes (`sous.index.json`, or the `published:`
block of `sous.repo.yaml`): `sous repo submit` refuses it. `about-sous-repos` covers both commands,
and retiring, renaming or moving a whole recipe, which is not a version raise.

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

The rules every definition follows:

- `name`, `type`, `prompt`, `description` and `example` are REQUIRED. The description says, in
  full sentences, what the setting is for, what the default does, and what else is acceptable.
- Every variable MUST either provide a conservative default (the answer that does the least harm
  when the project never chose one: a setting for whether the agent may merge pull requests on its
  own defaults to "only when asked", never to "always"), or every known use of it MUST handle a
  missing value, so that the result tells the agent what is missing and how to make it whole.
  A missing value MUST NEVER produce a broken command, a wrong path, an invalid file, or text that
  reads as if the value were known. Sous itself allows a variable with no default: this is a rule
  for agents, so never add a release check or a schema change to enforce it.
- In a template, test {% raw %}`{% if v == blank %}`{% endraw %} or `!= blank`, never a bare
  {% raw %}`{% if v %}`{% endraw %}: an unanswered variable is undefined, and an empty answer `""`
  passes a bare `if`. [references/variables-without-a-default.md](references/variables-without-a-default.md)
  shows five template cases, and the rules for hooks, scripts, plugin code and recipes passing a
  value on.
- A secret (`secret: true`) is scoped `local` when `scope` is left out, and one declared
  `scope: shared` is refused; `scope: local` keeps any answer that belongs to one person or
  machine out of the committed `.sous/.env`.
- To read a variable another recipe defines, list that recipe under `depends` and do not redefine
  it; branch on it in the template rather than telling the agent to look the setting up.

[references/variables.md](references/variables.md) describes every field (`required`,
`priority`, `allowEmpty`, `scope`, `secret`, `env`, `validate`) and what happens when several
recipes define one name. YOU MUST read it before adding or changing a definition.

## Depends, Subscribes and Recommends

The three lists name other recipes, and they do different things:

- `depends` makes the other recipe a **library** for this one. It is fetched and pinned, and its
  files can be included from this recipe's templates, but its files never reach the subscriber's
  output.
- `subscribes` is a **co-subscription**. The other recipe's files land, as if the project had
  subscribed to it too.
- `recommends` is an **offer**. Sous asks the subscriber about each recommended recipe, showing its
  `reason`, and subscribes to it only on a yes; a no is remembered, and never asked again.

Under `depends` or `subscribes`, the other recipe's questions are asked, and its answers are in
this recipe's templates. A bare `namespace/recipe` names a sibling in the same repository, with
the same major version unless an `@` range says otherwise; a recipe in another repository is named
by its location, such as `github://example-org/team-recipes/review/wording@^1.0`
([references/manifest.md](references/manifest.md) has every form).

A bare sibling ref with no range is fixed at release to `^<the sibling's version at release>`, and
a published version's range never changes. So when a recipe moves to a new major version, every
sibling that names it MUST be released again too, or projects cannot resolve the older sibling's
range. For example, `team/bundle` names `team/helper` with no range while `team/helper` is at
1.4.0; `team/helper` moves to 2.0.0; until `team/bundle` is released again, its published range
stays `^1.4.0`.

A `recommends` entry is a ref, or `{ ref, reason }`. Use it for a recipe that makes this one work
better but that a subscriber could do without, and keep `subscribes` for what this recipe needs.
The `reason` tells the subscriber what the other recipe adds and when to skip it, point first:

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

## Code in a Recipe

A recipe MAY ship a Sous plugin (`plugin`), require plugins from npm (`requires.plugins`), and list
**handlers** (`handlers`): functions sous runs to check prerequisites, configure, act around a
build, clean up on removal, or migrate after a version change. Each is one self-contained bundled
file, since sous never runs `npm install` for a recipe, and runs only from a trusted repository or
the project's own recipes; a recipe held only through `depends` runs none of it. YOU MUST read
[references/plugins-and-handlers.md](references/plugins-and-handlers.md) before adding any of
them.

## Shipping Memories

A memory is a fragment of an agent's always-loaded instructions. Publish one with a `contents`
group of `kind: memories`, for example `include: [memories/**/*.md]`; name a file `*.tpl.md` when
it needs the subscriber's answers. The recipe never says where a memory lands. The Sous plugin for
each coding agent compiles one memories file that agent reads in every session
(`.claude/rules/SOUS-MEMORIES.md` for Claude Code, `AGENTS.override.md` for Codex,
`.agents/rules/SOUS-MEMORIES.md` for Oh My Pi), whose default
source holds the line `@#memories/**/*.md`, which includes the memories of every recipe the
project holds directly (each at `#memories/<namespace>/<recipe>/<path>`). A recipe held only
through `depends` contributes none, and the subscriber's build warns about a published memory no
output includes.

## Includes and Partials

A line holding only `@~<namespace>/<recipe>/<path>`, starting at the first column, includes that
file from a recipe at its pinned version. Inside a recipe it resolves only against the recipe
itself and the recipes it lists under `depends` or `subscribes`; the path may not be absolute or
contain `.` or `..` segments, and `notes.md` also finds `notes.tpl.md`. Any part may be a glob,
which includes every match. A line inside a fenced code block is never an include, and a line that
looks like an include but cannot be read as one fails the build. `about-liquid-templates` covers
every include form.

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
change it, run `sous repo contribute core/sous-skills`.

- Source Path: {{ sousTemplatePath }}
