# @sous-io/sous-plugin-init

Sets a folder up as a sous project: writes `.sous/` with a starter config, then runs the first build.

It adds these commands:

| Command | Does |
| --- | --- |
| `sous init [directory]` | creates `.sous/`; `--no-build` skips the first build, `--dry-run` writes nothing; on a project already set up, `--hooks` or `--worktree-script` writes only those files |
| `sous init hooks [directory]` | writes the worktree setup once: `scripts/init-new-worktree.mjs`, the hooks in `.githooks/`, `core.hooksPath`, the after-install package script and the Claude Code settings layer; `--overwrite` replaces existing files |

## Using it from another plugin

```ts
import type {} from "@sous-io/sous-plugin-init/types";

await ctx.run("init", { dryRun: true });
```

## Where things are

- `src/init.ts`: the `init` intent. It reports each file as it writes it, then returns the first build's outputs and a "What was set up" block.
- `src/scaffold.ts`, `src/templates.ts`: the files it writes.
- `src/package-json.ts`: the `package.json` changes.
- `src/init-hooks.ts`: the `init.hooks` intent and the worktree setup `init` shares with it.
- `src/worktree-script.ts`: the text of the generated `scripts/init-new-worktree.mjs`; `src/hooks.ts`: the hooks, the package script and the settings layer.
- `src/doctor-check.ts`: the `git-hooks` doctor check.

## Testing

```bash
pnpm --filter @sous-io/sous-plugin-init test
```

`test/worktree-script.test.ts` runs the generated script and hooks for real, in a git repository it builds in a
temporary directory (`git worktree add`, checkout, merge, clone).
