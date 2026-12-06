---
summary: Sous's source stays TypeScript, so plugins see each other's services, intents, events and entities with full types through declaration merging; plugin authors may use either language.
related: ["0014", "0016"]
packages: ["sous-plugin-api"]
---

# ADR 0060: Sous's source stays TypeScript

## Context

Plugins register services, intents, events and entities, and other plugins call them. For those calls to be typed,
each plugin must be able to add its names to a shared registry. The choice of source language decides how that
is done, and whether plugin authors have to write type declarations by hand.

## Decision

Sous's source stays TypeScript. Plugins see each other's services, intents, events and entities with full types
through TypeScript declaration merging, which would otherwise mean writing `.d.ts` files by hand. The bundler
compiles the source ahead of time, so users run plain JavaScript, and plugin authors may write their plugins in
either language.

Ruled 2026-10-29, when the specifications were accepted.

## Consequences

- A plugin written in plain JavaScript works the same at run time; only the typing at build time is lost.
- Built code ships as JavaScript whatever the source language (ADR 0059).
