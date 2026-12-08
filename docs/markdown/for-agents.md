# For agents

This page is for an AI coding agent working in a project that uses Sous. Sous builds the agent's
instruction files (memories, skills, commands and other agent settings) from source templates in
the project and from shared recipes published in recipe repositories. Everything the agent reads
about how to behave in such a project was built by `sous build`, so the agent changes it by
changing the source.

## Built files and their sources

Never edit a file Sous built. The next build overwrites the change, and nobody else receives it.
Sous backs the edited file up to `.sous/backups/` first, but the edit no longer takes effect.

The built files include:

- `.claude/rules/SOUS-MEMORIES.md` (Claude Code), `AGENTS.override.md` (Codex) and
  `.agents/rules/SOUS-MEMORIES.md` (Oh My Pi): the memories file each coding tool reads in every
  session.
- `.claude/skills/` and `.agents/skills/`: the compiled skills.
- Any other file a target in the project's config writes.

Their sources:

- **The project's own memories**: the markdown files under `.sous/memories/`, included by
  `.sous/MEMORIES.tpl.md`.
- **The project's own skills**: the directory the project's `skillsRoot` answer names
  (`.sous/skills/` in a project `sous init` set up).
- **The project's own recipes**: the folders under `.sous/recipes/`. These are sources; edit them
  in place.
- **Subscribed recipes**: published by a recipe repository and kept in Sous's machine-wide store,
  which is read-only build input. Change them upstream, as described below.

A built skill names its source path at its end, under "Source for this Skill". After changing a
source, run `sous build`.

## Changing a file that came from a recipe

`sous repo contribute <namespace>/<recipe>` is always the default way to change a recipe's file,
and is strongly preferred:

1. `sous repo contribute <namespace>/<recipe>` links a working copy of the recipe's repository on
   a new branch. The project's builds read from it until the contribution is finished.
2. Edit the recipe there, and raise its version.
3. `sous repo contribute <namespace>/<recipe> --finish` proposes the change and unlinks.

Open a pull request directly in a recipe repository only when the user says so. When a Sous
command fails, report the failure (the command and its output) so it can be fixed, rather than
working around it.

[Contributing a change](repositories-contributing.md) describes the whole flow.

## The skills that explain Sous

Every project receives these skills from the `core/sous-skills` recipe. Load the matching one
before changing any of the agent's own instructions or settings:

- `about-sous`: which files Sous owns, where each one's source lives, and how to change a file
  that came from a recipe.
- `about-sous-configuration`: the Sous config files, config variables, and where a setting belongs.
- `about-sous-recipes`: a recipe's manifest, its version, its variables and the files it ships.
- `about-sous-repos`: recipe repositories, and releasing and proposing changes to them.

`about-agent-skills` and `create-skill` cover writing a skill, and `about-liquid-templates` covers
`.tpl.` templates.

## Config and variables

- The project's config is `.sous/sous.config.jsonc` (or another `sous.config.*`), with layers in
  `.sous/conf.d/` applied over it. `sous config show` prints the result.
- A recipe's variables are answered in `.sous/.env` (shared, committed) and, for machine-specific
  answers and secrets, the env override for this project on this machine (`--for-me`). `sous vars` lists them with their answers, and `sous vars ask` answers them.

## New worktrees

A new worktree or clone has no built files until the first build; the git hooks
`sous init --hooks` installs run it in each new worktree.

## Further reading

- [Your project's own recipes](project-recipes.md)
- [Consuming recipes](repositories-consuming.md)
- [Contributing a change](repositories-contributing.md)
- [The config file](configuration.md)
- [Variables](config-variables.md)
- [Command reference](commands.md)
