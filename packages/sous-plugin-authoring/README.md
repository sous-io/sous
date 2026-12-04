# @sous-io/sous-plugin-authoring

Lets the maintainer of a recipe repository release it, propose changes to it, contribute to someone else's, and start a new one.

It adds these commands:

| Command | Does |
| --- | --- |
| `sous repo release` | bumps the version of changed recipes, regenerates the index, commits and tags (`--check` only validates) |
| `sous repo submit` | pushes the branch and opens or updates a proposal through the repository host |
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
- Reading a repository and describing what each version publishes belong to sous-plugin-recipes (`recipes.published`); `src/shared/repository.ts` adds the checks a release makes, and `src/release/index-builder.ts` assembles the index from them.
- `src/schemas.ts`: the inputs the commands accept.

## Testing

```bash
pnpm --filter @sous-io/sous-plugin-authoring test
```
