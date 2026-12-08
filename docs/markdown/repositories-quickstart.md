# Repositories Quickstart

Twelve steps take you from an empty directory to a project whose agent skills come from the
official recipe repository (`the-pantry`) and from a repository you wrote yourself, with a lockfile
a colleague can restore from. Budget about ten minutes.

This page is the guided tour; [Repositories](repositories.md) explains the model behind it, and
[Consuming recipes](repositories-consuming.md) and
[Authoring a repository](repositories-authoring.md) are the reference guides for each half. You
need sous on your path (`npm install -g @sous-io/sous`), git, and a network connection for the two
steps that reach GitHub. Output below is trimmed: sous prints absolute paths and a banner that are
left out here, and a line reading `...` marks rows removed for length.

## 1. Create a project

A sous project is a directory with a `.sous/` directory in it holding one config file. One line is
a valid config:

```bash
export SOUS_HOME=~/tmp/sous-quickstart
mkdir -p ~/projects/my-project/.sous
cd ~/projects/my-project
echo 'name: my-project' > .sous/sous.config.yaml
```

Everything else has a default: skills compile into `<project root>/.claude/skills` (where the
Claude Code plugin built into sous puts them), and the lockfile, the state file and the `conf.d`
files sous writes land under `.sous/`. Outside a
walkthrough, `sous init` writes a fuller starting point (it imports the project's existing
`CLAUDE.md`, `AGENTS.md` and skills, and writes a commented `sous.config.jsonc`, the memories
source `.sous/MEMORIES.tpl.md`, the env files and the ignore blocks, and offers the git hooks) and runs the first
build for you; the one-line config is
used here so that each step shows one thing. `SOUS_HOME` puts
the machine-wide store somewhere throwaway, so this walkthrough leaves your real one alone. See
[The config file](configuration.md) for the keys you will want later.

## 2. Build once

```term
$ sous build
▶ Locking subscribed recipes:
    pinned: core/sous-skills at version 0.2.0.
  The lockfile has been updated. Commit it, so everyone building this project
    gets exactly these versions.
▶ Building:
  ✓ .claude/skills/about-sous/SKILL.md (~782 tokens)
  ✓ .claude/skills/about-sous-configuration/SKILL.md (~1,204 tokens)
  ✓ .claude/skills/about-agent-skills/SKILL.md (~1,937 tokens)
  ✓ .claude/skills/about-liquid-templates/SKILL.md (~1,486 tokens)
  ✓ .claude/skills/about-sous-repos/SKILL.md (~1,579 tokens)
  ✓ .claude/skills/about-sous-recipes/SKILL.md (~1,639 tokens)
  ✓ .claude/skills/create-skill/SKILL.md (~655 tokens)

  Files: 7 written (7 new), 0 unchanged.

✓ Done.
```

You subscribed to nothing and seven skills appeared. That is the `core` namespace, which every
project is auto-subscribed to at the version matching the CLI you are running. It carries the
skills that teach an agent what sous manages and why it must not hand-edit a generated file.

