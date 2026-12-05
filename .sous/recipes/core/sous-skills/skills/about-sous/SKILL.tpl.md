---
name: about-sous
description: >
  YOU MUST load this skill when you cannot edit a file in this project, are asked why
  a file keeps reverting, want to change a skill, memory or other file that came from a
  recipe, need to know where the source of truth for any managed file lives, need to
  understand what this project's configuration system is, or a sous command fails because
  migrations have not run.
user-invocable: false
---

# About Sous

Sous (`sous`) is a CLI tool that compiles markdown templates and manages output files
for AI coding agents. It reads a central configuration, resolves variables, and
copies or renders files to their destinations in this project.

## Files You Must Never Edit

Sous manages certain files in this project by compiling them from a central source.
**You must never edit these directly.** Your changes will be overwritten the next time
Sous runs. Sous copies the edited file to `.sous/backups/<date>/<time>/` first and says so
in its output, but the edit no longer takes effect:

- `.claude/`: Claude Code configuration, skills, and instructions
- `.codex/`: Codex configuration and skills
- `.claude/rules/SOUS-MEMORIES.md` and `AGENTS.override.md`: the memories files Sous compiles for
  Claude Code and Codex
- Any file you did not create yourself in a designated source directory

If you need to change something in one of these files, the change must be made at the
source, in the central configuration this project uses with Sous.

## Where the Instructions Come From

In a project `sous init` set up, Sous owns all agent configuration. Each coding tool's plugin
compiles one memories file that tool reads in every session: `.claude/rules/SOUS-MEMORIES.md` for
Claude Code, which Claude Code loads beside any `CLAUDE.md` the project has, and, once a project
turns Codex on, `AGENTS.override.md`, which holds the project's `AGENTS.md` first. They and
`.claude/skills/` are gitignored build output, so `sous build` recreates them after a clone.
Their source is `.sous/MEMORIES.tpl.md`, which holds no instructions itself; it includes:

```markdown
@memories/**/*.md
@#memories/**/*.md
```

- The first line pulls in this project's own memories: every markdown file under
  `.sous/memories/`, such as `.sous/memories/imported/` (the `CLAUDE.md` or `AGENTS.md` the
  project had before `sous init`) or `.sous/memories/project.tpl.md`. To change the
  instructions, edit one of these files or add one, then run `sous build`. A memories file that
  compiles to nothing is not written.
- Files those memories include by a line holding only `@path.md` were moved or copied to
  `.sous/includes/<their path from the project root>`, outside `memories/`, so each one appears
  only where its include line is. Edit them there.
- The second line pulls in the memories of every recipe this project subscribes to; change those
  upstream, as described below.

In a project `sous init` set up, the project's own skills live in `.sous/skills/` (the
`skillsRoot` answer `sous init` writes), and the config compiles them into `.claude/skills/`;
skills the project had in `.claude/skills/` before `sous init` were moved there. A project skill
with the same name as a recipe skill wins, and the build warns that the recipe's copy was not
written. Whatever `sous init` moved was backed up first to `.sous/backups/<date>/<time>/`.

## Changing a File That Came From a Recipe

A file whose footer names a recipe (`This skill comes from the <namespace>/<recipe> recipe`)
is published by a recipe repository. Its Source Path points into sous's machine-wide store,
which is read-only build input: an edit there is lost and reaches nobody. Change it upstream:

1. `sous repo contribute <namespace>/<recipe>` links a working copy of the recipe's
   repository on a new branch; the project's builds read from it until the contribution
   is finished, so an edit shows up on the next `sous build`.
2. Edit the recipe in that working copy, raising its version (YOU MUST load
   `about-sous-recipes`).
3. `sous repo contribute <namespace>/<recipe> --finish` proposes the change and unlinks.

YOU MUST load `about-sous-repos` before running these commands.

`sous repo contribute` is ALWAYS the default way to change a recipe's file, because the steps a
contribution needs are built into it. Open a pull request directly in the recipe's repository
only when the user explicitly asks for one. When a sous command fails, report the failure to the
user, with the command and its output, so sous can be fixed; NEVER work around it.

## Where Your Skills Live

Skills for this project live at `{{ skillsRoot }}`. That is the source directory Sous
compiles from. Create and edit skills there, never in `.claude/skills/` or
`.codex/skills/` directly.

YOU MUST load `create-skill` when creating a new skill for this project.

YOU MUST load `about-sous-configuration` when creating or editing the project's sous
config (`sous.config.*`, `conf.d/` layers), defining or debugging config variables, or
diagnosing a ConfigError.

YOU MUST load `about-sous-repos` when working inside a recipe repository (one with a
`sous.repo.yaml` at its root or in `.sous/`), and `about-sous-recipes` when creating or changing a recipe.

## Sous's Shared Recipes

