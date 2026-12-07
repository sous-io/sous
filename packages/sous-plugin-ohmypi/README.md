# @sous-io/sous-plugin-ohmypi

Teaches sous about Oh My Pi: how to start it (`omp`), where its memories file goes
(`.agents/rules/SOUS-MEMORIES.md`, with `alwaysApply: true` frontmatter), and where its skills go
(`.agents/skills`, only when no other tool writes skills to a folder Oh My Pi reads).

It is built in but does nothing until a project turns it on with `sous tool enable ohmypi`
(`tools.ohmypi.enabled: true`). It adds no commands. `sous launch ohmypi` works because of it.

Nothing here has been run against Oh My Pi itself; see `docs/markdown/ohmypi.md`.

## Using it from another plugin

```ts
import type {} from "@sous-io/sous-plugin-ohmypi/types";

const harness = ctx.entities.get("harness", "ohmypi");
```

## Where things are

- `src/harness.ts`: the Oh My Pi harness (`launch` only).
- `src/targets.ts`: the contributor that adds the harness, its launch defaults, the memory target, the
  `.gitignore` line and, when needed, the skill target, while Oh My Pi is on.

## Testing

```bash
pnpm --filter @sous-io/sous-plugin-ohmypi test
```
