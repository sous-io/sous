## How Sous Is Built

Sous is a small engine plus plugins. The engine (`packages/sous-lib-core`) only builds the config and runs
plugins; everything a user sees (commands, recipes, templates, compiling, updating) is a plugin that
registers config contributors, intents, services, entities and event listeners. A built-in plugin
and a plugin a user installs use the same interface.

The repository is a pnpm workspace. Every package is in `packages/`; run `ls packages` for the list.

- `packages/sous-plugin-api`: the plugin interface (`definePlugin`, the types, the error classes). The
  only package outside plugins depend on, and published on its own. Never put engine code here.
- `packages/sous-lib-core`: the engine. It knows no plugin by name.
- `packages/sous-lib-documents`: surgical JSON, JSONC and YAML editing, used by core and by plugins that edit
  config files.
- `packages/sous-plugin-cli`: the command line, generated from the intents plugins register.
  `packages/sous-plugin-mcp` does the same for an MCP server.
- `packages/sous-plugin-<name>`: one plugin per concern (recipes, compiler, build, variables, and so on).
  A plugin's `src/types.ts` is its contract: what other plugins may call. Other plugins import it
  type-only (`import type {} from "@sous-io/sous-plugin-<name>/types"`).
- `packages/sous`: the published `@sous-io/sous`. It lists the built-in plugins in
  `src/built-ins.ts`, starts the engine with them and hands the command line to the CLI. Its bundle
  (`packages/sous/dist`) is what ships.
- `packages/sous-lib-repository-hosts`: code shared by the GitHub, GitLab and local host plugins.
- `packages/sous-lib-override-flags`: the override flags (`--for-me` and the rest) and where a write for each goes,
  used by every plugin that writes config.

Rules for working here:

- The laws and goals (`docs/markdown/architecture/`) are loaded into this memory; where an ADR, an
  issue or any other document disagrees with them, they win.
- One package per concern, even a small one; a sub-concern lives in its parent's package until another
  package uses it on its own, then moves to a package both can depend on (ADR 0069).
- A plugin talks to another plugin only through that plugin's `types.ts`, never by importing its
  source. Core and sous-plugin-api never name a plugin.
- A new command is a new intent in a plugin, not code in the CLI.
- A change to a file format's schema follows the rule in the doc-blocks of `formatObject` and
  `droppableList` in `packages/sous-plugin-formats/src/formats/common.ts` (ADR 0080).
- A change to an existing test is explained in its pull request.
- A significant change updates every document that describes the behavior, in the same change:
  `docs/markdown/`, the core skills in `.sous/recipes/core/sous-skills/`, help text and examples, and the
  code's own doc-blocks. Search for them while planning the change; never leave them for later, and never
  offer the user a later change for them. The user, 2026-11-15: "when we make any significant
  change to shit like this, we will find and update the associated documentation, immediately.
  Why would fucking wait, ever?"

## Build, Run and Test

```bash
./bin/sous <command>      # runs sous from this checkout; rebuilds the bundle first when sources changed
pnpm --filter @sous-io/sous-plugin-<name> exec vitest run <file>   # one file
pnpm sous:build           # sous builds this repository's own agent files (this file included)
pnpm features:list        # prints every command, flag and config key as JSON
node scripts/init-new-worktree.mjs   # sets a checkout up by hand: copies .sous/.env.local, installs, runs `sous build --update --rebuild --yes`
node e2e/run.mjs --local    # end-to-end tests of this checkout (plain `pnpm e2e` tests the version on npm)
```

A new worktree sets itself up (the hooks in `.githooks/` run that script), and a fresh clone does on
its first `pnpm install`; neither needs a manual step.

Unit tests sit beside the code as `src/**/*.spec.ts`; tests that run several modules together are
in a package's `test/` directory. Requires Node 22 or later; TypeScript is strict ESM.

## Documentation

- `docs/markdown/`: the sous.io website pages, for users of sous. The `about-sous-documentation`
  skill says how to write them. `.sous/prompts/docs-site/CLAUDE.tpl.md` is the source of
  `docs/CLAUDE.md`.
- `docs/markdown/architecture/`: the architecture documents, for people changing sous.
- Each package has a `README.md` saying what it does, how to use it from code, where things are
  and how to test it. Keep them short and point at the code for details, so they do not go stale.
