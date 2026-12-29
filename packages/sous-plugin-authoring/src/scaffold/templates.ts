/**
 * The files `sous repo init` writes, as plain string builders.
 *
 * These are deliberately not templates run through a template engine. A
 * scaffolded repository is read by a person before it is read by a machine, so
 * every file here is written to be explained: the comments are the point, and a
 * rendering step would only stand between the author of the scaffold and the
 * author of the new repository.
 *
 * Every builder returns a complete file, ending in a newline.
 */

import type { RepoManifest } from "@sous-io/sous-plugin-formats/types";

const RECIPE_MANIFEST_BASENAME = "sous.recipe";
const REPO_MANIFEST_BASENAME = "sous.repo";

/** What every builder needs to know about the repository being scaffolded. */
export type ScaffoldContext = {
  /** The repository's short name, used as its suggested name and in the README. */
  name: string;
  /** The one namespace the scaffold declares. */
  namespace: string;
  /** The example recipe's name. */
  recipe: string;
  /** The example recipe's folder, relative to the root; default `recipes/<namespace>/<recipe>`. */
  recipeDir?: string;
  /** The version of sous doing the scaffolding. */
  sousVersion: string;
  /** The CI workflow file the repository host scaffolds, when one does. */
  workflow?: string;
  /** What the host calls a proposal; default "pull request". */
  proposalNoun?: string;
};

/** The path, relative to the repository root, of the example recipe's folder. */
export function exampleRecipePath(context: ScaffoldContext): string {
  return context.recipeDir ?? `recipes/${context.namespace}/${context.recipe}`;
}

/**
 * The repo manifest of a full recipe repository: its name, a placeholder
 * description, its one namespace and its one recipe. It is written with the
 * formats plugin's writer, which puts the hand-edited fields first and adds
 * nothing about where the published data goes: the first release embeds it.
 *
 * @param context - The repository being scaffolded.
 */
export function buildRepoManifest(context: ScaffoldContext): RepoManifest {
  return {
    formatVersion: 1,
    name: context.name,
    description: "One paragraph saying what this repository publishes and who it is for.",
    namespaces: {
      [context.namespace]: { description: "What the recipes in this namespace have in common." },
    },
    recipes: [exampleRecipePath(context)],
  };
}

/** The folders a project's own recipes live in, as a project's `projectRecipes.paths` names them by default. */
export const PROJECT_RECIPES_PATTERN = ".sous/recipes/*";

/**
 * The repo manifest of a project that publishes its own recipes: its name, and
 * the folders its recipes are in.
 *
 * @param context - The project.
 */
export function buildProjectRepoManifest(context: ScaffoldContext): RepoManifest {
  return { formatVersion: 1, name: context.name, recipes: [PROJECT_RECIPES_PATTERN] };
}

/**
 * The example recipe manifest: one publishable unit, with the variables section
 * shown as commented-out example.
 *
 * @param context - The repository being scaffolded.
 */
