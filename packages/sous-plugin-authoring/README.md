# @sous-io/sous-plugin-authoring

Lets the maintainer of a recipe repository release it, propose changes to it, contribute to someone else's, and start a new one.

It adds these commands:

| Command | Does |
| --- | --- |
| `sous repo release` | bumps the version of changed recipes, writes the published data where `sous.repo.yaml` keeps it (embedded, an index file, or nowhere for `index: tags`), commits and tags (`--check` only validates); writes what a first release needs (`sous.repo.yaml` with `--create-manifest`, a first version, a `sous.namespace.yaml`, private dependencies with `--publish-dependencies`) |
| `sous repo submit` | pushes the branch and opens or updates a proposal through the repository host, refusing a change to the published data |
| `sous repo contribute` | starts a contribution on a fresh branch; `--finish` submits it and goes back to pinned versions |
| `sous repo init` | creates a new recipe repository in a directory, never replacing a file without `--overwrite`; `--for-project` writes only a project's `sous.repo.yaml` |

## Using it from another plugin

```ts
import type {} from "@sous-io/sous-plugin-authoring/types";

await ctx.run("repo.release", { check: true });
```

## Where things are

- `src/index.ts`: registers the four intents; each handler loads only when it runs.
- `src/release/`, `src/submit/`, `src/contribute/`, `src/scaffold/`: one folder per intent.
- Reading a repository and describing what each version publishes belong to sous-plugin-recipes (`recipes.published`); `src/shared/repository.ts` adds the checks a release makes, `src/release/index-builder.ts` assembles the published data from them, and `src/release/published-store.ts` reads and writes it in the form the manifest chose.
- A recipe's `copies` (files from elsewhere in its repository) count as part of it for a release, a check and a submission; listing them and saying which recipe owns a path belong to `recipes.copies`, which `src/shared/copies.ts` and `src/release/copies-report.ts` (what `--check` lists) ask.
- `src/schemas.ts`: the inputs the commands accept.

## Testing

```bash
pnpm --filter @sous-io/sous-plugin-authoring test
```
