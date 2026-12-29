# Repositories

A **repository** publishes shared agent configuration that any project can subscribe to. It is
an ordinary git repository holding a few manifest files and some markdown, and sous reads it the
way a package manager reads a registry: an index says what exists, a project says what it wants,
and a lockfile records exactly what it got.

This page is the map: the vocabulary the system is built from, the two repositories every
project starts with, how a single build fits them together, and where every file lands on disk.
The task-oriented guides are listed at the bottom.

## The vocabulary

### Repositories

A repository is the unit of distribution and the unit of trust; you add one to a project, and
everything else flows from that. Its root holds `sous.repo.yaml`, which names the repository,
describes its namespaces and lists where its recipes live.

```yaml
# sous.repo.yaml
formatVersion: 1
name: agent-recipes
namespaces:
  workflow:
    description: Recipes about how work moves through a project.
recipes:
  - recipes/workflow/task-files
```

### Namespaces

A namespace groups related recipes inside one repository. It is a plain name, it is never
versioned, and a project can subscribe to a whole namespace in one command.

```term
$ sous namespace list
▶ Namespaces in the repositories this project trusts:

  Namespace   Repository  Recipes  Subscribed  What it is
  ----------  ----------  -------  ----------  ------------------------------------------
  quality     qa                2  no          Recipes that exercise the edges.
  workflow    qa                2  no          Recipes about how work moves.
```

### Recipes

