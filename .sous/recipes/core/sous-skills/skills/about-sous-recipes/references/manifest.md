# The Recipe Manifest in Full

The details of `sous.recipe.yaml` (or `.yml`, or `.json`) that the `about-sous-recipes` skill
leaves out: unknown keys, every content kind, expressions and inline content, `config` files,
`edits`, and how `depends`, `subscribes` and `recommends` name their targets. The schema itself is
described at https://sous.io/markdown/#/repositories-file-formats, which tracks the latest
release.

## Unknown Keys

A key sous does not know is dropped with a warning, so a manifest written for a newer sous still
reads; a sous older than 1.2.0 refuses the whole manifest instead. Keys starting with `x-` are
dropped with no warning, which makes them the place for notes of the publisher's own
(`x-maintainer: platform`). The same holds inside a content group, a variable definition and the
other nested objects.

## Contents

Each `contents` group has a `kind`, `include` globs (at least one) and optional `exclude` globs,
relative to the recipe folder.

The kinds:

- `skills`: written to every skill destination the subscriber's config names (`recipes.skills`),
  such as `.claude/skills/` for Claude Code.
- `memories`: reach the subscriber's always-loaded instruction files (see "Shipping Memories" in
  the skill).
- `prompts`: accepted, but nothing takes them yet, and the subscriber's build warns.
- `config`: config files merged into the subscriber's config (below).
- `claude-code-plugin`: a Claude Code plugin folder (one holding `.claude-plugin/plugin.json`).
  Each folder directly under the include pattern's fixed part is one plugin, written to
  `.claude/skills/<folder>`. Only Claude Code receives it.
- `claude-code-agent`: Claude Code agent files (Markdown with frontmatter), written to
  `.claude/agents/` with their sub-folders kept. Only Claude Code receives them.

A Sous plugin may register more kinds, so any lowercase, hyphenated name is accepted. A kind no
loaded plugin registers stops the subscriber's build, naming the kind and the recipe;
`sous repo release` refuses one when nothing the recipe names (`requires.plugins`, `subscribes`,
its own `plugin`) could register it, and warns otherwise.

```yaml
contents:
  - kind: skills
    include: [skills/**/*]
  - kind: claude-code-plugin
    include: [plugins/**]
  - kind: claude-code-agent
    include: [agents/**/*.md]
```

### Expressions and Inline Content

A subscriber's build adds each group to its config (`recipes.contents`), so any value in a group,
or a whole group, may be a config expression (`$if`, `$elseif`, `$else`, `$expr`) or a `$file`,
worked out in the subscriber's project. A condition can read the recipe's own answers,
`host.platform`, `harness.id` and `env.<NAME>`. An `include` item may also be inline content,
with the path it is treated as having; inline content is a Liquid template only when that path
contains `.tpl.`.

```yaml
contents:
  - $if:
      expr: "harness.id == 'claude-code'"
      then:
        kind: skills
        include: [claude/**]
  - kind: skills
    include:
      - skills/**/*
      - $inline: |
          Say hello.
        path: skills/hello/SKILL.md
    exclude:
      - $if:
          expr: "jiraEnabled != true"
          then: skills/jira-*/**/*
```

`sous config get recipes.contents` shows what the groups gave in a project. The expression
syntax is in `about-sous-configuration`.

### Config Files

A `config` file is merged into the subscriber's config beneath the project's own files, so the
project always wins. It MUST be `.json`, `.jsonc`, `.yaml` or `.yml`; a `.js` or `.ts` file is
refused, because sous never runs code from a repository to read it. Only these top-level keys
are kept, and every other key is dropped with a warning: `_aliases`, `_vars`, `compilation`,
`runtimeContext`, `store`, `varMappings`, and under `recipes` only `skills`. A recipe may not add a
repository, a subscription, a declined recommendation, a tool, or a plugin (a recipe ships its
plugin through `plugin` instead). Its `_vars` MUST NOT set a variable sous sets itself, such as
`projectRoot`; that is a config error.

### What a Release Records

A release records each item the groups match (a skill by its folder, a memory or prompt by its
path without extensions), so a subscriber's `sous update` and build list which skills, memories
and other files a new version adds, updates and removes. Renaming a skill's folder reads there as
one removed and one added, which is a major version raise.

## Edits

`edits` lists changes to document files the recipe does not own, such as a rule in
`.claude/settings.json`. Each entry names `file` (relative to the project root) and one or more
operations, or a file-less operation such as `ensureDirectoryExists`. A subscriber's build adds
each entry to the config key `editor.edits`, and sous applies it on every build. An entry may be an
expression, and a value may come from a `$file`:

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

Reading the manifest checks only that each entry names an operation; the whole entry is checked when the config is built, and a malformed one stops the build. Before writing an entry, YOU MUST load
the `about-sous-configuration` skill and read its `references/file-edits.md`: every operation and
its parameters, the assertions that guard them, when edits run and are undone, and how a recipe's
entry differs from one in a project's own config.

## How Depends, Subscribes and Recommends Name a Recipe

- A bare `namespace/recipe` (or `namespace` for all of it) names a sibling in the same repository.
  With no range it means `^<the sibling's version at release>`, the same major version. An `@`
  range follows npm's rules and MAY be exact (`workflow/qa-helper@1.2.0`) when this recipe needs
  certainty; the subscribing project's lockfile is the only thing that pins an exact version.
- A recipe in another repository is named by its location: a `github://` or `gitlab://` locator
  (`github://example-org/team-recipes/review/wording@^1.0`), an HTTPS or SSH URL, or a URL copied
  from the browser. A ref is stored and printed as its published identity (namespace and recipe),
  never as a folder path. Any spelling that settles to one identity is accepted, a folder path
  included; `sous repo release` settles one that needs the other repository's index, and fails
  rather than guess.
- `local://` locators and short repository names (`the-pantry:`) are refused: both are one
  project's private view of a repository, and a published manifest is read everywhere.

In one of the project's own recipes, a bare `namespace/recipe` means a project recipe first, and
may also name a recipe in a repository the project trusts.

A `recommends` entry is a ref, or `{ ref, reason }`. The `reason` is shown to the subscriber on
one line, cut at 280 characters, so put its point in the first sentence.
