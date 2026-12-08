# @sous-io/sous-plugin-confd

Reads a project's `conf.d` files as config layers, and lets other plugins edit the managed ones.

Each file applies after every plugin's contributor, at 90000 plus the number its name starts with (`610-mac.jsonc` applies at 90610; a name with no number at 90500; a number above 9999 counts as 9999), so later-numbered files win. It adds no commands. The managed layer names (such as `520-var-mappings.jsonc`) are listed in `src/types.ts`.

## Using it from another plugin

```ts
import type {} from "@sous-io/sous-plugin-confd/types";

const managed = ctx.services.get("confd.managed");
await managed.set("520-var-mappings.jsonc", "varMappings.MY_VAR", "workflow/x.name");

// The same edits to managed files in another folder.
await managed.in("/home/me/.sous/overrides/everywhere/conf.d").set("540-tools.jsonc", "tools.codex.enabled", true);

// Any files and folders, filtered and ordered exactly as conf.d is.
const layers = ctx.services.get("confd.files").order(["/home/me/extra.jsonc", "/home/me/more/conf.d"]);
```

## Where things are

- `src/files.ts`: finds, filters and orders layer files (`orderLayerFiles`), for `conf.d` and any other folder.
- `src/managed.ts`: edits to the files sous manages.
- `src/index.ts`: registers the layers and services.

## Testing

```bash
pnpm --filter @sous-io/sous-plugin-confd test
```
