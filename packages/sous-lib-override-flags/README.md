# @sous-io/sous-lib-override-flags

The override flags, which every command that writes config or env values takes, and where a write
for each one goes:

- `--for-everyone`: the project's committed config;
- `--for-me`: an override on this machine for this project, in every checkout and worktree;
- `--for-me-everywhere`: an override on this machine for every project;
- `--for-this-checkout`: an override on this machine for this checkout only.

Every plugin that writes config uses them, sous-plugin-config-files and sous-plugin-overrides
included, so they live in a package below both. The overrides themselves (the folders under
`$SOUS_HOME/overrides` and the entries in `global.config.jsonc`) belong to
`@sous-io/sous-plugin-overrides`, which `writeTargetFor` reaches through its `overrides` service.

## Using it from a plugin

```ts
import { chosenOverrideScope, overrideScopeFlags, writeTargetFor } from "@sous-io/sous-lib-override-flags";

// input: inputSchema({ ...myFlags, ...overrideScopeFlags("everyone") })
const { managed, target } = writeTargetFor(ctx, chosenOverrideScope(input, "everyone", "my.intent"));
await managed.set("540-tools.jsonc", "tools.codex.enabled", true);   // the project's file, or the override's
await target?.ensureEntry("env");                                     // before writing target.envFile
```

## Where things are

- `src/index.ts`: the flags, reading them, and `writeTargetFor`.

## Testing

```bash
pnpm --filter @sous-io/sous-lib-override-flags test
```
