---
summary: Sous bundles its core and built-in plugins into one package, publishes only the plugin interface outside it, shares one version across everything published, and names packages @sous-io/sous-lib-*, @sous-io/sous-plugin-api and @sous-io/sous-plugin-*.
related: ["0014", "0017"]
packages: ["sous", "sous-plugin-api", "sous-lib-core", "sous-lib-documents", "sous-lib-repository-hosts"]
---

# ADR 0059: What is bundled, what is published, one version, and the package names

## Context

Sous is a small engine plus plugins, and the repository holds many packages. Users install one, `@sous-io/sous`.
Plugin authors need the plugin interface as its own package, and all plugins must share one copy of it so their
types and registrations agree. Package names also had to tell libraries from plugins now that both kinds are
named for what they are.

## Decision

1. **`sous-lib-core` and every built-in plugin are private and bundled** into `@sous-io/sous` when it is
   published. Sous publishes compiled JavaScript.
2. **`@sous-io/sous-plugin-api` stays outside the bundle** and is published on its own, because plugins must
   share sous's copy of it. esbuild bundles the published package, `tsc` writes the type files the plugin
   interface publishes, and `tsc --noEmit` checks types in CI, since esbuild strips types without checking them
   (ruled 2026-10-25).
3. **The list of bundled packages does not change within a major version.** An internal package may also be
   published on its own at any time, without a major version, for example for a new first-party app, and it
   stays in the bundle too.
4. **Every published package shares one version**, the version of `@sous-io/sous`, and is republished at that
   version even when it did not change.
5. **The library packages are `@sous-io/sous-lib-*`**: `core` became `@sous-io/sous-lib-core`, `documents`
   became `@sous-io/sous-lib-documents`, and `repository-hosts` became `@sous-io/sous-lib-repository-hosts`. All
   three stay private and bundled. `@sous-io/sous` keeps its name.

   > "we will rename `documents` to `sous-lib-documents`, `core` to `sous-lib-core`,
   > `repository-hosts` to `sous-lib-repository-hosts`."
   >
   >   -- **Luke Chavers** in an agent session (2026-11-19)

6. **The plugin interface is `@sous-io/sous-plugin-api`**, moved from `@sous-io/plugin-api`.

   > "`plugin-api` will need to be renamed, as well."
   >
   >   -- **Luke Chavers** in an agent session (2026-11-19)

7. **The built-in plugins are `@sous-io/sous-plugin-<name>`**, in folders `packages/sous-plugin-<name>`.

   > "We will rename the package syntax to `@sous-io/sous-plugin-*` and the folders to `sous-plugin-*`."
   >
   >   -- **Luke Chavers** in an agent session (2026-11-17)

8. **The old plugin-interface name is left on npm and nothing replaces it.** `@sous-io/plugin-api` stays at
   1.0.19 and earlier and is not published again; nothing is published as a compatibility package. A plugin
   resolves the interface from its own `node_modules`, so a plugin written against the old name keeps working
   with the copy it installed, with the old types; moving to the new name is how it gets new types.
9. **The old built-in plugin names are still read.** A project's config names built-in plugins, so core reads an
   old name as the new one in `plugins.options` (the new name wins when both are written), `plugins.disabled`,
   `services.replace` and `intents.replace`. (How old names keep working was the agent's choice; the user has
   not ruled on it.)

## Consequences

- The new interface name needed npm's trusted publishing set up for `publish.yml` before the first release that
  published it.
- A plugin author who wants new interface types must change the dependency name.
