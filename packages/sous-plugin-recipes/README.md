# @sous-io/sous-plugin-recipes

Manages the recipes a project uses: which repositories it trusts, which recipes it subscribes to, the project's own recipes, the lockfile, and the local store of downloaded recipes.

The project's own recipes are the ones `projectRecipes.paths` covers (`.sous/recipes/*` by default). The `recipes.project` contributor reads them from the working tree on every build and adds them as `active-recipe` entities with `source: "project"` under the reserved repository name `project`; they have no lockfile or store entry. See `docs/markdown/project-recipes.md`.

It adds these commands:

| Command | Does |
| --- | --- |
| `sous repo add|remove|trust|list|search|gc|link|unlink` | work with recipe repositories |
| `sous subscription add|remove|enable|disable|list|update` | choose which recipes the project uses (`sous subscribe` also works) |
| `sous recipe list|show|update` | browse and update recipes |
| `sous namespace list|show` | browse a repository's namespaces |
| `sous lock show|rebuild` | see or rebuild the lockfile |

## Using it from another plugin

```ts
import type {} from "@sous-io/sous-plugin-recipes/types";

const active = ctx.services.get("recipes.active").list();
const published = ctx.services.get("recipes.published");
const atTag = await published.readSnapshot(await published.treeAt(repoDir, "review/checklist@1.2.0"));
await ctx.run("subscription.add", { ref: "workflow/task-files" });

// Expand recipe paths and work out each recipe's namespace, as for the project's own recipes.
const { recipes } = await ctx.services.get("recipes.finder").find({ root, paths: [".sous/recipes/*"] });
```

## Where things are

- `src/part-a/`: subscriptions, trust, the lockfile and the store.
- `src/part-b/`: fetching, resolving, links and the core recipe.
- `src/part-b/index-cache/`: the `recipes.index-cache` service, which reads what a repository publishes and keeps a copy under `$SOUS_HOME/cache/_indexes/`. `published-read.ts` reads `sous.repo.yaml` first and follows it to an embedded index, an index file or the tags (shared with linked checkouts and `recipes.published` `readIndex`); `from-tags.ts` builds the index of a tags-only repository, kept under `$SOUS_HOME/cache/_tags/`; `read-chain.ts` tries a host's read strategies in order.
- `src/part-b/published/`: the `recipes.published` service, the one implementation of what a repository publishes about each version, used by `sous repo release` and by clients reading a repository. `tree-reader.ts` reads a working tree or a commit in the git object store; `snapshot.ts` reads a repository from either; `describe.ts` and `settle.ts` work out each version's facts.
- `src/part-b/project/`: the project's own recipes: the `recipes.finder` service (`finder.ts`: expanding recipe paths, working out namespaces) and the `recipes.project` contributor (`project-contributor.ts`).
- `src/part-b/plugins/recipe-plugins.ts`: loading recipe plugins, and `mayRunCode`, which decides whether a recipe's code may run (shared with sous-plugin-handlers).
- `src/part-a/intents/`, `src/part-b/index.ts`: the commands. Each intent returns `IntentOutputs`: the work is done by a data function, and a `*-outputs.ts` file beside it (and `src/part-a/outputs.ts`, the pieces they share) builds the Command Variables, tables, lists, notes and follow-up outputs that command shows. `toPlain()` of the outputs is the declared result in `types.ts`, an object (a list is `{ subscriptions: [...] }`, `{ repos: [...] }`, and so on).
- `src/types.ts`: every service and intent.

## Testing

```bash
pnpm --filter @sous-io/sous-plugin-recipes test
```