The `about-sous`, `about-sous-configuration`, `about-sous-recipes`, `about-sous-repos`,
`about-agent-skills` and `about-liquid-templates` skills, the `create-skill` command and the
always-loaded memory that says the project uses sous all come from the `core/sous-skills` recipe, which
the sous repository (https://github.com/sous-io/sous) publishes itself, as the built-in
repository `sous`. Every project trusts it and subscribes to `core`; it cannot be switched off,
and `subscriptions: { core: { enabled: false } }` is the only way to drop `core`. A copy of the
recipe also ships inside the installed sous package, where it seeds the machine-wide store so a
fresh, offline install still has these skills.

Their source is in that repository, under `.sous/recipes/core/sous-skills/`. Never edit a
compiled copy of them inside a consuming project; that copy is build output and is overwritten
on the next sous run.

Every other shared recipe sous offers comes from the official recipe repository, `the-pantry`
(https://github.com/sous-io/the-pantry), which every project also trusts; nothing in it is
subscribed until the project subscribes to it, and `repos: { "the-pantry": { enabled: false } }`
switches it off.

## Trust and Activation

Trust is the only security boundary sous draws. Adding a repository is trusting it, and
that authorizes its recipes to run code on this machine: code sous runs itself and code an
agent runs, such as skill scripts and hooks. Sous sandboxes neither; trusted code runs
with the user's own permissions. Before a repository is trusted, nothing from it runs; the
trust question reads only its index.

Subscribing decides what is switched on, not what is safe. A recipe is active when the
project subscribes to it, directly or through its namespace, or when an active recipe
lists it under `subscribes`. Only an active recipe adds anything to the project: output files,
skills, tool hooks, tool plugins (such as a Claude Code plugin) and Sous plugins (code that
extends sous itself). A recipe held only through `depends` is a library: an active recipe may
include, call or import its files, but it adds nothing to the project itself. A recipe an active
recipe lists under `recommends` is only offered: `sous subscription add` and `sous update` ask about
it, and a yes makes it one of the project's own subscriptions. A no is recorded under
`declinedRecommendations` in `.sous/conf.d/510-subscriptions.jsonc`; `sous subscription add` with
that ref, or deleting the entry, undoes it. `--yes` never accepts a recommendation;
`--accept-recommendations` and `--decline-recommendations` answer every one, and without a
terminal and without either, each stays pending and is listed in the output.

The project's own recipes (under `.sous/recipes/` by default; `projectRecipes.paths` in the config
sets where) are active with no subscription and no trust question, since they are files in the
project itself. Every build reads them from the working tree, so an edit to one takes effect on the
next `sous build`, with no release. Sous lists them under the reserved repository name `project`
(`project:tooling/review-helpers`). Edit them in place: unlike a recipe in the store, they ARE the
source. YOU MUST load `about-sous-recipes` before creating or changing one.

A recipe's Sous plugin runs inside sous while sous builds the project's config, with the user's
own permissions, so it is code from that recipe's repository like any other. A recipe may also
require plugins from npm; `sous subscription add` refuses it while one is missing or outside
its version range, and offers to install it. Run `sous plugins show` to list every loaded plugin
and what it added.

## Migrations After an Upgrade

A newer sous may bring migrations: steps that bring the project's files in line with it. Every
command runs the waiting ones first. Without a terminal (as when an agent runs sous), a
migration that asks a question stops the command with "Sous was upgraded without running
migrations, please run 'sous migrate' or 'sous doctor', first", listing each question. Run
`sous migrate --dry-run` to see what would run, ask the user each listed question, then run
`sous migrate --answer <name>=<value>` with their answers. `--yes` takes every default without
asking the user; use it only when the user agrees to the defaults.

## New Checkouts

In a project set up with `sous init hooks`, a new checkout gets its dependencies and agent files
without anyone running sous. What is covered:

- `git worktree add`, a branch checkout, a pull and a rebase: the hooks in `.githooks/` run
  `scripts/init-new-worktree.mjs`, which copies the gitignored files listed at its top from the
  main checkout, installs and builds when needed.
- A fresh clone: its first install runs the script through the package script (`prepare`, or
  `postinstall` for Yarn). Until then git runs none of the hooks.
- A Claude Code session that starts in a checkout without the agent files: the `SessionStart`
  hook in `.claude/settings.json` builds them in the background and says so at the start of the
  session. Read the memories file once its log says the checkout is ready.

Not covered: a cloud session or CI (an install with `CI` set builds nothing), a worktree created
without checking files out (`git worktree add --no-checkout`), and a project without the hooks.
When the agent files are missing and nothing is building them, run
`node scripts/init-new-worktree.mjs`, or `sous build` in a project without the script.

## Sous's Own Documentation

Sous's full documentation ships inside the installed package as plain markdown
at `{{ sousRootPath }}/docs/markdown/`. Read `_sidebar.md` there first; it is
the index of what exists. When you need to understand a sous feature beyond
what the skills cover, read these files before guessing or searching the web:
they match the INSTALLED version of sous, unlike the online copy
(https://sous.io/markdown/#/), which tracks the latest release.
The reference content is still being written; the index shows what exists so
far.

## Source for this Skill

This skill comes from the `core/sous-skills` recipe, installed by sous from a recipe
repository. It was compiled from a template, so edit the source, never this output file. To
change it, propose the change to `sous-io/sous`, under `.sous/recipes/core/sous-skills/`.

- Source Path: {{ sousTemplatePath }}
