# S3: Packaging and Releases

**Status:** Accepted on 2026-10-29. From now on, a
change to this specification is recorded under "Changes".

**Serves:** G5 (boundaries obvious and enforceable), G7 (our tools use any combination of parts; the
plugin interface is the only outside promise), G8 (features for one agent tool are additions), G9
(very fast).

## What This Specifies

How the code is split into packages, what is published to npm, how versions work, and how breaking
changes are handled.

## The Refactor Happens in One Sweep

The refactor is done in one sweep, not one concern at a time. It ships as sous 1.0.0.

## A pnpm Monorepo

Sous becomes a pnpm workspace. Each concern gets its own package, created as part of moving that
concern into its owner. Four packages are not plugins; every other package is a built-in plugin
(see S6, concerns and owners):

```text
packages/
    sous-lib-core/                the engine
    sous-lib-documents/           surgical JSON, JSONC and YAML editing; the config builder is built on it
    sous-lib-repository-hosts/    code the repository-host plugins share
    sous-plugin-api/              the plugin interface (see "The Plugin Interface")
    sous/                         the published package: the bin, the built-in plugin list, the bundle
    sous-plugin-<concern>/        one package per built-in plugin
```

S6 (concerns and owners), section "Packages", lists every package and what it holds.

A built-in plugin reaches another only through the engine: services, intents, events and entities,
looked up by name. At compile time it may import another plugin's types, and nothing else:

```ts
// Allowed: a type-only import of another plugin's published types.
import type {} from "@sous-io/sous-plugin-compiler/types";

// Rejected: another package's code. The package's "exports" map lists only "." and "./types",
// so this fails to resolve.
import { StateFile } from "@sous-io/sous-plugin-compiler/src/state-file.js";
```

Every package is kept, one per concern, even when it is small (ruled 2026-10-25).

## What Users Install

Users install one package, `@sous-io/sous`, which provides the `sous` command, as before the
refactor. The project-install hand-off keeps looking for `@sous-io/sous`.

## The MCP Server and the Claude Code Plugin

- The MCP server is part of the CLI: a `sous mcp` command in `@sous-io/sous`. It works for every agent
  tool that speaks MCP.
- The Sous-provided Claude Code plugin is its own thing. It stays thin and defers to the installed
  `sous`, with a project-level install taking precedence over a global one.

Decided for the plugin:

1. The plugin starts the server with `npx sous mcp`. When sous is installed in the project or
   globally, `npx` finds it and starts it quickly. When it is not, `npx` downloads sous, a one-time
   delay that is acceptable; with nothing installed there is no pinned version to conflict with. The
   docs recommend installing sous, and mention `--no` for users who want `npx` never to download.

    ```json
    {
        "mcpServers": {
            "sous": {
                "command": "npx",
                "args": ["sous", "mcp"]
            }
        }
    }
    ```

2. The plugin's hooks call tools on the running MCP server (`"type": "mcp_tool"`) instead of
   starting the CLI on every event, so they never pay the CLI's start-up time (G9, very fast), and
   each hook is one call into sous. Every hook's behavior exists as an MCP tool, built on the same services the
   CLI uses (L3, services never print, prompt or exit).

    ```json
    {
        "hooks": {
            "PostToolUse": [
                {
                    "type": "mcp_tool",
                    "server": "plugin:sous:sous",
                    "tool": "sous_build"
                }
            ]
        }
    }
    ```

3. The plugin declares the oldest sous it supports. `sous mcp` reports its version when the plugin
   connects, and the plugin shows a plain message when the project's sous is older:

    ```text
    Sous plugin: this project's sous is 1.1.0; the plugin needs 1.3.0 or newer.
    Update it with:  npm install -D @sous-io/sous@^1.3.0
    ```

## Bundling

- `sous-lib-core` and every built-in plugin are private and bundled into `@sous-io/sous` when it is
  published. `@sous-io/sous-plugin-api` stays outside the bundle (see "The bundler"). Sous publishes
  compiled JavaScript, whatever language its source is written in.
- The list of bundled packages does not change within a major version.
- An internal package may also be published on its own at any time, without a major version, for
  example for a new first-party app. It stays in the bundle too.

```text
@sous-io/sous 2.4.0              bundles @sous-io/sous-plugin-compiler     (always, through 2.x)
@sous-io/sous-plugin-compiler 2.4.0   also on npm, for a first-party app   (added in 2.4)
```

### The bundler

Ruled 2026-10-25: esbuild bundles the published package, and `tsc` writes the `.d.ts` type files
`@sous-io/sous-plugin-api` publishes. Plugins must share sous's copy of `@sous-io/sous-plugin-api`, so it stays
outside the bundle. `tsc --noEmit` checks types in CI, since esbuild strips types without checking
them.

```js
// scripts/bundle.mjs
await esbuild.build({
    entryPoints: ["packages/sous/src/bin.ts"],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile: "packages/sous/dist/bin.js",
    external: ["@sous-io/sous-plugin-api"],
    splitting: false,
});
```

## Versions

Every published package shares one version, the version of `@sous-io/sous`. A package is republished
at that version even when it did not change.

## The Core Recipe

