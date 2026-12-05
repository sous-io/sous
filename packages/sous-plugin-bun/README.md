# @sous-io/sous-plugin-bun

Lets sous detect Bun and install plugins with it.

It adds no commands.

## Using it from another plugin

```ts
import type {} from "@sous-io/sous-plugin-bun/types";

const bun = ctx.entities.get("package-manager", "bun");
```

## Where things are

- `src/manager.ts`: the package manager.
- `src/node-modules.ts`: finding installed packages.

## Testing

```bash
pnpm --filter @sous-io/sous-plugin-bun test
```
