---
summary: A project's own recipes are read from its working tree on every build as the reserved repository `project`, never downloaded or locked, and may run code without a trust question.
extends: ["0017", "0032"]
related: ["0045"]
issues: [47]
packages: ["sous-plugin-recipes", "sous-plugin-handlers"]
laws: ["L8"]
---

# ADR 0057: The project's own recipes are read from its working tree on every build

The issue is [#47](https://github.com/sous-io/sous/issues/47) (A project uses its own recipes from the paths
its config names, `.sous/recipes/*` by default). The page for users is
[project-recipes](../../../project-recipes.md).

## Context

A project could use a recipe only by subscribing to a recipe repository. A project that keeps recipes in its own
tree (this repository does, in `.sous/recipes/`) had no way to use them as recipes without publishing them first.
Two questions followed: whether such a recipe is downloaded and pinned like a subscribed one, and whether its
plugins and handlers need the trust question that a recipe from another repository gets (ADR 0017).

## Decision

1. **Recipes kept in the project are read from the working tree on every build.** The config key
   `projectRecipes.paths` names where to look (`.sous/recipes/*` by default) and `projectRecipes.exclude` leaves
   some out. Each one enters the build as an active recipe of the reserved repository name `project`, and its
   config layers, plugins, handlers and contents join the config loop as those of any active recipe do.
2. **Nothing is downloaded or locked for them.** The working tree is the only source, so the lockfile never
   holds them.
3. **A subscribed recipe with the same key as a project recipe is not built.** It keeps its pin, and the build
   prints one line saying the project's recipe is used instead.
4. **What a project recipe needs from other repositories is reached as a subscription's recipes are**, and
   locked with the project recipe's key as its holder.
5. **Their plugins and handlers load with no trust question.** They are files in the project the user already
   owns and runs, so asking whether to trust them would ask the user about their own code.
6. **Following law L8 (ADR 0032),** the project's own `sous.repo.yaml` enters the config as `recipes.repository`
   and each `sous.namespace.yaml` found as `recipes.namespaces`.

## Consequences

- Editing a project recipe and rebuilding is the whole workflow; there is nothing to publish or update.
- A project recipe can run code on the build with no prompt, so a project that accepts a pull request accepts the
  code in its recipes the same way it accepts any other code.
