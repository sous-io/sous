---
name: about-sous-documentation
description: >
  YOU MUST load this skill when creating or editing documentation pages for
  the sous website (docs/markdown/), deciding where a new doc page belongs,
  using the docs formatting palette (callouts, term fences, code blocks,
  logo images), answering where a doc will appear online, keeping docs
  current after a change, writing or editing an ADR, or changing the content
  of the core recipe (.sous/recipes/core/).
user-invocable: false
---

# About Sous Documentation

Sous's public documentation is plain markdown, rendered live in the browser
by a thin docsify shell. There is no build step and no generated HTML:
committing a markdown file IS publishing it (once merged to `main`, GitHub
Pages serves it).

This skill covers AUTHORING documentation pages. For the shell itself (the
docsify page, its stylesheet, the terminal-demo plugin), read `docs/CLAUDE.md`
before changing anything; it holds the site's rules and pitfalls.

@${sousDir}/prompts/memories/docs-authoring.md

## Copy rules (site-wide, no exceptions)

- **NEVER use em-dashes** in any copy; semicolons to join clauses, commas or
  parentheses for appositives.
- **NEVER write overconfident predictions about other tools or vendors**
  ("X will never..."). State intent and posture; commitments about Sous's own
  behavior are fine.
- Docs must stay useful as plain markdown files read outside the site (they
  are candidates to ship in the npm package as agent-readable reference), so
  never carry meaning only in images or embedded HTML.

## Current state

Docs are updated in the same change as the behavior they describe, never
later (law L9 in `docs/markdown/architecture/laws.md` says the same of the
core recipe). Load the reference that matches the work:

- [references/keeping-docs-current.md](references/keeping-docs-current.md):
  what `docs/markdown/` must and must not contain.
- [references/core-recipe.md](references/core-recipe.md): the rules for
  `.sous/recipes/core/sous-skills/`, the recipe shipped to every sous user.
- [references/decision-records.md](references/decision-records.md): how ADRs
  in `docs/markdown/adrs/` are written, where they live, and how to find
  the ADR that replaced another.

## Local preview

```bash
npx live-server docs --port=8321
```

Then open `http://localhost:8321/markdown/#/`. This auto-reloads on save;
plain `python3 -m http.server` also works but browsers cache its responses
aggressively, which reads as your changes not applying.