export function buildRecipeManifest(context: ScaffoldContext): string {
  return `# A recipe manifest: one publishable unit, with its own version.
#
# Copy this folder to start a new recipe. The 'recipes' list in this
# repository's ${REPO_MANIFEST_BASENAME}.yaml must name the new folder, or a
# pattern matching it.

formatVersion: 1

namespace: ${context.namespace}
name: ${context.recipe}

# Recipe metadata is the source of truth for versions. 'sous repo release'
# bumps this field and keeps the matching git tag consistent with it.
version: 0.1.0

description: >-
  One paragraph saying what this recipe gives a project that subscribes to it.

# Build dependencies: fetched, pinned and addressable from this recipe's own
# files, but their files do NOT enter a subscriber's output.
# depends:
#   - core/shared-partials@^1.0.0

# Co-subscriptions: subscribing to this recipe subscribes the project to these
# as well, in full. Their questions run and their files DO enter the output.
# subscribes:
#   - workflow/task-files

# Recommendations: recipes that work well beside this one but that it does not
# need. Sous asks the subscriber about each one, showing its reason, and only a
# yes subscribes to it. Needs sous 1.2.0 or later on every subscriber.
# recommends:
#   - quality/lint-rules
#   - ref: quality/test-coverage
#     reason: Lets this recipe flag untested changes.

# Copies: files from elsewhere in this repository that this recipe ships as its
# own, such as the project's docs carried as a skill's reference files. The
# 'include' and 'exclude' patterns start at the repository's root, and only
# files git tracks are taken. The files land under 'destination', a folder
# inside this recipe, where 'contents' below publishes them like any file here.
# 'verbatim: true' writes them byte for byte, never rendered as templates.
# Needs sous 1.8.0 or later on every subscriber; an older sous builds this
# recipe without the copied files.
# copies:
#   - include:
#       - docs/**/*.md
#     exclude:
#       - docs/adrs/**
#     destination: skills/example-skill/references/docs
#     verbatim: true

# The files this recipe contributes, grouped by what they are. Paths are
# relative to this folder.
contents:
  - kind: skills
    include:
      - skills/**/*.md

# Variables this recipe needs answered. A definition is a specification, never a
# value: sous asks the question only when a subscribed recipe needs the variable
# and no valid answer is already in scope.
#
# Every definition must carry a 'description' and an 'example'. The description
# is the paragraph shown above the question and by 'sous vars show <name>'; it
# says, in full sentences, what the setting is for, what the default does, and
# what else is acceptable. The prompt is one plain question, nothing more. The
# example is a realistic sample answer, shown with the question so nobody has to
# guess what a good one looks like; it is documentation only and is never
# stored, so use 'default' for a value a project should actually start with.
#
# variables:
#   - name: apiBaseUrl
#     type: url
#     prompt: Which API should this project talk to?
#     description: >-
#       Every request this recipe generates is sent to one deployment of the API,
#       and this setting says which one. The default points at the public
#       production host, but any deployment you can reach works, including a
#       staging host or a service running on your own machine.
#     example: https://api.example.com
#     default: https://api.example.com
#     required: true
#
#   - name: serviceToken
#     type: string
#     # Name an environment variable explicitly to reuse a value the environment
#     # already carries. When omitted, 'sous repo release' derives one.
#     env: SERVICE_TOKEN
#     prompt: What is this project's service token?
#     description: >-
#       This recipe authenticates every call it makes with a service token, which
#       is issued per project and is not shared between them. Create one under
#       Settings, then Tokens, and give it read access to the project you are
#       configuring. There is no default; a token is always specific to you, and
#       it is stored in the gitignored env file so it never reaches git.
#     example: svc_0123456789abcdef0123
#     # A secret is always written to the gitignored '.sous/.env.local'.
#     secret: true
#     scope: local
#     validate:
#       minLength: 20
`;
}

/**
 * The placeholder skill the example recipe contributes. It is named
 * `SKILL.tpl.md`, as every skill is, because it ends with the footer every
 * skill carries, and the footer's source path is only filled in by a render.
 *
 * @param context - The repository being scaffolded.
 */
export function buildExampleSkill(context: ScaffoldContext): string {
  return `---
name: example-skill
description: >-
  Replace this with the sentence that tells an agent when to load the skill.
  Say what the skill covers and name the situations that should trigger it.
---

# Example skill

This file is a placeholder written by 'sous repo init'. Replace it with a real
skill, or delete it once the ${context.recipe} recipe has content of its own.

A skill is ordinary markdown. Everything under this recipe's 'contents' entry is
compiled into a subscribing project's agent skill directory, so what you write
here is what an agent reads there. The '.tpl.' in this file's name means it is
rendered as a LiquidJS template on the way, and the name it is written under
drops the '.tpl.'.

## What to put here

Describe the concept the skill covers, then the rules an agent should follow
when it applies. Keep it short enough to be read in full, and point at reference
files for anything long.

## Source for this Skill

This skill comes from the \`${context.namespace}/${context.recipe}\` recipe, installed by sous from a recipe
repository. It was compiled from a template, so edit the source, never this output file.

- Source Path: {{ sousTemplatePath }}
`;
}

