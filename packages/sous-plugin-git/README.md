# @sous-io/sous-plugin-git

Runs git for the rest of sous, so every plugin shares one way to call it.

It adds no commands.

## Using it from another plugin

```ts
import type {} from "@sous-io/sous-plugin-git/types";

const git = ctx.services.get("git.runner");
const branch = await git.currentBranch(process.cwd());

// The checkout a folder is in, and the main checkout when it is a linked worktree; no git process.
const checkout = ctx.services.get("git.checkouts").find(ctx.project.root);
```

## Where things are

- `src/runner.ts`: the runner and its helpers.
- `src/checkouts.ts`: finding a folder's checkout and its main checkout.
- `src/errors.ts`: the error a failed git call raises.
- `src/types.ts`: the service's methods.

## Testing

```bash
pnpm --filter @sous-io/sous-plugin-git test
```
