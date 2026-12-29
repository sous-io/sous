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

It also offers `always-pull`, `range` (also `max-version` and `version`), `prerelease` and `enabled` to
`sous set`, `sous get` and `sous unset` (sous-plugin-settings), as `setting` entities
(`src/part-a/settings/`). The `recipes.versions` service works out each recipe's settings in effect and where
each came from (`src/part-a/version-settings.ts`); see `docs/markdown/repositories-consuming.md`, "Version
settings".

## Using it from another plugin

```ts
import type {} from "@sous-io/sous-plugin-recipes/types";

const active = ctx.services.get("recipes.active").list();
const published = ctx.services.get("recipes.published");
// Reads sous.repo.yaml and expands its `recipes` (folders or globs) through the finder; configName
// is the sous config's `name`, for a recipe whose namespace is worked out from it.
const atTag = await published.readSnapshot(await published.treeAt(repoDir, "review/checklist@1.2.0"), { configName: "harbor-web" });
// What the index records about a version's copies: from the working tree, or a checkout of its tag.
const copied = await published.copiesOf({ root: repoDir, tracked: true }, atTag.recipes[0]); // { hash, sources } or undefined
await ctx.run("subscription.add", { ref: "workflow/task-files" });

// The version settings in effect for a recipe, and where each came from.
const versions = ctx.services.get("recipes.versions");
const pulls = versions.shouldAlwaysPull("workflow/task-files");
const from = versions.describeSource(versions.range("workflow/task-files").source); // "the subscription to the namespace 'workflow'"

// The files a recipe's `copies` bring in: from the config for an active recipe, or explicitly
// (a release, on a working tree or a checked-out tag).
const copies = ctx.services.get("recipes.copies");
const listing = copies.ofRecipe(ctx.config, "acme/widget");
const atTree = copies.list({ root, recipePath: "recipes/widget", copies: manifest.copies ?? [], recipe: "acme/widget", tracked: true });

// Expand recipe paths and work out each recipe's namespace, as for the project's own recipes.
const finder = ctx.services.get("recipes.finder");
const { recipes } = await finder.find({ root, paths: [".sous/recipes/*"] });
// The same in any tree, such as a repository at a tag.
const atTagFound = await finder.findIn(await published.treeAt(repoDir, "review/checklist@1.2.0"), { paths: ["recipes/*"] });
```

## Where things are

- `src/part-a/`: subscriptions, trust, the lockfile and the store.
- `src/part-b/`: fetching, resolving, links and the core recipe.
- `src/part-b/index-cache/`: the `recipes.index-cache` service, which reads what a repository publishes and keeps a copy under `$SOUS_HOME/cache/_indexes/`. `published-read.ts` reads `sous.repo.yaml` first and follows it to an embedded index, an index file or the tags (shared with linked checkouts and `recipes.published` `readIndex`); `from-tags.ts` builds the index of a tags-only repository, kept under `$SOUS_HOME/cache/_tags/`; `read-chain.ts` tries a host's read strategies in order; `dry-run.ts` is the dry-run mode every `--dry-run` gets from one place, scoped to the intent run that asked for it through `sous.intents.running()`: indexes read upstream stay in memory, and the store (`DryRunAwareStore` in `src/part-a/store.ts`) sends downloads to a temporary directory.
- `src/part-b/published/`: the `recipes.published` service, the one implementation of what a repository publishes about each version, used by `sous repo release` and by clients reading a repository. `tree-reader.ts` reads a working tree or a commit in the git object store (a `TreeReader`, whose optional `childDirectories` lists the folders in a directory); `snapshot.ts` reads a repository from either, expanding its `recipes` through the finder; `describe.ts` and `settle.ts` work out each version's facts, `contents.ts` the items it installs (`contents`), and `copies-of.ts` what it records about its `copies` (their patterns and hash). `changes.ts` compares two versions' index entries, and `changes-service.ts` is the `recipes.changes` service every report of an update asks what it changes (ADR 0052).
- `src/part-a/copies.ts`: the `recipes.copies` service, the one owner of the files a manifest's `copies` bring in (listing, collisions, the copies hash input, which recipes own a repository path, problems as data). `manifests.ts` adds the `recipes.copies` config entries, `copy-lookup.ts` answers `compiler.file-lookup` from them, and `copy-warnings.ts` makes a build warn about collisions and about an installed recipe built without its copied files (released by an older Sous, a host that cannot download them, no index on this machine listing it while offline). `src/part-b/fetch/restore.ts` downloads a version's copied files into their `+copies` store entry.
- `src/part-b/project/`: the project's own recipes: the `recipes.finder` service (`finder.ts`: expanding recipe paths and working out namespaces, through a `TreeReader`, so a working tree and a repository at a tag read the same) and the `recipes.project` contributor (`project-contributor.ts`).
- `src/part-b/plugins/recipe-plugins.ts`: loading recipe plugins, and `mayRunCode`, which decides whether a recipe's code may run (shared with sous-plugin-handlers).
- `src/part-a/intents/`, `src/part-b/index.ts`: the commands. Each intent returns `IntentOutputs`: the work is done by a data function, and a `*-outputs.ts` file beside it (and `src/part-a/outputs.ts`, the pieces they share) builds the Command Variables, tables, lists, notes and follow-up outputs that command shows. `toPlain()` of the outputs is the declared result in `types.ts`, an object (a list is `{ subscriptions: [...] }`, `{ repos: [...] }`, and so on).
- `src/types.ts`: every service and intent.

## Testing

```bash
pnpm --filter @sous-io/sous-plugin-recipes test
```
