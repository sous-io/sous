---
summary: The history of the laws is kept in an ADR; laws.md describes only the current laws.
related: ["0055", "0056"]
laws: ["L8", "L9"]
---

# ADR 0054: Changes to the laws

This record holds the history of `docs/markdown/architecture/laws.md`, which describes only the laws
as they are now. Each later change to a law gets its own ADR.

## Decision

The laws were accepted on 2026-10-29. Since then they changed as follows.

- **2026-11-16: L8 added**, by Luke's ruling. Reason: a recipe manifest states what a recipe wants
  to exist in a project, yet its `contents` list was read from the manifest by a service and never
  became config values, so it had no key paths, no record of who set each value and no expression
  evaluation. Luke wants manifests, and everything like them added later, to work as the rest of
  the engine does: plugins add config, then intents act on it. Code written before this date that
  reads a declaration's source directly is brought in line when it is next refactored; the first
  such change is named "manifests as config" and moves a manifest's entries into the config.
- **2026-12-05: L9 added**, by Luke's ruling:

  > "The recipes at `.sous/recipes/core` should be updated, as appropriate, with every new release
  > of Sous. Those recipes should tell agents everything they need to know about operating Sous
  > effectively and efficiently and should describe ALL of its features (though much of the content
  > will exist via reference docs). Memory files should remain _very_ light, skills should remain
  > light as well, but we can put _any_ amount of information in skill reference docs with any
  > heirarchical depth."
  >
  >   -- **Luke Chavers** in an agent session (2026-12-05)

  Reason: projects that use sous learn how to operate it only from these recipes, so a feature they
  do not describe is a feature those projects' agents cannot use.
- **2026-12-05: L9 widened to the documentation**, by Luke's ruling:

  > "we should tweak L9 to say that the appropriate `/docs/markdown` documents have the same burden
  > of being kept up-to-date."
  >
  >   -- **Luke Chavers** in an agent session (2026-12-05)

  Reason: people learn sous from `docs/markdown/` as agents learn it from the core recipes, so the
  same gap appears in either store when a feature changes without them.
