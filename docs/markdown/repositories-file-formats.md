# Repository File Formats

The reference for every file and config key in the Repositories system; the pages explaining how to use them
are listed at the end. You write the repository manifest and one recipe manifest per recipe; sous writes the
rest: the published index, a project's lockfile, the marker on a store entry, and the links map.

Every one carries `formatVersion` (the repository manifest and a namespace file may leave it out). Each
file format has a version of its own, and every one is at version 1. A format's version goes up only when an
older sous, reading a file in the new version, would do the wrong thing by leaving out what it does not know
(see [Content sous does not know](#content-sous-does-not-know)). An older sous then refuses the file, changes
nothing, and names the fix:

```text
Error: The file /work/app/.sous/sous.lock.json is written in Lockfile Format Version 2, and this Sous (version 1.8.3) reads Lockfile Format Version 1 at the newest. Sous did not change the file. Run "sous upgrade" to install a newer Sous.
```

?> Both hand-written manifests are YAML or JSON, never JavaScript: `.yaml`, `.yml`, `.json` or `.jsonc`
(both JSON forms allow comments and trailing commas). Two in one directory is an error, not a first-match
win. Every path in a manifest is checked: absolute paths, backslashes, `.` or `..` segments, empty segments
and trailing slashes are refused. The one exception is a pattern of a copy with `relativeTo: recipe`, which may
start with `..` segments ([Copies](#copies)).

## Content sous does not know

Every file on this page is read the same way, so that a file written for a newer sous still works in an
older one:

- **A key sous does not know is ignored**, at any depth: sous leaves it out and reads the rest of the file.
  It is never an error. A misspelled key (`exlude:`) is ignored the same way, which is why sous reports it
  (below), and why `sous repo release --check` fails on one.
- **An entry sous cannot read is left out alone**, in the lists and maps whose entries stand on their own:
  the index's `namespaces`, `recipes`, `retired`, each recipe's `versions`, and each version's `contents` and
  `recommends`; the recipe manifest's `contents`, `copies` and `recommends`; the lockfile's `repos`, `recipes` and
  each recipe's `pins`; the links map's `links`. An entry with a value sous does not recognize, or missing a
  field it needs, is left out, and the rest are read. Anywhere else, a value sous cannot read makes the
  whole file unreadable, with an error naming the file and the path of the value.
- **Keys starting with `x-` are extension keys.** Sous leaves them out like any key it does not know, and
  never reports them. [The one sous reads](repositories-authoring.md#declare-the-variables-a-recipe-needs)
  is `x-intentional`, which `sous repo release` reads from a variable definition.
- **A file sous rewrites keeps what it did not recognize.** When sous writes the lockfile, the index, a
  repository manifest's `published:` block, a store entry's marker or the links map, every key and entry it
  left out while reading goes back where it was (an entry in a list goes back only while the rest of the
  list is unchanged), and so do the `x-` keys.
- **A file in a newer format version is never changed.** A newer lockfile stops `sous build`,
  `sous update` and `sous subscription add` with the message above. A store entry whose marker is newer is
  used read-only when its hash matches the lockfile's pin, and is never rewritten, removed or collected
  (`sous repo gc` counts it as kept). A newer links map stops the commands that build, and
  `sous repo link` and `sous repo unlink` refuse to write it.

What sous says about what it left out depends on who can fix the file:

- **A file you wrote in this project** (a manifest of one of the project's own recipes, or a repository
  manifest inside the project): a warning on every command that reads it. The project config and its
  `conf.d` layers are covered in [The config file](configuration.md#keys-sous-does-not-know).
- **A file someone else published** (a subscribed recipe's manifest, a repository's manifest or index):
  nothing in a normal run; one debug line each, shown by `--debug`.
- **A file sous writes** (the lockfile, a store entry's marker, the links map): nothing in a normal run;
  one debug line each.

```text
Warning: The recipe manifest at .sous/recipes/lint/sous.recipe.yaml has the key "exlude" in contents[0], which this version of Sous (1.8.3) does not know, so it was ignored. It is a typo, or a key a newer Sous reads.
```

Sous 1.7.0 and earlier read less leniently: they refuse an unknown key in every file but the recipe
manifest (read leniently from 1.2.0) and the index (from 0.2.26).

## Refs: how anything is named

```text
ref := [ repo ":" ] namespace [ "/" recipe [ "@" range ] ]
```

So `workflow` is a whole namespace, `workflow/task-files@^1.2.0` one recipe constrained to a range (npm's
rules; namespaces are not versioned), and `the-pantry:workflow/task-files` that recipe in a named
repository. Only a consuming project writes the `repo:` qualifier; it is that project's own label.

| Thing | Shape |
|-------|-------|
| Repository short name, namespace, recipe name | lowercase kebab-case |
| Recipe key | always both segments, `namespace/recipe` |
| Repository identity | the host, then the path it lives at, lowercased |
| Variable name, environment variable name | camelCase, and upper snake case |
| Content hash | `sha256-` and 64 lowercase hex characters |
| Timestamp | ISO 8601 |

## `sous.repo.yaml`: the repository manifest

Sous looks for it at the repository root, then in the repository's `.sous/` directory; when both hold
one, the one at the root is used.

```yaml
formatVersion: 1                    # optional; 1 when given
name: qa-recipes                    # optional suggested short name; a project records its own
namespaces:                         # optional: descriptions only
  workflow:
    description: Recipes about how work moves through a project.
  quality:
    description: Recipes that exercise the edges.
recipes:                            # recipe folders or glob patterns, relative to the repository root
  - recipes/workflow/qa-variables
  - recipes/quality/*
retired:                            # optional: replacements for recipes no longer listed above
  quality/qa-old-dep:
    replacements:
      - quality/qa-remote-dep                                  # in this repository
      - github://acme/recipes/quality/qa-remote-dep            # in another repository
```

Only `recipes` is required, both for the file to be valid and for `sous repo release`.

| Field | Required | Notes |
|-------|----------|-------|
| `recipes` | yes | One path, or a list of paths, relative to the repository root; a single string is read as a list of one, and a path listed twice is an error. A path is a recipe folder or a glob pattern (`recipes/*`), expanded the way a project expands its own [`projectRecipes.paths`](project-recipes.md), in a working tree and in the repository at a tag alike. A pattern that matches no recipe yet is a warning; a listed folder that is missing, or holds no recipe manifest, is an error |
| `name` | no | A suggestion only; `sous repo add --name` decides what a project calls it. When it is missing, the published data uses the name of the repository's root folder |
| `namespaces` | no | Descriptions only, keyed by namespace name; each entry takes an optional `description`. A namespace needs no entry here: it exists because a recipe is in it. Describing one namespace here and in a [`sous.namespace.yaml`](#sousnamespaceyaml-a-namespaces-name-and-description) too stops a release, naming both |
| `description`, `contribute` | no | A summary for anyone reading the repository, and where to send a contribution when a provider cannot support `sous repo submit` |
| `index`, `published` | no | Where the published data lives: `index` is `embedded`, `tags`, or the path of a `.json` file relative to the repository root, and `published` holds the same data as `sous.index.json` apart from `formatVersion` and `name`. A `published` block beside an `index` of `tags` or a path is an error. See [Where the published data lives](#where-the-published-data-lives); a project reads every form ([How a project reads a repository](#how-a-project-reads-a-repository)) |
| `submissions` | no | Whether the repository's recipes take proposed changes; see [The submissions block](#the-submissions-block) |
| `retired` | no | Keyed `namespace/recipe`; see [Retired recipes](#retired-recipes) |

### Where the published data lives

The published data is the catalog of every version the repository has published: what
[`sous.index.json`](#sousindexjson) holds. `sous repo release` writes it in one of three places, which
the `index` setting and the files beside the manifest decide:

- **Embedded**, in a `published:` block at the end of `sous.repo.yaml`. This is where a repository that
  has published nothing (no `published:` block, and no `sous.index.json` beside the manifest) puts it on
  its first release, so `index: embedded` is allowed but never needed. When a release writes the block, it
  writes the whole manifest again, comments removed, in this layout:

  ```yaml
  # Note: Comments are systematically removed from this file.
  formatVersion: 1
  name: qa-recipes
  recipes:
    - recipes/quality/*
  x-team: quality                     # extension keys come after the fields sous knows
  # Everything below is written by Sous when it publishes recipes. Do not edit it by hand.
  published:                          # what sous.index.json holds, less formatVersion and name
    generatedAt: "2026-12-03T07:06:33.236Z"
    generator: 1.1.13
    recipes:
      quality/qa-remote-dep:
        path: recipes/quality/qa-remote-dep
        versions: {}                    # each version, as in sous.index.json
  ```

  The fields you edit come first, in a fixed order (`formatVersion`, `name`, `description`,
  `contribute`, `submissions`, `index`, `namespaces`, `recipes`, `retired`), then any `x-` extension
  keys, then the marker line and `published:`. A manifest written as JSON is written back as JSON, in the
  same order.
- **In a file**: `sous.index.json` beside the manifest (a repository that already has one keeps using
  it), or the `.json` file `index: <path>` names, relative to the repository root.
- **Nowhere but the tags**, with `index: tags`. A release never writes an index; the release tags are the
  record. Run on a machine, a release still commits the recipe files it has to change (a raised version,
  a first `1.0.0`, a `sous.namespace.yaml`, a new `sous.repo.yaml`, a dependency added to `recipes`)
  before it tags. With `--ci` it changes no file and makes no commit, and does not push the branch: it
  only creates tags, and pushes them with `--push`. A recipe that would need one of those file changes is
  then an error saying to commit the change first, or to run the release on a machine.

### Retired recipes

A recipe is retired when the repository stops listing its folder under `recipes`. Nothing else is
needed: the next release keeps every version it published in the index, under `retired`, so a project
whose lockfile pins one still restores it on a fresh machine. Release tags are never deleted; the tags
and the index together are the archive.

An entry under `retired` names `replacements`: zero or more recipes subscribers are offered in its
place, in the order listed. Each is written as a `depends` entry is: `namespace/recipe` for a recipe
this repository publishes, or a locator ([Ref forms](#ref-forms)) for a recipe in another repository.
A recipe that moved to another repository is retired here, naming its new home as a replacement; there
is no separate "moved" record.

The release refuses an entry for a recipe `recipes` still lists (a recipe is published or retired, never
both), a replacement in this repository that it does not publish, and a replacement that names a
namespace or a repository rather than one recipe. An entry for a recipe the repository never published
is a warning, and records nothing. What a build does about a retired recipe is in
[Retired recipes](repositories-consuming.md#retired-recipes).

## `sous.recipe.yaml`: the recipe manifest

```yaml
formatVersion: 1
namespace: quality
name: qa-remote-dep
version: 0.1.0
depends:                            # 'subscribes' takes the same two spellings
  - workflow/qa-helper
  - github://sous-io/the-pantry/workflow/sub-agent-delegation@^1.0
recommends:                         # offered to the subscriber, who decides
  - quality/lint-rules
  - ref: quality/test-coverage
    reason: >-
      /review flags untested changes much more precisely when the coverage skill is present. Skip it if
      your project has no test suite.
  - ref: github://sous-io/the-pantry/workflow/task-files@^1.2
    reason: Lets /review attach its findings to the current task file.
copies:                             # files from elsewhere in the repository, placed in the recipe
  - include: [docs/**/*.md]
    destination: skills/qa/references/docs
    verbatim: true
contents:                           # what a subscriber actually receives
  - kind: skills
    include: [skills/**/*.md]       # 'exclude' is the optional counterpart
```

| Field | Required | Notes |
|-------|----------|-------|
| `name` | yes | Unique within the recipe's namespace |
| `namespace` | no | The recipe's namespace. A recipe that names none gets one worked out from where it is, in a repository as in a project ([Namespaces](project-recipes.md#namespaces)); before publishing such a recipe for the first time, `sous repo release` may write a `sous.namespace.yaml` beside it so its key never changes (see [Cut a release](repositories-authoring.md#cut-a-release)) |
| `version` | no | An exact semantic version; the manifest is the source of truth and the git tag follows it. A recipe that names none is released as `1.0.0` the first time, and the release writes `version: 1.0.0` into its manifest. A recipe that has release tags but names no version is an error |
| `description` | no | Copied into the index at release time; shown by `sous recipe list` and `sous repo search` |
| `depends`, `subscribes` | no | Build dependencies and co-subscriptions; within either list, no entry may repeat |
| `recommends` | no | Recipes or namespaces the subscriber is offered, and may decline; each entry is a ref, or `{ ref, reason }` with an optional `reason` shown when sous asks. Needs sous 1.2.0 or later; see [Recommendations](#recommendations) |
| `contents`, `variables` | no | Contents default to an empty list, which is what a curated bundle publishes; a duplicated variable name, or two definitions claiming one `env`, is an error. Any value in `contents` may be an expression; see [Contents are config](#contents-are-config) |
| `copies` | no | Files from elsewhere in the recipe's repository, each copy placing the files its patterns match at a `destination` inside the recipe; plain values only. Needs sous 1.8.0 or later; see [Copies](#copies) |
| `edits` | no | Changes to document files the recipe does not own; see [Edits](#edits) |
| `submissions` | no | Whether this recipe takes proposed changes, winning over the repository's block; see [The submissions block](#the-submissions-block) |
| `plugin` | no | A sous plugin the recipe ships: `bundle`, the path of one self-contained bundled file, and optionally `types`, its `.d.ts` file; see [Recipes that ship sous plugins](repositories-authoring.md#recipes-that-ship-sous-plugins) |
| `requires` | no | What the recipe needs that is not a recipe: `requires.sous`, the range of Sous versions it works with, and `requires.plugins`, npm Sous plugin names mapped to the version ranges it needs. Ranges have their plain npm meaning, as in `depends`: `">=1.9.0"` is 1.9.0 and later, `"1.9"` is any 1.9.x, and a bare `"1.9.0"` is exactly 1.9.0. A project's sous leaves out a version whose `requires.sous` it is outside; see [When a recipe needs a newer sous](repositories-consuming.md#when-a-recipe-needs-a-newer-sous) |
| `handlers` | no | For each purpose (`check`, `configure`, `beforeBuild`, `afterBuild`, `uninstall`, `migrate`), a list of `{ file, handler }`: a self-contained JavaScript file in the recipe and the function it exports, run in the order listed; see [Handlers](handlers.md) |

```yaml
plugin:
    bundle: plugin/index.js
    types: plugin/index.d.ts
requires:
    sous: ">=1.8.0"
    plugins:
        sous-plugin-claude-code: "^1.0.0"
handlers:
    check:
        - file: handlers/prerequisites.js
          handler: checkCommands
```

`contents[].kind` names a content kind. Sous registers `skills`, `memories`, `prompts` and `config`, and its
Claude Code plugin registers `claude-code-plugin` and `claude-code-agent` (see
[Kinds for Claude Code](#kinds-for-claude-code)); a sous plugin can register more (a `content-kind` entity), so
any lowercase, hyphenated name is accepted here. A sous plugin is
not a content kind but the `plugin` field above. `skills` are
written to the destinations named by [`recipes`](#recipes-what-each-content-kind-does); `memories` are included
into each coding tool's memories file by one line (see [Recipe memories](repositories-consuming.md#recipe-memories));
each `config` file joins the subscriber's config, under the project's own files so the project wins; nothing takes `prompts` yet, and the build warns about a recipe that
publishes them. `include` needs at least one glob, and both lists are recipe-relative.

A subscriber's build fails on a contents group whose kind no plugin registers, with an error naming the kind
and the recipe and listing the kinds registered there. `sous repo release` refuses such a kind when nothing the recipe names could
register it (no `requires.plugins`, no `subscribes`, no `plugin` of its own), and warns otherwise.

### Kinds for Claude Code

Two kinds carry files only Claude Code reads. Only Claude Code's part of Sous takes them, so a recipe needs no
harness condition for them, and other coding tools never receive them.

```yaml
contents:
  - kind: claude-code-plugin
    include:
      - plugins/**            # each folder directly under plugins/ is one plugin
  - kind: claude-code-agent
    include:
      - agents/**/*.md
```

| Recipe file | Written to |
|---|---|
| `plugins/session-harness/.claude-plugin/plugin.json` | `.claude/skills/session-harness/.claude-plugin/plugin.json` |
| `plugins/session-harness/scripts/start.tpl.sh` | `.claude/skills/session-harness/scripts/start.sh` (rendered) |
| `agents/reviewer.tpl.md` | `.claude/agents/reviewer.md` (rendered) |
| `agents/review/security.md` | `.claude/agents/review/security.md` |

- `claude-code-plugin`: a Claude Code plugin folder, one holding `.claude-plugin/plugin.json`. Each folder directly
  under an `include` pattern's fixed part is one plugin, written under Claude Code's skills directory with the
  folder name the recipe gives it; Claude Code loads it from there as a plugin.
- `claude-code-agent`: agent files (Markdown with frontmatter), written to `.claude/agents/` with their
  sub-folders kept. An agent here keeps its plain name, where an agent inside a plugin is named `<plugin>:<name>`.
- A file whose name holds `.tpl.` is rendered, so an agent's `model` can be a recipe variable each person answers
  for themselves; any other file is written as it is.
- When a build adds, changes or removes a file of a Claude Code plugin (any folder holding
  `.claude-plugin/plugin.json`, however the recipe shipped it), the build ends with one line: run
  `/reload-plugins` in any open Claude Code session, since Claude Code loads plugins only when a session starts or
  on that command.

A plugin folder may also be listed among a recipe's `skills`, with an `exclude` entry carrying
`harness.id != 'claude-code'` so other tools do not receive it (see [Authoring](repositories-authoring.md)).

### Contents are config

A subscriber's build adds each group of `contents` to its config under `recipes.contents`, so any value in a
group may be a [config expression](configuration.md#config-expressions) (`$if`, `$elseif`, `$else`, `$expr`) or a
`$file`, evaluated in the subscriber's project. A condition can read the recipe's own answers, `host.platform`,
`harness.id` and `env.<NAME>`. An `include` item may also be inline content, with the path it is treated as
having:

```yaml
contents:
  - $if:                                      # a whole group, only for Claude Code
      expr: "harness.id == 'claude-code'"
      then:
        kind: skills
        include: [claude/**]
  - kind: skills
    include:
      - skills/**/*
      - $inline: |                            # inline content needs a path
          Say hello.
        path: skills/hello/SKILL.md
    exclude:
      - $if:                                  # one item, gated by a yes-or-no question
          expr: "jiraEnabled != true"
          then: skills/jira-*/**/*
```

`sous config get recipes.contents` shows what the groups gave. Inline content is never interpolated; it is a
Liquid template only when its path contains `.tpl.`.

Copies are config too: a subscriber's build adds each copy of every active recipe (one held through `depends`
included) to the config under `recipes.copies`, one entry per copy, and the copied files are found from those
entries, never from the manifest. A copied file is in the recipe at its landing path before the expressions in
`contents` and `edits` run, so a `$file` there can name one. `sous config get recipes.copies` shows them
([Configuration keys](#configuration-keys)).

### Copies

`copies` brings files from elsewhere in the recipe's repository into the recipe, so a recipe can ship a
project's docs inside a skill, or several recipes can share one partial. How to use it, with examples of every
form, is in [Copy files from elsewhere in the repository](repositories-authoring.md#copy-files-from-elsewhere-in-the-repository).

```yaml
copies:
  - relativeTo: repo                  # where the patterns start; the default
    include:
      - docs/**/*.md
    exclude:
      - docs/adrs/**
    destination: skills/about-widget-api/references/project-docs
    verbatim: true
    modifyPath: docs/
contents:
  - kind: skills
    include:
      - skills/**/*
```

| Field | Required | Notes |
|-------|----------|-------|
| `include` | yes | `string[]`, at least one: glob patterns naming the files to copy, matching dot files like any other name |
| `exclude` | no | `string[]`: glob patterns the copy leaves out; an excluded file is never copied, hashed, downloaded or cached. One pattern sous cannot read leaves the whole copy out, never only that pattern |
| `relativeTo` | no | `"repo"` (the default) or `"recipe"`: where the patterns start, the repository's root (for a project's own recipe, the project root) or the recipe's folder. Only `recipe` allows `..`, as leading segments only, and never above the repository's root |
| `destination` | yes | The folder inside the recipe the files land in: a plain relative path, with no glob characters and no `.` or `..` segment |
| `verbatim` | no | `false` (the default) treats the files as the recipe's own: `.tpl.` files rendered, others read for include lines. `true` writes each byte for byte under its own name, and a template that includes one gets its text as written |
| `modifyPath` | no | A string removed from the start of each file's path, a regular expression written between slashes whose match is removed, `{ find, replace }`, or a list of these applied in order. It works on the whole path from where the patterns start, instead of the default path below the first matching pattern's fixed part. A result that is empty, absolute, holds a backslash or a NUL, or holds an empty, `.` or `..` segment is refused |

- Only files git tracks are copied (every file on disk in a working copy that is not a git checkout), never a
  `.git` folder or the repository's `sous.index.json`.
- A symbolic link among the matched files, a file reached through a linked folder, and a file whose real path
  is outside the repository are refused, at release and at build, naming the recipe and the path.
- A copied file wins over the recipe's own file at the same path, and a later copy over an earlier one.
- A copy is placed and then treated as the recipe's own files: `contents` decides what a subscriber receives. A
  copied file can never be a handler or the plugin bundle, which are looked up in the recipe's own folder.
- An expression anywhere in `copies` refuses the manifest. A copy with any other problem is left out alone.
- A sous older than 1.8.0 does not know the key and builds the recipe without the copied files (a sous older
  than 1.2.0 refuses the manifest); `requires.sous` keeps such subscribers on an earlier version.

### Edits

`edits` lists changes to document files the recipe does not own, such as a setting in `.claude/settings.json`.
Each entry names `file` (relative to the project root) and one or more operations, each holding its own
parameters, or a file-less operation such as `ensureDirectoryExists`. A subscriber's build appends each entry to
the config key `editor.edits`, with the recipe that declared it, and the editor plugin applies them. An entry may
be an expression, and a value may come from a `$file`:

```yaml
edits:
  - file: .claude/settings.json
    ensureIncludes:
      path: permissions.allow
      items: ["Bash(git-commit.sh:*)"]
  - $if:
      expr: "harness.id == 'claude-code'"
      then:
        file: .claude/settings.json
        set:
          path: permissions.deny
          value: { $file: documents/deny-rules.json }
```

The manifest checks only that each entry is an object naming an operation; the editor checks the operations.

### The submissions block

Both manifests accept a `submissions` block. On `sous.repo.yaml` it covers every recipe in the repository; on
`sous.recipe.yaml` it covers that recipe, and wins over the repository's.

```yaml
submissions:
  allowed: false                    # defaults to true
  instead: Propose changes in sous-io/sous, under .sous/recipes/core/sous-skills/.
```

It exists for a recipe whose files are copied in from somewhere else: an edit merged into the copy is
overwritten by the next copy, and a version it tagged can collide with the one the real source publishes.
`sous repo submit` warns before proposing a change that touches such a recipe, prints the `instead` text, and
proposes it if the contributor carries on. `sous repo release --check` fails a pull request that changes one,
because a pull request can be opened without `submit`, and the check is the one gate every change passes. A
release itself is never restricted, so whatever publishes the recipe still releases it.

### Recommendations

`recommends` names recipes that work well beside this one but that it does not need. Unlike a `subscribes`
entry, a recommendation lands nothing on its own: sous asks the subscriber about each one, showing its
`reason`, and only a yes subscribes to it. What the subscriber sees is in
[Recommended recipes](repositories-consuming.md#recommended-recipes).

An entry is either a ref, written as a `subscribes` entry is ([Dependencies named by location](#dependencies-named-by-location)),
or an object:

| Field | Required | Notes |
|-------|----------|-------|
| `ref` | yes | The recommended recipe or namespace, in any form a `subscribes` entry accepts |
| `reason` | no | Why the subscriber may want it, in plain sentences. Sous shows it when it asks, shortened when it is long and with control characters and terminal escape sequences removed; `sous repo release` warns about a long one or one holding such characters, and publishes it as written |

The object form is spelled `ref:` because an entry may name a whole namespace as well as a recipe. No ref may
repeat within the list. `sous repo release` warns about every recipe that uses `recommends`, because a sous
older than 1.2.0 refuses a manifest holding it.

### Dependencies named by location

`depends`, `subscribes` and `recommends` name their targets by where they live: `workflow/qa-helper` is a sibling in this
same repository, and `github://sous-io/the-pantry/workflow/sub-agent-delegation@^1.0` is a recipe in
another one. Every spelling in [Ref forms](#ref-forms) that names a namespace or a recipe is accepted here,
except a `repo:` qualifier (one project's private name for a repository), a local path or `local://`
locator (a convenience, not a published location), and a location naming a whole repository with nothing
inside it. Names are recorded lowercase.

A ref is stored and printed as its published identity (namespace and recipe), never as a folder path. Any
spelling that settles to one identity is accepted, including a folder path or a pasted browser URL. Two
spellings need the other repository's index to settle: a GitLab URL with nested groups, which does not say
where the project path ends (`gitlab.com/a/b/c/d` may be project `a/b` naming the recipe `c/d`, or project
`a/b/c` naming the namespace `d`), and a browser URL, which names a folder. `sous repo release` settles each
by fetching the index of every candidate repository and keeping the reading whose index publishes what was
named, then records the repository it settled on in the index, beside each key the dependency reached. A
consumer reads that record and never probes. A network failure fails the release rather than guessing, and
two readings that both publish what is named fail it too, naming the spellings that read one way:
`gitlab://a/b/c/-/d/*` for the namespace, `gitlab://a/b/-/c/d` for the recipe.

### Ref forms

Every place a ref is written reads it the same way: sous lists every way the text can be read, drops the
readings that place does not accept, and keeps the ones that name something that exists. These forms are recognized everywhere; the table after them says
which each place allows. A refused form is an error saying what to write there instead.

| Form | Example | Names |
| --- | --- | --- |
| A bare name | `workflow` | a namespace (on the command line, also a recipe or anything else by that name) |
| Namespace and recipe | `workflow/alpha` | a recipe |
| Namespace, spelled out | `workflow/*` | a namespace |
| Repository-qualified | `the-pantry:workflow/alpha` | a recipe in the repository this project calls `the-pantry` |
| With a range | `workflow/alpha@^1.2` | a recipe, within an npm-style range |
| Provider-scheme locator | `github://owner/repo/workflow`, `.../workflow/*`, `.../workflow/alpha` | a namespace or a recipe in that repository |
| A host other than the provider's own | `gitlab://gitlab.example.com/group/proj/-/workflow/alpha` | the same, on a self-hosted instance |
| HTTPS URL | `https://github.com/owner/repo/workflow/alpha` | the same as the locator |
| URL with no scheme | `github.com/owner/repo/workflow/alpha` | the same |
| SSH remote | `git@github.com:owner/repo.git`, `ssh://git@github.com/owner/repo.git/workflow` | the repository, or something inside it |
| Browser URL | `https://github.com/owner/repo/tree/main/recipes/workflow/alpha` | the recipe whose index `path` holds that folder (or a file in it); a folder holding one namespace's recipes names the namespace |
| GitLab separator | `https://gitlab.com/group/sub/proj/-/tree/main/recipes/workflow/alpha` | the same, with `/-/` marking where the project path ends |
| GitLab nested group | `gitlab://group/sub/proj/workflow/alpha` | every reading the path allows, settled as described above |

A `.git` suffix on the repository is dropped in every URL form. GitLab's canonical locator always marks the
end of the project path with `/-/`, so it reads one way.

| Place | Allows |
| --- | --- |
| The command line | every form; names in any case |
| A config file's subscription keys | `namespace` or `namespace/recipe`, lowercase; the repository is recorded in the lockfile and a range in the entry's `range` field |
| A recipe manifest's `depends`, `subscribes` and `recommends` | every form naming a namespace or a recipe, except `repo:` and a local location |
| A key sous stores (the lockfile, the index, the store) | `namespace` or `namespace/recipe`, lowercase |
| An include line, after its `~` | `namespace/recipe/path`, any part a glob, optionally starting with a `repo:` qualifier; see [Include syntax](configuration.md#include-syntax) |

Matching tries the exact spelling first, then ignores case; a name that still matches several things is a
question, answered by `--accept-first` or by choosing. What sous writes (config layers, the lockfile, the
index) and prints is always the canonical form: `namespace/recipe`, qualified with the repository's short
name where one is needed.

### Variable definitions

A definition is a specification, not a value; [Recipe variables](repositories-variables.md) covers how an
answer is found and stored, and a worked pair of definitions, including a secret, is in [Declare the
variables a recipe needs](repositories-authoring.md#declare-the-variables-a-recipe-needs).

```yaml
variables:
  - name: qaTaskRoot
    type: path
    prompt: Where should the review notes be stored?
    description: One review note per branch is read from and written to this directory.
    example: ~/qa-notes
    default: .sous/qa-notes
```

| Field | Required | Notes |
|-------|----------|-------|
| `name`, `type` | yes | camelCase, as templates refer to it; one of `string`, `number`, `boolean`, `enum`, `path` or `url` |
| `prompt`, `description` | yes | The one-line question, and the paragraph explaining the variable; both are shown when sous asks and by `sous vars show <name>` |
| `example` | yes | A realistic sample answer; documentation only, never stored and never a fallback. Use `default` for the value offered when nothing else is in scope |
| `env` | no | The environment variable an answer binds to; omitted, it is `SOUS_VAR_` plus the upper snake case form of the variable's own name, so `qaScratchDir` binds to `SOUS_VAR_QA_SCRATCH_DIR` |
| `required`, `secret` | no | Default to `true` and `false`; a secret's answer always stays off the committed `.sous/.env` (by default it goes to the env override for this project on the machine) |
| `scope` | no | `shared` (the committed `.sous/.env`) or `local` (by default the env override for this project on the machine, `$SOUS_HOME/overrides/projects/<name>/.env`); defaults to `local` for a secret and `shared` for anything else |
| `priority` | no | When `sous subscription add` and `sous update` ask it: `standard` (the default) asks only when no default that fits answers it and it is required; `high` asks even when it has a default, offering it, and even when it is optional. `sous vars ask` ignores it; see [Which questions subscribing and updating ask](repositories-variables.md#which-questions-subscribing-and-updating-ask). Sous 1.4.0 or later reads it |
| `allowEmpty` | no | Whether an empty answer (`NAME=`, `NAME=""`) is valid. Only `true` allows it; left out, it means `false`, for an optional variable too, and an empty value counts as no answer; see [Empty answers](repositories-variables.md#empty-answers). Sous 1.5.0 or later reads it; an older sous ignores it |
| `validate` | no | `pattern`, `minLength`, `maxLength`, `min`, `max`, `enum` |

At publish time: a `type: enum` variable must list its options under `validate.enum`; `minLength` cannot
exceed `maxLength`, nor `min` exceed `max`; `default` and `example` must match the type and, for an enum, be
one of its options; `secret: true` with `scope: shared` is refused; the committed env file would leak it.

## `sous.namespace.yaml`: a namespace's name and description

Hand-written, in a folder among a project's own recipes or a repository's (also `.yml`, `.json` or
`.jsonc`); `sous repo release` also writes one holding only `name` to keep a published key fixed. A recipe
below it whose manifest names no namespace belongs to the namespace it names; see
[Namespaces](project-recipes.md#namespaces). Its `description` describes the namespace its `name` gives, or,
with no `name`, the namespace named after its folder. One namespace described in two places (two namespace
files, or a namespace file and `namespaces` in `sous.repo.yaml`) stops a release with an error naming both.

```yaml
name: tooling                       # optional; lowercase kebab-case
description: Helpers for the team's own tools.   # optional; shown by sous namespace list
```

## `sous.index.json`

Machine-written by `sous repo release` and committed beside the recipes it describes, when the repository
keeps its published data in a file; the same data, less `formatVersion` and `name`, is what an embedded
`published:` block holds ([Where the published data lives](#where-the-published-data-lives)). Adding a
repository reads only the repository manifest and this file; nothing more is downloaded until a project
subscribes. The data may also be built from the release tags; see
[How a project reads a repository](#how-a-project-reads-a-repository).

```json
{
  "formatVersion": 1, "name": "qa-recipes", "generator": "0.2.0",
  "generatedAt": "2026-09-12T07:06:33.236Z",
  "namespaces": { "quality": { "description": "Recipes that exercise the edges." } },
  "recipes": { "quality/qa-remote-dep": { "path": "recipes/quality/qa-remote-dep",
    "versions": { "0.1.0": {
      "dependencies": {
        "workflow/qa-helper": { "range": "^0.1.0", "declared": "workflow", "kind": "subscribes" },
        "workflow/sub-agent-delegation": { "range": "^1.0", "repo": "github.com/sous-io/the-pantry",
          "declared": "github://sous-io/the-pantry/workflow/sub-agent-delegation@^1.0",
          "kind": "depends" } },
      "depends": [ "github://sous-io/the-pantry/workflow/sub-agent-delegation@^1.0" ],
      "subscribes": [ "workflow" ],
      "recommends": [
        { "key": "quality/lint-rules", "range": "^0.3.0", "declared": "quality/lint-rules" },
        { "key": "quality/test-coverage", "range": "^1.4.0", "declared": "quality/test-coverage",
          "reason": "/review flags untested changes much more precisely when the coverage skill is present." } ],
      "variables": [ { "name": "qaNotesDir", "type": "path", "prompt": "Where should notes go?",
        "description": "The directory QA notes are written to.", "example": "docs/qa",
        "default": ".sous/qa-notes", "required": true, "secret": false, "scope": "shared" } ],
      "hash": "sha256-46e75442aeb368116c8830ad382707759f1ecd03974c4b5d42a5fabffce0324f",
      "copies": { "hash": "sha256-9a1b...",
        "sources": [ { "include": [ "docs/**/*.md" ], "exclude": [ "docs/adrs/**" ] } ] },
      "prerelease": false, "releasedAt": "2026-09-12T07:06:33.236Z",
      "tag": "quality/qa-remote-dep@0.1.0"
    } } } }
}
```

| Field | Where | Notes |
|-------|-------|-------|
| `generatedAt`, `generator`, `name`, `namespaces` | top level | When the index was generated and by which sous version, then the repository's name (the manifest's, else the root folder's) and every namespace a published recipe is in, each with its description when the repository manifest or a `sous.namespace.yaml` gives one. `$comment` is free text, since JSON has no comments, and is ignored on a published index |
| `recipes` | top level | Keyed `namespace/recipe`. Each entry carries `path` (the recipe folder), `description`, and `versions`, keyed by exact version |
| `hash`, `tag` | per version | The content hash verified after every fetch, and the tag, which must be exactly `namespace/recipe@version` so a version can never point at a branch. The tag is annotated, and its message carries the same hash on a line of its own, `Sous-Hash: sha256-...` |
| `copies` | per version | The files the version's manifest `copies` bring in: `hash`, a content hash of the copied files at their repository paths, and `sources`, each copy's `include` and `exclude` patterns relative to the repository's root (any leading `..` of a `relativeTo: recipe` copy already resolved), in manifest order. Absent when the manifest has no copies. `hash` above stays the hash of the recipe folder alone. A subscriber downloads exactly these files at the version's tag and checks them against `copies.hash`. `destination`, `modifyPath` and `verbatim` stay in the manifest, which the folder's hash covers |
| `prerelease`, `releasedAt`, `seeded` | per version | Whether ranges skip it unless a subscription opts in, when it was released, and whether it is the copy sous folds in from its own package |
| `dependencies` | per version | The range each dependency may take, keyed `namespace/recipe`; see below |
| `variables` | per version | The version's variable definitions, exactly as its manifest publishes them (see [Variable definitions](#variable-definitions)), with `required`, `secret` and `scope` filled in; `[]` when it asks nothing |
| `depends`, `subscribes` | per version | The version's manifest lists, exactly as written; `[]` when empty |
| `recommends` | per version | The version's recommendations, settled at release, in the manifest's order; `[]` when it has none, and absent on a version released before sous recorded recommendations. Each carries `key` (`namespace/recipe`, or `namespace` for a whole namespace), `range` (worked out as a dependency's is; absent for a namespace), `repo` (the identity of another repository; absent for this one), `declared` (the entry's ref exactly as written) and `reason` when the entry has one. Recommendations are not dependencies and never appear under `dependencies` |
| `contents` | per version | What the version installs, one entry per item, ordered by kind then name; `[]` when it installs nothing, and absent on a version released before sous 1.6.0. Each carries `kind` (the content group's: `skills`, `memories`, `prompts`, `config`, or a plugin's), `name` and `hash`; see [What each version installs](#what-each-version-installs) |
| `manifestFormatVersion` | per version | The `formatVersion` of the version's manifest; absent means 1, and a release writes it only when it is more than 1. A sous that reads an older Recipe Manifest Format leaves the version out of what it chooses from, without downloading it |
| `requires` | per version | The version's manifest `requires` block, unchanged (`sous`, `plugins`); absent when the manifest states none, or only an empty one (`{}`, or `plugins: {}` alone). A sous outside `requires.sous` leaves the version out of what it chooses from, without downloading it |
| `retired` | top level | Recipes the repository published and no longer lists, keyed `namespace/recipe`; absent when there are none. Each entry carries `path`, `description` and `versions` as a recipe under `recipes` does, plus `replacements`; see below |
| `replacements` | per retired recipe | The recipes offered in its place, in order. Each carries `key` (`namespace/recipe`), `repo` (the identity of another repository; absent for this one) and `declared` (the entry exactly as `sous.repo.yaml` wrote it) |

Dependencies are recorded at release time and keyed `namespace/recipe`. Each entry carries `range`: the range
the manifest declares, or `^<the sibling's version at release>` for a sibling named with no range (`*` when the
sibling has no version yet). A dependency in another repository also carries `repo`, the identity of the
repository publishing it, whose own index resolves the range. The index never pins a dependency to one version;
the consuming project resolves every range and its lockfile is the only lock.

An entry written by an older release carries `version`, the exact version that release resolved, instead of
`range`. Sous reads it as `^<version>`, further limited by the range in the entry's `declared` field when it
holds one, so `{ "version": "1.1.1", "declared": "workflow/sub-agent-delegation@~1.1" }` allows any `1.1.x`
from `1.1.1` up. Nothing is republished to change it.

**Each version describes itself.** So that a recipe can be described before anything is fetched, every
version a release records carries more than its dependencies. Each dependency records `declared`, the
manifest entry that brings it in exactly as written (a recipe such as `workflow/qa-helper@^1.0`, a whole
namespace such as `workflow`, or a locator), and `kind`: `subscribes` for a co-subscription, whose files
land, or `depends` for a build dependency, whose files stay out; the questions of both are asked. When several entries cover one
recipe, an entry naming it wins over a namespace, and it is a co-subscription when any entry covering it is
one. The version records `variables`, its manifest's definitions, and `depends` and `subscribes`, its
manifest's lists as written; the lists are what a consumer walks, because a namespace of another repository
has no recipe key to record it under. All of them are written even when empty (`"dependencies": {}`,
`"variables": []`), so "none" reads differently from "not recorded". From these, `sous recipe show` and
`sous subscription add --dry-run` list everything a subscription installs and every question it asks, and
the resolver walks a recipe whose files are not on the machine from its index entry just as it would walk
its manifest. A version recorded before a release wrote these fields keeps its entry as it is; its questions
are known only once its files are fetched, so a dry run downloads it into a temporary directory to read them.

**A published version's entry is frozen.** Its dependencies are recorded once, when the version is first
published, and every later release carries the entry forward exactly as published, like its hash; releasing
other recipes, adding a recipe to a namespace it subscribes to, or raising a sibling it names changes nothing
in it. A release still checks the recorded list against the version's manifest: a recipe the manifest names
that the list lacks, a recipe in the list the manifest does not declare, a recorded range that is not the
declared one (for a sibling named with no range, not a `^<version>` range or `*`), an older entry's `version`
outside its declared range, or another repository's entry with a different repository is an error naming the
recipe, the version and each difference; restore the entry if the index was edited, or bump the version to publish
different dependencies. Its recorded `recommends` is checked against the manifest the same way. A version rebuilt from its tag, when the index lost it, has its dependencies recorded
from the repository as it stood at that tag, then frozen the same way. A version whose copied files changed since
its tag is an error, as a changed folder is. The one field a release adds to a published entry is `copies`: a
version an older sous released, whose manifest already had `copies`, has them recorded from a checkout of its
tag, and `--check` reports that as how merging rewrites the published data (`version 0.1.0 of 'core/example'
copies files from elsewhere in this repository, and the index does not record them yet`). An entry written before sous
recorded dependencies carries none, stays that way, and installs by resolving its manifest's ranges.

**Fields this sous does not know are kept, not refused.** A later sous may add fields to the index, at any
level, recorded variable definitions included. This one reads such an index, validates every field it
defines, ignores the rest, and leaves out alone a namespace, recipe, version, content item or recommendation
it cannot read ([Content sous does not know](#content-sous-does-not-know)); a release it runs carries a
published version's entry forward with those fields and entries intact.

!> A sous older than 0.2.26, the first to tolerate unknown fields, refuses the whole index of any
repository released with `declared`, `kind`, `variables`, `depends` or `subscribes` in it, the official
one included. A project pinned to such a sous fails to read that index until it moves to 0.2.26 or later.

**Retired recipes.** A release keeps every version a retired recipe published: the entries the committed
index held, and any version a tag carries that it lacks, rebuilt from the tag (the folder and description
come from the newest tag when the index never recorded them). A retired version whose tag no longer exists
is an error, as for a published one. A key is under `recipes` or under `retired`, never both. Retired recipes sit outside `recipes`, so a namespace
never reaches one and a new subscription cannot find one; a subscription or a dependency that already names
one still resolves to its versions.

?> A sous older than this change (0.2.26 or later) ignores `retired`, as it ignores any field it does not
define: it reads the index without error and treats a retired recipe as gone, so a pin to one fails to
restore there, as before, until the project moves to a newer sous.

**The `seeded` field.** Sous ships the `core` recipe in its own npm package, so a project can build before
reaching the network. That copy is folded into the `sous` repository's published data in memory and resolved like
any other, marked `seeded: true`; if the repository already publishes it, the published copy wins. Sous
never writes `seeded` onto a fetched index, and when it writes the placeholder into the index cache it
stamps a fixed `$comment`, so a later run can tell its own placeholder from a real index and replace it.

### What each version installs

From sous 1.6.0, every version a release records also carries `contents`: one entry per item the version
installs into a subscriber, so an update can say which skills, memories and other files it adds, changes and
removes before anything is fetched (see [Moving to newer versions](repositories-consuming.md#moving-to-newer-versions)).

```json
"contents": [
  { "kind": "memories", "name": "task-file-rules", "hash": "sha256-1f0c..." },
  { "kind": "skills", "name": "resume-task", "hash": "sha256-9a41..." }
]
```

- **Which files count**: the files the manifest's `contents` groups match, every branch of an expression
  included, since a release cannot evaluate one; inline content counts as the file it stands for.
- **`name`**: for a skill, the first folder under the folder its pattern starts at (`skills/resume-task/...`
  under `skills/**/*` gives `resume-task`), or a lone file's name without its extensions; for a memory or a
  prompt, its path under that folder without its extensions (`rules/task-files.tpl.md` gives
  `rules/task-files`); for any other kind, its path with `.tpl.` removed.
- **`hash`**: a hash over the item's files, each one's path inside the item and its git object id (the id
  `git ls-tree` lists). Two versions' items with equal hashes have the same files; a changed hash is an
  updated item. The hash never carries file contents.
- **Copied files do not count**: an item lists only the files in the recipe's own folder, so an edit to a
  copied file alone does not change an item's hash. The version's [`copies`](#sousindexjson) hash records it.

A version's `contents` is frozen with the rest of its entry. A version recorded before sous 1.6.0 has none,
and a release never adds them to it; an update to or from it says the contents summary is not available. A
repository that publishes through its tags alone (`index: tags`) has no stored index: a project building its
index from the tags works out each version's `contents` the same way, from the listing of the tag's tree,
for every version, old ones included. The first release that records `contents` in a repository's published
data warns that only sous 1.6.0 or later reads it; an older sous ignores the field.

## How a project reads a repository

A project that adds a repository (the built-in ones included) reads what it publishes, the manifest
first. Sous looks for `sous.repo.yaml` at the repository root, then in `.sous/`, trying `.yaml`, `.yml`,
`.json` and `.jsonc` in each, and the first file found is the manifest. What it says decides what is
read next:

| The manifest has | Sous reads |
|------------------|------------|
| a `published` block, or `index: embedded` | nothing more: the index is in the manifest |
| `index: <path>.json` | the index file at that path, relative to the repository root. A missing file is an error naming the setting, for the repository's maintainers to fix |
| `index: tags` | the repository's tags, from which it builds the index; see [A repository that publishes through its tags](#a-repository-that-publishes-through-its-tags) |
| none of these | a `sous.index.json` beside the manifest; with none there, the repository has published nothing yet, and its index is empty |

Only when neither place holds a manifest is a `sous.index.json` at the repository root read. With none
there either, the read fails:

```text
Error: https://github.com/acme/recipes has no 'sous.repo.yaml' (at its root or in '.sous/') and no
  'sous.index.json', so it is not a sous recipe repository, or nothing in it has been released yet.
```

A [linked working copy](repositories-authoring.md#edit-a-repository-in-place) is read the same way, from
disk; a linked repository that publishes through its tags is read from upstream, like any other. How each
file travels from a host is in [Private repositories](repositories-providers.md#private-repositories).

### A repository that publishes through its tags

With `index: tags`, a repository commits no index: a project builds it from the release tags
(`namespace/recipe@version`) with the same code `sous repo release` uses, so it gets the index a release
would write for the same repository.

- One `git ls-remote` lists the tags and `HEAD`.
- Only the commits and trees of tags not seen before are fetched, one commit deep and with no file
  contents, then the repository manifests at them and then the recipe manifests, one fetch each. They
  are kept in a bare repository under `$SOUS_HOME/cache/_tags/<repository identity>.git`.
- Each tag's entry is kept for good in `$SOUS_HOME/cache/_tags/<repository identity>.json`, checked against
  the object the tag points at. A published tag never changes, so each version's manifest is read once;
  a tag moved to another object is read again.
- A version's content hash is the `Sous-Hash: sha256-...` line of its annotated tag's message. A tag made
  by hand without that line has its recipe folder fetched and hashed once, and the hash is kept.
- A version whose manifest has `copies` gets its `copies` entry from the same tag: the hash from the
  `Sous-Copies-Hash: sha256-...` line a release writes under `Sous-Hash`, the patterns from the manifest. A tag
  without that line (one made by hand, or by Sous 1.7.x) has its copied files checked out at the tag and hashed,
  so the version builds with its copied files. A version whose copied files cannot be
  listed at its tag is left out of the index, as one whose folder cannot be hashed is.
- Each recipe's folder, description and namespace come from the manifests at `HEAD`. A recipe `HEAD` no
  longer lists is retired, with the replacements its `sous.repo.yaml` names.
- A dependency that could be read more than one way is settled once, by reading the candidate
  repositories' indexes, and kept in the same file.

A fresh machine that downloads a pinned recipe while the config is still being built reads the tags
without each version's dependencies; that read serves the download only and is never cached, and the
next read completes it from the local copy without fetching again. It still records each version's
`copies`, from the tag's `Sous-Copies-Hash:` line or, without one, hashed from a checkout of the tag, so a
fresh clone's first build has the copied files. Measured with 50 recipes and 500
tags, a first read takes about 3 seconds and a read from the local copy about a tenth of a second.

## `.sous/sous.lock.json`

Machine-written, committed, and the reason a fresh clone restores with no prompts and no drift.

```json
{
  "formatVersion": 1,
  "recipes": {
    "quality/qa-remote-dep": { "kind": "subscribes", "repo": "qa-recipes", "version": "0.1.0",
      "requestedBy": ["project"], "hash": "sha256-46e75442aeb368116c8830ad38...ffce0324f" },
    "workflow/qa-helper": { "kind": "depends", "repo": "qa-recipes", "version": "0.1.0",
      "requestedBy": ["quality/qa-remote-dep"], "hash": "sha256-78660ab9889e707a38be...b2c69698d" }
  },
  "repos": { "qa-recipes": { "identity": "localhost/home/me/projects/qa", "url": "/home/me/Projects/qa" } }
}
```

| Field | Notes |
|-------|-------|
| `repos.<name>.url`, `.identity`, `.indexHash` | Where the repository lives, as recorded when it was added; the canonical identity the store and index cache file it under; and the hash of the index this lock was resolved against, when known. The URL may be an HTTPS or SSH URL (`git@gitlab.com:acme/recipes.git` or `ssh://git@gitlab.com/acme/recipes.git`) or an absolute path. A build fills in a missing `indexHash` from the cached index, and leaves one already recorded alone |
| `recipes.<key>.repo`, `.version`, `.hash` | The project's short name for the repository, which must appear under `repos`; the version resolved; and the hash verified against the store after every fetch |
| `recipes.<key>.requestedBy`, `.kind` | Who holds the entry, the literal `project` or the key of a recipe that requires it (one of the project's own recipes included), and whether that holder is a `subscribes` or a `depends`. The project's own recipes have no entry of their own |
| `recipes.<key>.pins.<holder>.version`, `.hash` | A version pinned for one holder alone, keyed by that holder's recipe key; absent when every holder uses `version` |
| `migratedVersion` | The version of sous whose [migrations](commands.md#sous-migrate) this project last ran; every migration of a later version is pending. `sous init` sets it to the running version, and `sous migrate` (or the migrations run before a command) raises it. A lockfile without it has every migration pending |

A repository appears under two names on purpose: the key is the project's own short name, which every
message uses, while `identity` is what the store is keyed by, so two projects with different labels share
one cached copy. `identity` is optional on read only, for older lockfiles, and is derived from the URL on
the next write. `requestedBy` makes removal safe; an entry goes when its last holder does.

`pins` appears only when a holder that reaches the recipe through `depends` needs a version no other
holder's range allows. The entry's `version` is the one the project uses (a recipe some holder reaches
through `subscribes` has exactly one); each holder under `pins` uses its own version instead, for its
includes and its questions, and nothing from that version reaches the project's files. Every holder under
`pins` is also listed in `requestedBy`, and loses its pin when it stops holding the entry. Each pinned
version is fetched, checked against its hash and kept in the store like the shared one.

```json
"support/base": { "kind": "depends", "repo": "fixtures", "version": "1.0.0", "hash": "sha256-1b...",
  "requestedBy": ["lib/one", "lib/two"],
  "pins": { "lib/two": { "version": "2.0.0", "hash": "sha256-9c..." } } }
```

A lockfile with no `pins` reads exactly as it did before. Sous 1.7.0 and earlier refuse a lockfile with a
key they do not know, so a lockfile with `pins` or `migratedVersion` stops a sous older than those fields.

### The override lockfile

What only override files subscribe to, or only override files trust, is pinned outside the project, in
`$SOUS_HOME/overrides/locks/<key>.lock.json`: `<key>` is the first 16 hex digits of the SHA-256 of the project
root, so each checkout and worktree has its own. It has the same format as `.sous/sous.lock.json`, plus
`project`, the project root it pins for, and never `migratedVersion`. When an override's recipe is also held
by something the project subscribes to, the project lockfile keeps the entry with the project's holders, and
the override lockfile lists the same key with only the override's holders (and their `pins`). Sous reads the
two files as one lockfile, splits every write between them, and deletes the override lockfile once it pins
nothing.

## The store on disk

The store is machine-wide, immutable per version, and disposable (everything is re-fetchable from a
lockfile's pins); every entry carries a `.sous.entry.json` marker. It sits under `$SOUS_HOME`, default
`~/.sous`.

```text
$SOUS_HOME/
  cache/<repository identity>/<namespace>/<name>/<version>/   .sous.entry.json, then the files
  cache/<repository identity>/<namespace>/<name>/<version>+copies/   .sous.entry.json, then the files the
                                                              version copies, at their repository paths
  cache/_indexes/<repository identity>.json                   the cached index
  cache/_indexes/<repository identity>.meta.json              etag, fetchedAt, lastCheckedAt, readFrom
  cache/_tags/<repository identity>.git                       a tags-only repository's tags and manifests
  cache/_tags/<repository identity>.json                      each tag's entry, and the dependencies settled
  cache/read-strategies.json   per repository: the read strategy and clone URL that worked, and since when
  cache/gitlab-instances.json  per GitLab host: the sub-path GitLab is installed under ("" at the root)
  repos/            checkouts cloned by 'sous repo link --global'
  sous.links.json   the machine-wide links map
  global.config.jsonc   this machine's settings, and the overrides it lists (see config-overrides.md)
  overrides/        the override files sous writes itself
```

A cached index's `readFrom` names the file the copy was read from (`sous.repo.yaml`, `.sous/sous.repo.yaml`,
`sous.index.json`, or the path an `index` setting names), or `tags` for an index built from the tags; its
`etag` is sent only when that same file is read again.

The marker makes an entry self-describing, so the store is sweepable without consulting a project:

```json
{ "formatVersion": 1, "repo": "github.com/sous-io/the-pantry", "namespace": "workflow",
  "name": "sub-agent-delegation", "version": "1.0.0", "sizeBytes": 3032,
  "hash": "sha256-6841b6f61a9a62d84152bc0fcfe246af35b7f75001527d6addf55e51068f8387",
  "fetchedAt": "2026-09-12T07:06:57.123Z", "lastAccessAt": "2026-09-12T07:06:57.292Z" }
```

`hash` is checked against the lockfile before the entry is used, and `sizeBytes` and `lastAccessAt` drive
the size-capped, least-recently-used collection `sous repo gc` performs. The hash is SHA-256 over each
file's path and bytes in a canonical order, with `.git`, the marker and anything behind a symlink excluded,
so a version hashes the same on every machine.

A version whose index entry records `copies` (files its recipe copies from elsewhere in its repository) has
them in a second, ordinary entry beside its own, whose marker's `version` is `<version>+copies` (`.copies` is
added to a version that already has build metadata). It holds the copied files at their repository paths, and
its hash is the same kind of hash over them, which is the index's `copies.hash`. The version's own entry holds
only the recipe folder, so its hash and its marker are what they would be without copies, and nothing about
copies is added to the lockfile. The copies entry is checked against `copies.hash` when it is downloaded, and
when the cached index has no entry for the version, a copies entry already in the store is used as it is.
`sous repo gc` keeps it whenever it keeps the version. When it is missing (an older Sous on the same machine
collected it), the next build downloads only the copied files.

## `sous.links.json`

A link redirects a repository away from the store and at a real working copy, which is how a maintainer
edits recipes. It is machine-local and never committed, because a link bypasses versions, the lockfile and
freshness checks; entries are keyed by the repository's configured short name.

```json
{ "formatVersion": 1, "links": {
  "qa-recipes": { "path": "/home/me/Projects/qa", "origin": "path", "linkedAt": "2026-09-12T07:07:42.800Z" } } }
```

`path` is absolute; `origin` is `clone` when sous cloned the working copy itself and `path` when it was
pointed at an existing checkout. Unlinking removes the entry and leaves the checkout in place, unless
`sous repo unlink --remove` is asked to delete one sous cloned; it never deletes a `path` checkout. Both the
project's `.sous/sous.links.json` and `$SOUS_HOME/sous.links.json` are read, and the project's entries win.

## Configuration keys

These live at the top level of the merged config; [The config file](configuration.md) covers the rest.

```yaml
repos:
  the-pantry:
    url: https://github.com/sous-io/the-pantry
    provider: github       # inferred from the URL when omitted; github, gitlab, local, or a host a plugin adds
    enabled: true          # false opts out of a repository sous provides itself
    alwaysPull: false      # true installs the newest in-range version of every recipe from it,
                           # unless a more specific setting says otherwise
    range: "<2.0.0"        # the range of every recipe from it, unless a more specific setting gives one
    addedBy: sous          # provenance; "user", "sous" for an entry sous provides itself, or the
                           # ref of the recipe that pulled it in; one you add records 'addedAt' too
subscriptions:
  workflow/task-files:
    range: "^1.2.0"        # defaults to "*"; prerelease, enabled, addedAt
    prerelease: false      # and addedBy work as they do above
    alwaysPull: true       # true installs the newest in-range version of it and of everything it brings in
versions:                  # settings for namespaces and recipes the project does not subscribe to directly
  communication/agent-conduct:
    alwaysPull: false      # keeps its pin, even under a recipe that brings it in and always pulls
    range: "^1.2.0"        # "*" allows any version
    prerelease: false
declinedRecommendations:   # recommendations this project said no to; sous does not offer them again
  - quality/lint-rules
store:                     # every value is a default you can change
  maxBytes: 1073741824     # one gigabyte; past it, 'sous repo gc' evicts unpinned entries
  freshnessSeconds: 300    # how long a fetched index stays fresh
  watchPollSeconds: 300    # how often watch mode polls upstream
  strategyMemorySeconds: 604800  # how long a way of reading or downloading that worked is tried first
recipes:                   # what each content kind a subscribed recipe publishes does
  skills: { outputs: ["${projectRoot}/.codex/skills"] }   # added to the skills directories agent plugins name
  memories: { first: ["communication/*"], exclude: ["tool-usage/automated-browser-tasks"] }
varMappings:
  QA_SERVICE_TOKEN: workflow/qa-variables/qaServiceToken
projectRecipes:            # the project's own recipes; both values are the defaults
  paths: [".sous/recipes/*"]
  exclude: []
```

| Key | Keyed by | Notes |
|-----|----------|-------|
| `repos` | the short name refs use | Adding a repository IS trusting it, and removing the entry withdraws that trust. The name `project` is reserved for the project's own recipes and is an error here |
| `subscriptions` | a ref key | A bare namespace (every recipe in it, including ones published later) or `namespace/recipe`. No repo qualifier and no range in the key |
| `versions` | a ref key | Like a subscription key. `alwaysPull`, `range` and `prerelease` for a namespace or recipe the project does not subscribe to directly; `sous set` writes it to `conf.d/530-versions.jsonc`. A subscription entry for the same key wins, and a build warns when the two disagree. Which setting decides is in [Version settings](repositories-consuming.md#version-settings) |
| `enabled: false` | `repos` or `subscriptions` | The opt-out for the entries sous provides itself: the `the-pantry` repository and the `core` subscription. The `sous` repository cannot be switched off. An entry that holds only `enabled: false` needs no `url` |
| `declinedRecommendations` | a list | `string[]`, empty by default. Each entry is a recommended recipe or namespace the project declined, in canonical form (`namespace/recipe` or `namespace`); see [Recommended recipes](repositories-consuming.md#recommended-recipes) |
| `store` | fixed fields | Plain numbers, all optional; the values sous ships are defaults, not assumptions |
| `recipes` | content kind | What each kind does; see [recipes: what each content kind does](#recipes-what-each-content-kind-does) |
| `recipes.handlers` | a list | Written by sous while the config is built: one `{ recipe, purpose, file, handler }` entry for each handler a subscribed recipe from a trusted repository, or one of the project's own recipes, lists; see [Handlers](handlers.md) |
| `varMappings` | environment variable name | Binds one name to one recipe variable, written `namespace/recipe/variableName` with an optional `repo:` qualifier |
| `projectRecipes` | fixed fields | `paths` and `exclude`: where the project's own recipes are, and which of them it leaves out; see [Your project's own recipes](project-recipes.md) |
| `recipes.repository`, `recipes.namespaces` | fixed fields; a list | Written by sous while the config is built: the project's own `sous.repo.yaml` as `{ file, manifest }`, and each `sous.namespace.yaml` found above its own recipes as `{ file, dir, name?, description? }` |
| `recipes.copies` | a list | Written by sous while the config is built: one `{ recipe, dir, version?, holders?, repository?, tracked, unavailable?, index, copy }` entry for each copy of every active recipe (and of a version pinned for some holders alone, with `holders`). `dir` is the recipe's folder; `repository` (`{ root, recipePath }`) is the folder holding the copied files at their repository paths (the working copy for a linked or project recipe, the `+copies` store entry for an installed one) and the recipe's path in it, absent when the copied files are not on this machine, with `unavailable` saying why when that is known; `tracked` is true when only files git tracks are taken; `index` is the copy's place in the manifest's `copies`, and `copy` the copy with its defaults filled in |
| `recipes.requirements` | a list | Written by sous while the config is built: one `{ recipe, version?, file, sous?, plugins? }` entry for each active recipe whose manifest states `requires`. `sous build` and `sous update` check the plugins in it before writing anything |

A repository's `url` may be a URL or an absolute path to one on this machine, read by the `local` provider
with identical trust. A hand-written entry is laid over sous's default field by field, so an entry holding
`{ enabled: false }` is a complete opt-out, and a written `url` repoints the repository while the rest of
the default stands.

### recipes: what each content kind does

One block per content kind a subscribed recipe publishes. A recipe's `config` contents join the config, not the
output files, and a recipe's own config file may set `recipes.skills` only; `recipes.memories` chooses what the project
includes, so it is dropped from a recipe's layer with a warning.

- `recipes.skills.outputs` (`string[]`, default none): your own directories recipe skill bundles are written
  into, besides every skills directory a plugin for an agent tool names. `${var}` is substituted as in any config path. The
  built-in Claude Code plugin adds `<project root>/.claude/skills`, so skills land there with no setting. When no
  plugin names a skills directory and this list is empty, skills go nowhere, and the build says why. `${projectRoot}` is set by sous;
  setting `projectRoot` in any `_vars` is an error.
- `recipes.memories.first` (`string[]`, default none): recipes whose memories lead the `#memories` view. An entry
  is a glob over `namespace/recipe` keys (`communication/*`), or a regular expression written between two slashes
  (`/^tool-usage\//`); a string, because the config is plain JSON data and cannot hold a `RegExp`.
- `recipes.memories.exclude` (`string[]`, default none): recipes whose memories the view leaves out, and the
  build's unincluded-memory warning never lists. The same entry forms as `first`.

There is no `prompts` block.

A copied file is a file of the recipe at its landing path, so every kind treats it as one of the recipe's own:
`skills`, `claude-code-plugin` and `claude-code-agent` write it with the rest (a `verbatim: true` file keeps its
name, `.tpl.` included, and its bytes), `memories` compiles it into the memories file like any memory, and a
`config` file a copy brings in joins the config like any other. A copied file no group matches reaches no
output, but the recipe's templates can include it.

`recipes.contents` is a list sous writes itself while it builds the config: one entry per `contents` group of
each subscribed recipe (`recipe`, `dir`, `kind`, `include`, `exclude`), its expressions evaluated. Read it with
`sous config get recipes.contents`; plugins that publish a kind read it too.

## Managed config layers

Three files in a project's `conf.d/` are written by sous rather than by a person, in the machine-written
`500` to `599` band described under [Layers and merging](config-layers.md#the-managed-5xx-layer-band). They
are `.jsonc` so they can carry real comments, and each opens with a header saying what it is:

| Layer | Holds | Written by |
|-------|-------|-----------|
| `500-repos.jsonc` | `repos` | `sous repo add`, `sous repo remove` |
| `510-subscriptions.jsonc` | `subscriptions`, `declinedRecommendations` | `sous subscription add`, `remove`, `enable` and `disable`; `sous subscription add` and `sous update` when a recommendation is declined |
| `520-var-mappings.jsonc` | `varMappings` | `sous vars ask` |

```jsonc
// This file is managed by sous. Sous edits these files by key; you may edit
// them too, and your comments, key order and formatting are kept.
//
// It records the repositories this project trusts. The 'sous repo add' and
// 'sous repo remove' commands write the entries under 'repos'.
//
// It is JSON with comments (.jsonc): line comments, block comments and trailing
// commas are all allowed here.
{ "repos": { "qa-recipes": { "url": "/home/me/Projects/qa", "addedBy": "user" } } }
```

A write rewrites only the bytes of the entry that changes, staging the result and renaming it over the file,
so an interrupted write leaves the previous layer rather than a truncated one. A layer still carrying its
old `.json` name is read as a fallback and migrates on the next write: the `.jsonc` file is written and the
`.json` one removed, so a project never ends up with both, which would be a hard config error.

No file is special to sous when it reads the config: a `conf.d` file of your own that sorts after 510 can
override a subscription the managed file lists, such as switching it off on one machine (see
[On one machine only](repositories-consuming.md#on-one-machine-only)).

## Where to go next

- [Repositories](repositories.md): the model, trust, and the lockfile
- [Consuming recipes](repositories-consuming.md): adding, subscribing and building
- [Authoring a repository](repositories-authoring.md): writing and releasing recipes
- [Providers](repositories-providers.md): how a URL becomes a repository identity
- [Troubleshooting repositories](repositories-troubleshooting.md): what each error means
