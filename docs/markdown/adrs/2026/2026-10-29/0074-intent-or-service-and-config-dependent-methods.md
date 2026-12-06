---
summary: A meaningful step worth hooking is an intent and the rest is a service, services are singletons, per-config or factories, and whatever about an entity or service depends on the config is a method called after the config is built.
related: ["0014"]
packages: ["sous-lib-core", "sous-plugin-api"]
---

# ADR 0074: Intent or service, and config-dependent behavior is a method

ADR 0014 names intents, services and entities as kinds of things a plugin adds. This record keeps the rule for
choosing between an intent and a service, the service lifetimes, and Luke's ruling on how the config reaches
entities and services. The types are in `packages/sous-plugin-api/src/services.ts` and
`packages/sous-plugin-api/src/entities.ts`.

## Context

Plugin authors needed to know when an operation should be an intent (events fire around it) and when a service
(a plain call). Entities and services are registered while the config is still being built, yet their behavior
often depends on the user's settings.

## Decision

1. **An intent is a meaningful step with plain-data input and output, worth letting plugins hook into. A service
   is for the rest:** its calls fire no events, so it stays fast, and its inputs and results need not be plain
   data. Finding files, for example, is a service: it is called often, and nobody needs to hook it. (Agent
   suggestion; no ruling by the user is recorded for this point.)
2. **Every service has a lifetime:** `singleton` (one per process, never looks at the config), `config` (one per
   config build) or `factory` (a new one on every get). Luke, naming the lifetimes:

   > "or, IMO, better worded, "into singletons and factories""
   >
   >   -- **Luke Chavers** in an agent session (2026-10-28), naming the lifetimes

3. **Anything about an entity or a service that depends on the config is a method, called after the config is
   built, with a `ctx` that holds the config.**

   > "we probably want to allow configuration settings to affect the entities. [...] I guess it's
   > ok, though, as long as entity and service definitions expose methods, that run later, and can
   > be injected with the config?"
   >
   >   -- **Luke Chavers** in an agent session (2026-10-29)

## Consequences

- An entity can be registered before the config exists, and still act on the user's settings (a harness's
  `launch` reads `tools.claude-code` when it runs).
- A service call costs no event dispatch, so hot paths such as file finding stay services.
