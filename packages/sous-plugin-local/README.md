# @sous-io/sous-plugin-local

Lets sous read a recipe repository that is a folder on this machine, with no network.

It adds no commands.

## Using it from another plugin

```ts
import type {} from "@sous-io/sous-plugin-local/types";

const local = ctx.entities.get("repository-host", "local");
```

## Where things are

- `src/host.ts`: the repository host. It fetches a recipe version's folder and the files the version copies from elsewhere in its repository (`fetchCopiedFiles`) by cloning the folder at the tag, or, with no such tag, from its working tree (only the files git tracks, in a git checkout).
- `src/paths.ts`: reading a folder path as a location.
- `src/repo-directory.ts`: checking a folder is a recipe repository.

## Testing

```bash
pnpm --filter @sous-io/sous-plugin-local test
```
