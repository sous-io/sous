# @sous-io/sous-plugin-editor

Edits files Sous does not own (Claude Code's `.claude/settings.json`, `.mcp.json`, `.gitignore`, an agent file's frontmatter, a file in the home directory) surgically: it changes only the values it was told to change, leaves every other byte, records what it did, and undoes it when the edit is no longer declared. It also checks assertions on those files.

The compiler writes the files Sous owns; the editor runs after it within a build, because a recipe may edit a file the compiler writes.

It adds no commands. `build` runs its internal `editor.apply` intent, and `sous doctor` checks its assertions.

## Using it from another plugin

Most plugins declare their edits, and Sous records and undoes them. The chain records entries in `editor.edits`; nothing is read or written until the build applies the list:

```ts
import { editor, expect } from "@sous-io/sous-plugin-editor";

contribute(config) {
    const settings = editor(config).file("${projectRoot}/.claude/settings.json");

    settings.at("permissions.allow").appendIfMissing("Bash(acme-commit.sh:*)");
    expect( settings.at("permissions.allow") ).to.include("Bash(acme-commit.sh:*)");
}
```

A plugin that must edit right away uses the `editor` service. It keeps no record, so the plugin undoes its own changes:

```ts
import type {} from "@sous-io/sous-plugin-editor/types";

const file = ctx.services.get("editor").open("${projectRoot}/.claude/settings.json");

file.apply("ensureIncludes", { path: "permissions.allow", items: ["Bash(acme-commit.sh:*)"] });
file.write();
```

## Where things are

- `src/types.ts`: the contract other plugins code against.
- `src/schema.ts`: the `editor` config key (`editor.edits`, the history file).
- `src/entries.ts`: checking an entry, turning it into steps, and who declared it.
- `src/operations.ts`, `src/operations-comments.ts`, `src/operations-relocate.ts`: every operation, with its `up` and `down`.
- `src/checks.ts`: the checks assertions are made of.
- `src/chain.ts`: the chain style and `expect`.
- `src/apply.ts` and `src/intent.ts`: applying the list, undoing what is no longer declared, running the assertions.
- `src/history.ts`: the record of what was applied (`.sous/sous.edits.json`), used for undoing.
- `src/service.ts` and `src/session.ts`: the `editor` service.
- `src/documents-adapter.ts`: the layer over `@sous-io/sous-lib-documents`, which does the editing.
- `src/doctor-check.ts`: `sous doctor`'s check of the assertions.

## Testing

```bash
pnpm --filter @sous-io/sous-plugin-editor test
```
