# The Recipe Manifest in Full

The details of `sous.recipe.yaml` (or `.yml`, or `.json`) that the `about-sous-recipes` skill
leaves out: unknown keys, every content kind, expressions and inline content, `config` files,
`edits`, and how `depends`, `subscribes` and `recommends` name their targets. `copies` (files from
elsewhere in the repository) has its own file, [copies.md](copies.md). The schema itself is
described at https://sous.io/markdown/#/repositories-file-formats, which tracks the latest
release.

## Unknown Keys

A key sous does not know is ignored, at any depth, so a manifest written for a newer sous still
reads; a sous older than 1.2.0 refuses the whole manifest instead. In a manifest of the project's
own recipes, every command that reads it warns about each such key ("It is a typo, or a key a newer
Sous reads"); in a subscribed recipe's manifest, sous says nothing outside `--debug`.
`sous repo release` lists each one as a warning, and `sous repo release --check` fails on it, so a
typo never reaches subscribers. Keys starting with `x-` are ignored with no warning, which makes
them the place for notes of the publisher's own (`x-maintainer: platform`).

A `contents` group, a `copies` entry or a `recommends` entry that sous cannot read (a value it does
not know, a missing field) is left out alone, and the rest of the manifest is read. An expression
anywhere in `copies` is the exception: it makes the whole manifest unreadable. A group whose kind no
loaded plugin registers is not left out: it fails the subscriber's build (see "Contents").
Anywhere else, a value sous does not know makes the whole manifest unreadable.

## Requiring a Sous Version

```yaml
requires:
  sous: ">=1.9.0"
```

A range has its plain npm meaning, as in `depends`: `"1.9"` is any 1.9.x, and a bare `"1.9.0"` is
exactly 1.9.0, which shuts out every later sous (`sous repo release` warns about one). The index
publishes each version's `requires`, so a subscriber's sous outside the range takes the newest
version it can use instead, and says so; a project whose lockfile already pins that version stops
at `sous build`, and at `sous update` unless a newer version it can use is published, until its sous
is upgraded.

When a recipe uses a key a newer sous added:

- If the recipe still does the right thing without the key (an older sous only goes without that
  feature), nothing more is needed.
- If dropping the key would change what the keys beside it mean, or remove a restriction (an
  exclusion, a narrower `include`), set `requires.sous` to the first version that reads it.

A sous that predates `requires.sous` (1.7.0 and earlier) ignores it too, so for those the
release's warnings about keys only newer versions read still matter.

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

A Sous plugin may register more kinds, so any lowercase, hyphenated name is accepted. A group
whose kind no loaded plugin registers fails the subscriber's build, with an error naming the kind
and the recipe; `sous repo release` refuses one when nothing the recipe names (`requires.plugins`, `subscribes`,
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
one removed and one added, which is a major version raise. Only files in the recipe's own folder
count: an edit to a copied file alone changes no item there (the version's copies hash records it).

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