The core recipe (`core/sous-skills`) teaches an agent what sous is, and every project subscribes to it at
exactly the running sous version (S2, "The built-in entries").

- Its source is in this repository, at `.sous/recipes/core/sous-skills/`, and its version is always the
  version of `@sous-io/sous`. `pnpm version:sync`, which the release runs, writes the version there too.
- This repository is a recipe repository, the built-in repository `sous`: `.sous/sous.repo.yaml` lists only
  that recipe and sets `index: tags` (S17). Its own build uses the recipe live, as one of the project's
  own recipes, and its config switches the `core` subscription off.
- `@sous-io/sous` carries a copy at `recipes/core/sous-skills/`, copied in when the package is packed. It
  seeds the machine-wide store, so a fresh install builds with no network.
- Every release publishes the recipe after `@sous-io/sous` reaches npm: the release workflow's last job
  checks out the release tag and runs `sous repo release --ci --push`, which pushes one annotated tag,
  `core/sous-skills@<version>`, with the workflow's own token. No other repository and no deploy key is
  involved. A version on npm whose tag is missing still resolves: the packaged copy is added to what the
  `sous` repository publishes, marked as seeded.

## The Plugin Interface

The plugin interface is its own published package, `@sous-io/sous-plugin-api`. It holds `definePlugin`,
the empty interfaces every plugin adds its own types to (`SousServices`, `SousIntents`,
`SousEvents`, `SousEntities`), the `Reporter` and `Prompter` interfaces, and the error classes. Each
plugin declares the types of its own services, intents, events and entities in its own package
(see S6, concerns and owners). A plugin depends on it, and declares `@sous-io/sous` as a peer
dependency, so the package manager warns when the project's sous is older than the plugin expects:

```jsonc
{
    "name": "sous-plugin-diagrams",
    "dependencies": {
        "@sous-io/sous-plugin-api": "^2.3.0"
    },
    "peerDependencies": {
        "@sous-io/sous": "^2.3.0"
    }
}
```

Sous passes everything a plugin uses into `register(sous)` and each `ctx`, so a plugin imports only
types and `definePlugin` from `@sous-io/sous-plugin-api`. A second copy of that package in a project then
does no harm (suggested by an agent).

## Breaking Changes

- Before 1.0.0, breaking changes are allowed freely, with no migration guide.
- From 1.0.0, a breaking change to `@sous-io/sous-plugin-api` requires a major version of sous.

## The Source Is TypeScript

Ruled 2026-10-29: sous's source stays TypeScript. Plugins see each other's services, intents, events
and entities with full types through TypeScript declaration merging (see S1, the engine), which
would otherwise mean writing `.d.ts` files by hand. The bundler compiles it ahead of time, so users run plain JavaScript,
and plugin authors may write their plugins in either language.

## Open Questions

1. How the published package exposes its entry points.

## Changes

### 2026-12-03: The core recipe is published from this repository

"The core recipe" is new. Before, the release pushed the core recipe into another repository, `sous-recipes`,
with a deploy key. Now this repository publishes it itself, tags only, and the recipe moved from `recipes/` to
`.sous/recipes/`. Decided by Luke: the sous repository serves `core`, with both built-in repositories trusted
and only `core` subscribed (2026-11-20); this repository publishes it tags only, from the release workflow
(2026-12-01, his reply "1").

### 2026-11-19: The library packages are `@sous-io/sous-lib-*`

> "we will rename `documents` to `sous-lib-documents`, `core` to `sous-lib-core`,
> `repository-hosts` to `sous-lib-repository-hosts`."
>
>   -- **Luke Chavers** in an agent session (2026-11-19)

`packages/core` (`@sous-io/core`), `packages/documents` (`@sous-io/documents`) and
`packages/repository-hosts` (`@sous-io/repository-hosts`) became `packages/sous-lib-core`
(`@sous-io/sous-lib-core`), `packages/sous-lib-documents` (`@sous-io/sous-lib-documents`) and
`packages/sous-lib-repository-hosts` (`@sous-io/sous-lib-repository-hosts`). All three stay
private and bundled. `packages/sous` (`@sous-io/sous`) keeps its name. The name core registers its
own entries under follows the package: `@sous-io/sous-lib-core`.

### 2026-11-19: The plugin interface is `@sous-io/sous-plugin-api`

> "`plugin-api` will need to be renamed, as well."
>
>   -- **Luke Chavers** in an agent session (2026-11-19)

The plugin interface moved from `@sous-io/plugin-api` in `packages/plugin-api` to
`@sous-io/sous-plugin-api` in `packages/sous-plugin-api`, alongside the built-in plugins, which
became `@sous-io/sous-plugin-*`. It is still published, still kept outside the bundle, and still
shares the one version. A plugin resolves the package from its own `node_modules`, as it always did
(sous loads a plugin's file by its path, with no loader hook), so a plugin written against
`@sous-io/plugin-api` keeps working with the copy it installed: the old name stays on npm at 1.0.19
and earlier, and is not published again. Its types are the old ones; moving to the new name is how
it gets new types. Nothing is published as a compatibility package. The new name needs npm's trusted
publishing set up for `publish.yml` before the first release that publishes it.