/**
 * The README, explaining the layout in plain language to whoever opens the
 * repository next.
 *
 * @param context - The repository being scaffolded.
 */
export function buildReadme(context: ScaffoldContext): string {
  const recipeDir = exampleRecipePath(context);
  return `# ${context.name}

A sous recipe repository. It publishes **recipes**, grouped into
**namespaces**, that other projects subscribe to.

## Layout

\`\`\`
${REPO_MANIFEST_BASENAME}.yaml                 what this repository publishes, and what it has published
${recipeDir}/
  ${RECIPE_MANIFEST_BASENAME}.yaml               one recipe: its version, contents and variables
  skills/                        the files that recipe contributes
\`\`\`

## The two files

**\`${REPO_MANIFEST_BASENAME}.yaml\`** declares the namespaces this repository
publishes and lists every recipe folder in it. Its fields are hand-written, and
it is the first thing sous reads. Below them, \`sous repo release\` records the
catalog: every recipe, every published version, and a content hash for each
one. Do not edit the catalog by hand, and keep comments out of the file: sous
rewrites it whole.

**\`${RECIPE_MANIFEST_BASENAME}.yaml\`** describes one recipe: which namespace it
belongs to, what version it is at, what it depends on, which of its files a
subscriber receives, and which variables it needs answered. It is hand-written
too, and its \`version\` field is the source of truth for versions.

## Adding a recipe

1. Copy \`${recipeDir}\` to a new folder under \`recipes/\`.
2. Edit its \`${RECIPE_MANIFEST_BASENAME}.yaml\`: set the namespace, the name, the
   version and the contents.
3. Add the new folder's path to the \`recipes\` list in
   \`${REPO_MANIFEST_BASENAME}.yaml\`.
4. ${checkStep(context)}

## Publishing

Commit your recipe changes, then run \`sous repo release\`. It shows you what it
would publish and asks once, then raises the version of every recipe whose files
changed since the tag that last published it, updates the catalog, commits
both, and cuts an annotated tag for each version. Add \`--push\` to push
the commit and the tags, or push them yourself.

Useful ways to narrow or steer it:

\`\`\`bash
sous repo release --dry-run                    # show the plan and stop
sous repo release --namespace ${context.namespace}            # only this namespace
sous repo release --recipe ${context.namespace}/${context.recipe}   # only this recipe
sous repo release --bump minor                 # a minor step instead of a patch
sous repo release --include-unchanged          # release everything in scope anyway
\`\`\`

On a branch other than \`main\`, a release bumps and commits but cuts no tags:
tags are cut on the default branch, ${tagStep(context)}. Pass \`--tag\` to cut them
anyway. Tags are shaped \`namespace/recipe@version\`, and a version is published
when its tag exists.

To propose a change to a repository you do not maintain, commit it and run
\`sous repo submit\`, which validates everything first and then opens a
${noun(context)} through your repository host's own command line tool.

## Contributing

Improvements are welcome, including new recipes. Contribution instructions in this repository are
written for agents: \`CONTRIBUTING.md\` says why. This repository is also a sous project, so run
\`sous build\` after cloning: it compiles the agent instructions (the memories file each coding
tool reads) and skills from the sources in \`.sous/\`.

## Using it

In any project that has a sous config:

\`\`\`bash
sous repo add <the URL of this repository>
sous subscribe ${context.namespace}/${context.recipe}
sous build
\`\`\`

Adding a repository is what trusts it, so read a repository before you add it.

## Working on it

\`sous repo link\` points a project at a working copy of this repository instead
of at a published version, so you can edit a recipe and rebuild without
releasing anything:

\`\`\`bash
sous repo link ${context.name} /path/to/this/checkout
\`\`\`

Builds say loudly when a repository is linked. Run \`sous repo unlink ${context.name}\`
to go back to published versions.

## License

This repository has no license yet. Until it has one, others may read it but not reuse it; add a
\`LICENSE\` file before publishing.
`;
}

