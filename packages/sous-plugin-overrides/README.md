# @sous-io/sous-plugin-overrides

Applies overrides: config and env files outside a project, listed in the machine-wide file
`$SOUS_HOME/global.config.jsonc`, on top of the project's committed config, without changing
anything committed. An entry applies to a project by its folder (`type: "path"`, worktrees matched
through their main checkout) or its `name` (`type: "name"`). It adds `sous override list`.

- Config override files apply after every project layer, one contributor per file
  (`overrides/<absolute path>`), so `sous config get --layers` names the file.
- Env override files load between `.sous/.env.local` and `.sous/.env`. They are read by the bin
  before any plugin loads (`readEnvOverrides`), because the engine's environment is fixed when it
  starts.
- A key an override file must not set is an `override-reserved-key` entity, added by the plugin
  that owns it; sous ignores the value and warns.

## Using it from another plugin

```ts
import { isOverrideContributor } from "@sous-io/sous-plugin-overrides/types";

const overrides = ctx.services.get("overrides");
const root = overrides.root();                         // $SOUS_HOME/overrides
const applying = overrides.matchingEntries("config");  // the entries that apply here
```

## Where things are

- `src/types.ts`: the contract (the service, the entries, the reserved-key entity, the id helpers).
- `src/global-file.ts`: where `global.config.jsonc` is, and reading and checking its entries.
- `src/match.ts`: matching an entry against a project, and listing the files it loads.
- `src/env.ts`, `src/project-name.ts`: the env overrides, read before the config exists.
- `src/index.ts`: the contributors that add the entries to the config and apply the files.
- `src/service.ts`, `src/list.ts`: the `overrides` service and `sous override list`.

## Testing

```bash
pnpm --filter @sous-io/sous-plugin-overrides test
```