?> `core` ships inside the sous package and seeds the machine-wide store on first run, so this
step works with no network at all. It is an ordinary subscription and
[one line switches it off](repositories-consuming.md#opt-out-of-core).

## 3. See what is on offer

```bash
sous recipe list
```

```text
  Recipe                      Repository    Latest  Pinned  Subscribed  What it is
  --------------------------  ------------  ------  ------  ----------  ------------------------------
  communication/control-flow  the-pantry    1.0.0           no          Generic interaction skills
  core/sous-skills            sous          0.2.0   0.2.0   yes         What sous is, and how it works
  workflow/task-files         the-pantry    1.0.2           no          Per-branch task files
  ...
```

This reads the index of every repository the project trusts, from the cache while it is fresh and
from upstream once it is older than five minutes, and downloads no recipe. Both built-in repositories are trusted out of the box: `sous`, which publishes
`core`, and `the-pantry`, the official recipe repository.

Before subscribing to something, read it:

```bash
sous recipe show workflow/task-files
```

```text
    Repository     : the-pantry
    Latest version : 1.0.2
    Subscribed     : no
  ...
  The recipe's own files are not on this machine, so the questions it asks and
    the files it publishes are not known here. Subscribing to it fetches them.
```

On a machine that has never fetched the recipe, sous shows what the index knows: every published
version, and every dependency with the range it was declared with and the range the index records
for it. The questions it asks are not known until it is fetched; run the same command after
subscribing and it adds a table of the variables the recipe publishes.

## 4. Subscribe to a recipe

```bash
sous subscription add workflow/task-files
```

Sous states what subscribing does, asks once, resolves the whole dependency closure, downloads it,
then asks the questions nothing answers yet. Every variable this recipe publishes has a default and none
asks to be confirmed (`priority: high`), so each takes its default and nothing more is asked:

```text
▶ What was installed:
  Recipe                         Version  Repository    Why
  -----------------------------  -------  ------------  --------------------------
  workflow/sub-agent-delegation  1.0.0    the-pantry    needed by workflow/task-files
  workflow/task-files            1.0.2    the-pantry    you subscribed to it

▶ Defaults used:
    taskFileRoot   : .sous/tasks
    ticketIdExample: PROJ-1234
    ticketPrefix   : PROJ-
  A default is not stored as an answer, so a later version of its recipe may change it. To choose
    your own value, run 'sous vars ask <name>'.
```

To choose your own values, run `sous vars ask workflow/task-files`, which asks every question the recipe
publishes. A script, a pipeline or a coding agent has no terminal to answer on; the defaults answer there
too, and it passes in any value of its own:

```bash
sous subscription add workflow/task-files --yes \
  --answer taskFileRoot=docs/tasks \
  --answer ticketIdExample=ACME-1234
```

The answers land in `.sous/.env`, which is committed; a definition marked secret goes to the env
override for this project on your machine, outside the project. [Recipe variables](repositories-variables.md) covers the rest.

## 5. Look at what landed

`sous subscription add` finishes by building, so the files are already on disk. `ls .claude/skills`
now lists the seven `core` skills plus the seven this recipe ships, among them `about-task-files`,
`start-task` and `resume-task`. The build dependency contributes nothing: a recipe held through
`depends` is fetched and pinned, and its files stay out of your output.

Recipe files compile the way your own targets do, under the
[`.tpl.` convention](configuration.md#templates-and-the-tpl-convention): a file with `.tpl.` in
its name is rendered through LiquidJS and loses that segment (`SKILL.tpl.md` becomes `SKILL.md`),
and any other file is copied verbatim. They are tracked like every file sous writes, so
`sous prune` removes them when you unsubscribe. Where each kind lands is your project's decision,
under
[`recipes`](repositories-file-formats.md#recipes-what-each-content-kind-does).

## 6. Start a repository of your own

A recipe repository is also a sous project: `sous repo init` writes the repository, then runs
`sous init` in it, so its agent instructions and skills are compiled from its own `.sous/`. The
`sous repo` commands that work inside a repository find it by its `sous.repo.yaml`, not through
that config. Run this outside your project:

```bash
sous repo init ~/projects/my-recipes --name my-recipes --namespace workflow
```

```text
▶ Creating a recipe repository:
  written  sous.repo.yaml
  written  recipes/workflow/example/sous.recipe.yaml
  written  recipes/workflow/example/skills/example-skill/SKILL.tpl.md
  written  README.md
  written  CONTRIBUTING.md
  written  .gitignore
  written  .github/workflows/sous-release.yml
```

On GitLab (an `origin` remote on GitLab, or `--host gitlab`) the scaffold writes `.gitlab-ci.yml` instead of
`.github/workflows/sous-release.yml`, and warns that its release job needs a masked CI/CD variable named
`SOUS_RELEASE_TOKEN`; see [the scaffolded workflow](repositories-authoring.md#the-scaffolded-workflow). The
output goes on with what `sous init` writes and with its first build, which compiles the
memories file. The scaffold validates as written, and never replaces a file that already exists
(`--overwrite` does). `sous.repo.yaml` describes the namespaces and lists the recipe folders; each folder's
`sous.recipe.yaml` is one recipe, with its own version, and is heavily commented. To publish recipes from a
project you already have instead, run `sous repo init --for-project` in it; see
[Publish a project's own recipes](repositories-authoring.md#publish-a-projects-own-recipes).

## 7. Put something in the recipe

Edit `recipes/workflow/example/skills/example-skill/SKILL.tpl.md` into a real skill, then name the
recipe in its manifest:

```yaml
formatVersion: 1
namespace: workflow
name: example
version: 0.1.0
description: One paragraph saying what a project gets by subscribing to it.

contents:
  - kind: skills
    include:
      - skills/**/*.md
```

`contents` is what a subscriber receives, one group per kind (`skills`, `memories`, `prompts` or
`config`), each with globs relative to the recipe folder. Copying the folder is how you start a
second recipe; its path goes in the `recipes` list at the root.

## 8. Release it

Releasing reads versions from the recipe manifests, writes the published data (the catalog of
versions projects read), commits and tags, so the repository has to be a git repository with your
work committed:

```bash
cd ~/projects/my-recipes
git init -b main . && git add -A && git commit -m "First recipe"
sous repo release
```

Releasing commits and tags on your behalf, so `git config user.name` and `git config user.email`
have to be set in this repository first. Sous then prints the versions it would publish and what
the run would do, and asks once.

```text
  ...
▶ Publishing:
  workflow/example: publishing version 0.1.0.
  written  sous.repo.yaml
  Committed: Release workflow/example@0.1.0
  Created the tag workflow/example@0.1.0.
```

The published data goes into a `published:` block at the end of `sous.repo.yaml`, because the
repository has published nothing before; see
[Where the published data lives](repositories-file-formats.md#where-the-published-data-lives) for
the other places it can go. Add `--push` to push the commit and the tags in the same run, and
`--yes` to accept the plan without being asked, which is what the scaffolded workflow does. Never
edit the `published:` block by hand; the recipe manifests are the source of truth for versions, and
this command writes the catalog from them. `sous repo release --check` validates without publishing, and runs on a pull
request.

## 9. Add your repository to the project

Adding a repository is how you trust it, so sous asks before recording it. A path works as well as
a URL; sous reads a path through the built-in `local` provider:

```term
$ cd ~/projects/my-project
$ sous repo add ../my-recipes --name my-recipes
One repository has to be trusted before this can continue.
  my-recipes
    Location: /home/you/projects/my-recipes
    Required: my-recipes (required by this project)
// then what trusting means, and the question
? Do you trust this repository? (y/N) y
▶ Adding a repository:
    Repository: my-recipes
    Location  : /home/you/projects/my-recipes
    Provider  : local
    Namespaces: workflow
    Recipes   : 1
  This project now trusts 'my-recipes'. Nothing from it has been installed.
```

Sous reads the repository's `sous.repo.yaml` and the index it leads to, and nothing is installed. The entry lands
in `.sous/conf.d/500-repos.jsonc`, which is committed, so a colleague inherits the repository and
the trust decision together.

!> A repository on your own disk goes through the same question as a hosted one; its recipes still
run on this machine, and [Trust](repositories.md#trust) says what the decision covers. A local path is machine-specific, so a colleague cloning your project needs
that path to exist, or needs the repository pushed somewhere they can reach. To edit a repository
your project already subscribes to, use
[`sous repo link`](repositories-authoring.md#edit-a-repository-in-place) instead.

## 10. Subscribe to your own recipe

```bash
sous subscription add workflow/example
```

```text
➔ What was installed:
  Recipe            Version  Repository  Why
  ----------------  -------  ----------  --------------------
  workflow/example  0.1.0    my-recipes  you subscribed to it
```

Your skill is now in `.claude/skills/` beside the ones from the official recipe repository
(`the-pantry`). Nothing about a recipe's files is special once they are on disk, and nothing
distinguishes yours from anyone else's.

## 11. Commit the lockfile

```bash
sous subscription list
```

```text
  Subscription         Range        Pinned version             Origin    Enabled
  -------------------  -----------  -------------------------  --------  -------
  core                 0.2.0        core/sous-skills 0.2.0     built in  yes
  workflow/example     any version  workflow/example 0.1.0     user      yes
  workflow/task-files  any version  workflow/task-files 1.0.2  user      yes
```

Everything sous needs to rebuild this project is under `.sous/`, and it is all committed:

| File | Holds |
|------|-------|
| `.sous/sous.config.yaml` | your project's own config |
| `.sous/sous.lock.json` | the exact version and content hash of every recipe in use |
| `.sous/conf.d/500-repos.jsonc` | the repositories the project trusts |
| `.sous/conf.d/510-subscriptions.jsonc` | what the project subscribes to |
| `.sous/.env` | the answers to the recipes' questions, minus the secret ones |
| the rest of `.sous/conf.d/` | the README sous writes there, and the agent pointers beside it |

Gitignore compiled output (`.claude/`), the state file `.sous/sous.state.json`, and the secrets
file `.sous/.env.local`. The store on your machine is not in the project at all.

```bash
git add .sous && git commit -m "Subscribe to task-files and my own example recipe"
```

## 12. Restore on a second machine

A clone has the lockfile and the subscriptions and no store at all. `sous build` restores exactly
what the lockfile pins, asking nothing:

```term
$ git clone git@github.com:my-team/my-project.git
>> 100%
$ cd my-project
$ sous build
▶ Restoring recipes:
  This project's lockfile pins recipes that are not in the store on this machine,
    so they are being fetched at exactly the versions it records.
    restored: workflow/example
    restored: workflow/sub-agent-delegation
    restored: workflow/task-files
▶ Building:
  ✓ .claude/skills/about-task-files/SKILL.md (~942 tokens)

  Files: 1 written (1 new), 7 unchanged.

✓ Done.
```

Nothing was resolved and nothing was asked, because the lockfile already said what to fetch; see
[The lockfile](repositories.md#the-lockfile) for why restore decides nothing.

?> The store those recipes were restored into, `$SOUS_HOME/cache`, is machine-wide and disposable;
everything in it is re-fetchable from a lockfile pin. `SOUS_HOME` moves it, and is what step 1 set
so this walkthrough keeps its own; unset, the store is `~/.sous/cache`. To undo everything above,
`rm -rf ~/projects/my-project ~/projects/my-recipes ~/tmp/sous-quickstart`; on a store you mean to
keep, `sous repo gc` reclaims what no lockfile pins instead.

## Where to go next

- [Consuming recipes](repositories-consuming.md): dry runs, one-word refs, removal, `repo gc`
- [Authoring a repository](repositories-authoring.md): variables, editing in place, contributing
- [Recipe variables](repositories-variables.md): the resolution ladder and the `sous vars` commands
- [Repositories](repositories.md): trust, providers, freshness, and what lives where
- [Command reference](commands.md): every command and flag
- [Troubleshooting](repositories-troubleshooting.md): what the errors mean and how to clear them