/**
 * `CONTRIBUTING.md`: why this repository publishes no contribution
 * instructions for people, and where an agent starts instead. It is the
 * `CONTRIBUTING.md` of `sous-io/the-pantry`, the official recipe repository,
 * word for word apart from the name, because that repository is the model
 * every scaffold follows.
 *
 * @param context - The repository being scaffolded.
 */
export function buildContributing(context: ScaffoldContext): string {
  return `# Contributing to ${context.name}

Sous is built for agentic coding, so this repository does not publish contribution instructions for
people. Everything here is written for agents to read.

Any agent working in this repository is assumed to have, at minimum, the sous core skills, such as
\`about-sous\`, \`about-agent-skills\`, \`about-sous-repos\` and \`about-sous-recipes\`. They explain
everything an agent needs to know to contribute: how a recipe is written, how its version is raised,
and how a change is checked, proposed and released.

This repository is also a sous project. Run \`sous build\` after cloning: it installs those skills
and compiles the agent instructions from the sources in \`.sous/\`.
`;
}

/** The name of the block the scaffold keeps in `.gitignore` and `README.md`, between sous's marker comments. */
export const SCAFFOLD_BLOCK = "recipe-repository";

/**
 * The lines of the scaffold's block in the repository's `.gitignore`. A
 * recipe repository holds text, so this stays short: editor and operating
 * system leftovers. The block is added to an existing `.gitignore` without
 * touching its other lines. `sous init`, which `sous repo init` runs next,
 * adds its own block for the files a build writes, and keeps sous's
 * machine-local files out of git with `.sous/.gitignore`.
 */
export function gitignoreLines(): string[] {
  return [
    "# Operating system and editor leftovers",
    ".DS_Store",
    "Thumbs.db",
    "*.swp",
    "",
    "# Dependencies, if a recipe ever needs any",
    "node_modules/",
  ];
}

/**
 * The lines of the scaffold's block in the repository's `.gitattributes`:
 * every text file is checked out with LF line endings. Sous hashes a recipe's
 * files byte for byte, so a checkout that turned them into CRLF (git on
 * Windows, by default) would change every recipe's hash and fail the release
 * checks. The block is added to an existing `.gitattributes` without touching
 * its other lines.
 */
export function gitattributesLines(): string[] {
  return [
    "# Sous hashes recipe files byte for byte, so every checkout keeps LF line endings.",
    "* text=auto eol=lf",
  ];
}

/**
 * The lines of the section `sous repo init --for-project` adds to a
 * project's `README.md`: that the project publishes recipes, and how another
 * project uses them.
 */
export function readmeSectionLines(): string[] {
  return [
    "## Recipes",
    "",
    "This project publishes [sous](https://sous.io) recipes: the folders `" + REPO_MANIFEST_BASENAME + ".yaml` lists under",
    "`recipes`. `sous repo release` publishes a new version of each recipe that changed.",
    "",
    "To use them in another project that has a sous config:",
    "",
    "```bash",
    "sous repo add <the URL of this repository>",
    "sous subscribe <namespace>/<recipe>",
    "sous build",
    "```",
  ];
}

/** What a proposal is called in the files a scaffold writes. */
function noun(context: ScaffoldContext): string {
  return context.proposalNoun ?? "pull request";
}

/** The README's step that says what checks a proposed change. */
function checkStep(context: ScaffoldContext): string {
  if (context.workflow === undefined) {
    return (
      `Open a ${noun(context)}. Run \`sous repo release --check\` on it, by hand or in\n` +
      "   continuous integration, to check that everything is consistent before it is merged."
    );
  }
  return (
    `Open a ${noun(context)}. The workflow in \`${context.workflow}\`\n` +
    "   checks that everything is consistent before it can be merged."
  );
}

/** The README's words for who cuts the tags after a merge. */
function tagStep(context: ScaffoldContext): string {
  return context.workflow === undefined
    ? "by \`sous repo release --ci --push\` after the merge"
    : `by the workflow in\n\`${context.workflow}\` after the merge`;
}