A recipe is the unit you subscribe to and the only thing that carries a version. It may hold
skills, memories, prompts, config layers and variable definitions in any mixture, and
subscribing to it gets all of them. A recipe may ship a plugin for a coding tool (a Claude Code
plugin, say), and it may ship a plugin for sous itself, as one bundled file (see
[Recipes that ship sous plugins](repositories-authoring.md#recipes-that-ship-sous-plugins)). A recipe may
also require sous plugins from npm. A recipe is one folder, and it may also ship files from elsewhere in its
repository, such as the project's docs inside a skill (see
[Copy files from elsewhere in the repository](repositories-authoring.md#copy-files-from-elsewhere-in-the-repository)).

```yaml
# recipes/workflow/task-files/sous.recipe.yaml
formatVersion: 1
namespace: workflow
name: task-files
version: 1.0.2
contents:
  - kind: skills
    include:
      - skills/**/*.md
```

A recipe is named by a **ref**: `workflow` for a whole namespace, `workflow/task-files` for one
recipe, `workflow/task-files@^1.2.0` to constrain the version, and
`the-pantry:workflow/task-files` when two trusted repositories publish the same ref and sous
needs to be told which one you meant. A one-word ref is a guess at a name, and sous works it out:
a namespace first, a recipe second, across every repository the project trusts. The full grammar
is in [Refs: how anything is named](repositories-file-formats.md#refs-how-anything-is-named).

### Subscriptions

A subscription is your project saying it wants a recipe or a namespace. It is recorded in a
config layer sous writes, `.sous/conf.d/510-subscriptions.jsonc`, so it is committed and travels
with the project.

```jsonc
{
  "subscriptions": {
    "workflow/task-files": {
      "addedAt": "2026-09-12T07:01:30.123Z",
      "addedBy": "user"
    }
  }
}
```

### Dependencies

A recipe manifest can declare two relationships to other recipes, and they differ in exactly one
respect: whose files end up in your project. `depends` fetches, pins and trust-gates the target
and makes it addressable while rendering, but keeps its files out of your output; `subscribes`
does all of that and lands the target's files in your project too. Under either list, the variable
questions the target publishes are asked (see [Recipe variables](repositories-variables.md)).

```yaml
depends:
  - workflow/qa-helper                                       # a sibling in this repository
  - github://sous-io/the-pantry/workflow/task-files@^1.0     # one in another repository
subscribes:
  - quality/code-review
```

Both name their targets by location, written as a **locator URL** or any other URL form
([the forms](repositories-file-formats.md#ref-forms)) when the target lives in another repository,
never by a short name a consuming project chose; a curated bundle is simply
a recipe made mostly of `subscribes` entries. Because both lists are
declarative YAML rather than code, sous can read the whole dependency closure before fetching any
of it, which is what makes the trust decision answerable up front.

A third list, `recommends`, names recipes that work well beside this one but that it does not need. A
recommendation lands nothing by itself: sous asks the subscriber about each one, showing the author's
reason, and a yes makes it one of the project's own subscriptions. A no is remembered in the project's
config, so sous does not ask again. See [Recommended recipes](repositories-consuming.md#recommended-recipes).

```yaml
recommends:
  - quality/lint-rules
  - ref: quality/test-coverage
    reason: >-
      /review flags untested changes much more precisely when the coverage skill is present.
```

A recipe that uses `recommends` needs sous 1.2.0 or later.

### The lockfile

`.sous/sous.lock.json` records the exact version, content hash and holder of everything the
project uses. It is committed, and a fresh clone rebuilds precisely what it describes.

```json
{
  "formatVersion": 1,
  "recipes": {
    "workflow/qa-helper": {
      "hash": "sha256-78660ab9889e707a38befd193ad565f7d76fbf017e049f1ae87372bb2c69698d",
      "kind": "subscribes",
      "repo": "qa",
      "requestedBy": ["project"],
      "version": "0.1.0"
    }
  },
  "repos": {
    "qa": { "identity": "localhost/home/me/projects/qa", "url": "/home/me/Projects/qa" }
  }
}
```

Restore decides nothing: it never resolves a range, never picks a newer version and never
prompts. Anything that would change what is installed changes the lockfile first, as a diff you
can read in review.

A subscription or a repository that only an override file sets (a config file outside the project,
listed in `$SOUS_HOME/global.config.jsonc`) is never pinned in `.sous/sous.lock.json`, so the
committed file reads the same on every machine. Its pins go to the override lockfile,
`$SOUS_HOME/overrides/locks/<key>.lock.json`, one per project folder (each checkout and worktree has
its own), where `<key>` is the first 16 hex digits of the SHA-256 of the project's root path; the
file records that root under `project`. A recipe that a project subscription also needs stays in
the project lockfile. Every command reads the two files as one lockfile, and each write splits it
again: once the override is gone, the next build drops its pins and deletes the override lockfile.

### The store

The store is one machine-wide cache of fetched recipes, at `~/.sous/cache`, keyed by the
repository's identity rather than by the short name any one project gave it. It is disposable:
every entry is re-fetchable from the pins in some project's lockfile, so deleting it costs a
download and nothing else.

```text
~/.sous/cache/github.com/sous-io/the-pantry/workflow/task-files/1.0.3/
~/.sous/cache/_indexes/github.com/sous-io/the-pantry.json
```

A version that copies files from elsewhere in its repository has them in a second entry beside it,
`1.0.3+copies/`, at their repository paths.

`sous repo gc` collects the store back to a size cap, least recently used first, never evicting
an entry the lockfile of the project you run it in still pins; entries another project pins may
go, because they are re-fetchable from that project's lockfile. It also removes the download
folders (`.sous-restore-*`, `.sous-fetch-*`) that a build stopped with Ctrl-C left in the store,
once they are more than an hour old; every download removes such folders too before it starts.
It keeps a version's `+copies` entry whenever it keeps the version.

### Trust

Adding a repository **is** trusting it. There is no separate trust command and no
trusted-but-not-added state: until a repository is added, sous downloads nothing from it, not
even its index.

```term
$ sous repo add https://github.com/my-team/agent-recipes
// sous prints the repository, its location and what trusting it means
Do you trust this repository? (y/N)
```

Trusting a repository trusts every namespace and recipe in it, including recipes published later,
and it is the only security boundary sous draws. Trust authorizes those recipes to run code on your
machine with your own permissions, whether sous runs it during a build or your agent runs it (a
skill's scripts, a hook), and sous sandboxes neither. Before a repository is trusted nothing from it
runs, and the question itself reads only its manifest and its index. Sous cannot tell you whether a repository
deserves that, and says so rather than implying otherwise. Where there is no terminal to ask on, the
run fails and names the repositories and the exact command that grants the trust:

```text
Error: One repository has to be trusted before this can continue, and sous is not
  running where it can ask.
  Why: the '--non-interactive' flag was passed.

  agent-recipes: https://github.com/my-team/agent-recipes
    agent-recipes (required by project)

  Trusting a repository trusts every namespace and recipe in it, and
  subscribing to something inside it can run scripts on this machine.
  Add each repository deliberately, with its URL:

    sous repo add https://github.com/my-team/agent-recipes --name agent-recipes --trust
```

!> Trust semantics do not soften for a repository already on your disk. A local path added
through the `local` provider goes through the same ceremony, because its recipes still run on
this machine.

Subscribing decides what is switched on, and it is not a second security gate. A recipe is
**active** when the project subscribes to it directly or through its namespace, or when an active
recipe lists it under `subscribes`; only an active recipe registers entry points of its own, such as
output files, skills, tool hooks, tool plugins and sous plugins. A recipe held only through `depends` is a library:
an active recipe may include, call or import its files, but it registers nothing itself. Activation
keeps a project from running what it has no use for and keeps unrelated recipes from colliding;
everything in a trusted repository is already trusted. Nothing inside a repository runs, a sous
plugin included, until the repository is trusted.

The project's own recipes, under `.sous/recipes/` by default, are active whenever the project's
recipe paths cover them, with no subscription and no trust question: they are files in the
project's own repository. Sous lists them under the reserved repository name `project`. See
[Your project's own recipes](project-recipes.md).

A subscription can be switched off on one machine and left on for everyone else, for example from
a `conf.d` file of your own. A switched-off subscription is not built: its outputs are pruned, its
variables are not asked, and its pins stay in the committed lockfile. `sous subscription disable <ref>`
and `sous subscription enable <ref>` switch one off and on for everyone, because they edit the
committed `conf.d/510-subscriptions.jsonc`.

## The built-in repositories, and core

Every project trusts two repositories without `sous repo add`:

- **`sous`** ([`sous-io/sous`](https://github.com/sous-io/sous)), the sous repository itself. It
  publishes one namespace, `core`, and its one recipe, `core/sous-skills`. It cannot be switched
  off.
- **`the-pantry`** ([`sous-io/the-pantry`](https://github.com/sous-io/the-pantry)), the official
  recipe repository. Its namespaces are drawn from the canonical [skill categories](skill-categories.md).
  Nothing in it is subscribed until you subscribe to it.

`core` is the exception. It holds the skills that teach an agent what sous is, why generated files
must not be hand-edited and where the source of a managed file lives, and one memory, loaded in
every session, that points the agent at them (`recipes.memories.exclude` leaves it out, as for any
recipe; see [Consuming recipes](repositories-consuming.md)); without them an agent will
cheerfully edit a compiled `CLAUDE.md`. So `core` is subscribed in every project, pinned to the
sous CLI version you are running, and a copy ships inside the package and seeds the store on first
run, so a fresh install needs no network at all.

```term
$ sous subscription list
▶ Subscriptions:

  Subscription        Range        Pinned version            Origin    Enabled
  ------------------  -----------  ------------------------  --------  -------
  core                0.2.0        core/sous-skills 0.2.0    built in  yes
  workflow/qa-helper  any version  workflow/qa-helper 0.1.0  user      yes
```

These are ordinary config entries a person could have written by hand:

- `subscriptions: { core: { enabled: false } }` is the only way to drop `core`.
  `sous subscription remove core` writes it for you, keeping core's pin in the lockfile, and
  `sous subscription add core` clears it again. See
  [Opt out of `core`](repositories-consuming.md#opt-out-of-core) for what you give up.
- `repos: { "the-pantry": { enabled: false } }` switches the official recipe repository off.
- `repos: { sous: { enabled: false } }` is a config error that names the `core` setting above.

**Upgrading from `sous-recipes`.** [`sous-recipes`](https://github.com/sous-io/sous-recipes) is no
longer built in; each of its recipes is retired and names its new home. The first command a project
runs with sous 1.3.0 or later runs a migration that moves each pin to the same recipe in
`the-pantry`, at the newest version it publishes (one patch above the last `sous-recipes` version:
1.4.2 becomes 1.4.3), drops the `core` pin so the next build pins `core` from `sous`, raises an
exact version in a subscription to the new one (a range that still matches is left alone), and
adds `repos.the-pantry.enabled: false` beside any `repos.sous-recipes.enabled: false`. It reads
`the-pantry` once, so it needs the network; see [`sous migrate`](commands.md#sous-migrate).

?> Subscribe to a whole namespace when it is one coherent set your team owns end to end. In the
official recipe repository, prefer subscribing to recipes one at a time, so a recipe published later
does not arrive in your project unasked. `core` is the deliberate exception.

## One build, end to end

Four steps take a team repository from nothing to compiled skills.

**Add the repository**, which asks you to trust it and fetches its index, nothing more:

```term
$ sous repo add https://github.com/my-team/agent-recipes
▶ Adding a repository:
    Repository: agent-recipes
    Location  : https://github.com/my-team/agent-recipes
    Provider  : github
    Namespaces: quality, workflow
    Recipes   : 4
  This project now trusts 'agent-recipes'. Nothing from it has been installed.
```

**Subscribe to a recipe.** Sous resolves the dependency closure, shows what it will install,
asks about any repository a dependency needs that you have not trusted, records the subscription
and the pins, then builds:

```term
$ sous subscription add workflow/task-files
➔ What was installed:
  Recipe               Version  Repository     Why
  -------------------  -------  -------------  ----------------------
  workflow/task-files  1.0.2    agent-recipes  you subscribed to it
➔ Lockfile:
  Adding workflow/task-files version 1.0.2
```

**Answer the questions** the recipe publishes. A question is asked only when a subscribed recipe
needs a variable, no valid answer is already in scope, and no default answers it (a recipe can mark a
variable `priority: high` to have its default confirmed), and the answers land in this project's env
files. See [Recipe variables](repositories-variables.md).

**Build.** Every later build reads the pins, restores anything missing from the store, then
compiles the recipe's files into your project's agent directories alongside your own templates:

```term
$ sous build
▶ Restoring recipes:
  This project's lockfile pins recipes that are not in the store on this machine,
    so they are being fetched at exactly the versions it records.
    restored: workflow/task-files
▶ Building:
▷ SKILL.tpl.md:
    Entry Point: ~/.sous/cache/github.com/my-team/agent-recipes/workflow/task-files/1.0.2/skills/start-task/SKILL.tpl.md
  ✓ /home/me/my-project/.claude/skills/start-task/SKILL.md (~1,996 tokens)

  Files: 1 written (1 new), 7 unchanged.
```

Skills go to `<project root>/.claude/skills`, the skills directory the built-in Claude Code plugin names, and the
[`recipes`](repositories-file-formats.md#recipes-what-each-content-kind-does) block adds destinations of
your own. Memories are not copied as files; one include line in your instruction source pulls them in (see
[Recipe memories](repositories-consuming.md#recipe-memories)).

By default a build uses what the lockfile pins and does not talk to the network. Two things
change that: **always-pull**, which installs a newer in-range version whenever one exists (set on a
repository, a namespace or a recipe with `sous set always-pull`, and carried down to everything an
always-pull recipe brings in; see
[Version settings](repositories-consuming.md#version-settings)), and
the **freshness window** (`store.freshnessSeconds`, five minutes by default), which decides how
often sous looks upstream at all. A failed check never breaks a build; the last good index stands
and the build says so. See
[Control freshness and the store](repositories-consuming.md#control-freshness-and-the-store).
A **linked** repository sits outside all of it: `sous repo link` points one repository's
resolution at a working copy on your machine, bypassing versions, the lockfile and freshness
checks, so every build announces it loudly. See
[Edit a repository in place](repositories-authoring.md#edit-a-repository-in-place).

## Where everything lives

| Location | Holds | Committed |
|----------|-------|-----------|
| `.sous/sous.lock.json` | the exact versions and hashes in use | yes |
| `.sous/conf.d/500-repos.jsonc` | the repositories the project trusts | yes |
| `.sous/conf.d/510-subscriptions.jsonc` | what the project subscribes to | yes |
| `.sous/conf.d/520-var-mappings.jsonc` | environment variable mapping records | yes |
| `.sous/recipes/` | the project's own recipes, by default (`projectRecipes.paths`) | yes |
| `.sous/sous.links.json` | this project's linked working copies | no |
| `.sous/repos/` | working copies cloned by `sous repo link` | no |
| `~/.sous/cache/` | the machine-wide recipe store | not in a project at all |
| `~/.sous/repos/` | working copies linked with `--global` | not in a project at all |
| `~/.sous/sous.links.json` | the machine-wide links map | not in a project at all |

The user-level directory is `~/.sous`, and `SOUS_HOME` moves it. Unlike `SOUS_CONFIG` and
`SOUS_DIR`, it does not decide which project is active, so it may be set in `.sous/.env.local` or
`.sous/.env` as well as in the shell.

The three files in the `500` to `599` band are written by sous, by key, so your comments and
formatting survive a write; you may edit them, and you may hand-write `repos:`, `subscriptions:`
and `varMappings:` in your primary config instead, which sous never touches. See
[Managed config layers](repositories-file-formats.md#managed-config-layers).

Every directory sous creates for its own bookkeeping explains itself: the first time it creates
one it writes a short `README.md` saying what the directory is, who writes to it, whether you may
edit it and whether it is committed. Agent plugins add one-line pointer files beside it that tell
their agent to read the README: the built-in Claude Code plugin adds a `CLAUDE.md`, and a plugin for an
agent that reads `AGENTS.md` adds that. Each file is written once, none is ever overwritten, and
directories holding rendered output are left alone.

## Including recipe files in your own templates

A template may pull in a file from a recipe through the reserved `~` sigil, naming the recipe's
published identity and then the path inside it, on a line of its own. Any part may be a glob, and a
`repo:` qualifier may start the path to say which repository when two publish the same namespace:

```text
@~workflow/qa-helper/_partials/review-steps.md
@~workflow/qa-helper/_partials/*.md
```

A glob includes every file it matches: at each folder its own files first, then its sub-folders, names
compared ignoring case, with `_` first, then digits, then letters (see
[Include syntax](configuration.md#include-syntax)); a glob that matches nothing includes nothing and its line
is removed. The `~` is required. A bare `@path` is always a relative path or a declared alias, so an include
line can never quietly stop meaning a file on disk. In your own templates, `~<namespace>`
resolves against every recipe the lockfile pins, whatever brought it in: a recipe you subscribe
to, a member of a set you subscribe to, or a library another recipe depends on. Inside a recipe,
it resolves only against that recipe's own `depends` and `subscribes` at the versions the
lockfile pins. The path after the recipe name may not be absolute or hold a `.` or `..` segment.

A file a recipe [copies](repositories-authoring.md#copy-files-from-elsewhere-in-the-repository) from elsewhere
in its repository is included by the path it lands at in the recipe, as if it were in the recipe's folder:
`@~review/checklist/_partials/review-rules.md` for a copy whose `destination` is `_partials`. A copied file the
copy marks `verbatim: true` is included exactly as written, frontmatter included, never rendered and never read
for include lines.

An include naming a recipe the lockfile does not pin fails the build. When sous can tell what
used to bring the recipe in (a switched-off subscription, or an earlier version of a set that
listed it), the error names it:

```text
  Error: Include not found: @~workflow/member/memories/member.md
  in file: .sous/MEMORIES.tpl.md
  namespace: workflow
  recipe: workflow/member
  The namespace "workflow" holds no recipe named "workflow/member".
  Version 1.0.0 of "omakase/house" brought "workflow/member" in, but the version this project
    pins, 1.1.0, does not, so the lockfile no longer pins it.
  Subscribe to "workflow/member" directly to keep including it, or remove the include.
```

## Where to go next

- [Quickstart](repositories-quickstart.md): an empty project to a compiled skill, in order
- [Consuming recipes](repositories-consuming.md): adding, subscribing, building, removing
- [Your project's own recipes](project-recipes.md): recipes kept in the project and used live
- [Authoring a repository](repositories-authoring.md): writing recipes, releasing, contributing
- [Recipe variables](repositories-variables.md): the resolution ladder and the question flow
- [Providers](repositories-providers.md): `github`, `gitlab` and `local`, and what each one can do
- [Repository file formats](repositories-file-formats.md): every manifest, index and schema
- [Command reference](commands.md): every command and flag
- [Troubleshooting](repositories-troubleshooting.md): what the errors mean and how to clear them
- [Skill categories](skill-categories.md): the category list the official recipe repository uses
