# @sous-io/sous-plugin-claude-code

Teaches sous about Claude Code: where its skills and memory files go, and how to run it.

It is on by default; `sous tool disable claude-code` (`tools.claude-code.enabled: false`) turns it off, and then
it adds nothing. It adds no commands. `sous launch claude-code` works because of it.

## Using it from another plugin

```ts
import type {} from "@sous-io/sous-plugin-claude-code/types";

const harness = ctx.entities.get("harness", "claude-code");
```

## Where things are

- `src/harness.ts`: the Claude Code harness.
- `src/targets.ts`: the contributor that adds, while Claude Code is on, the harness, its launch defaults, and
  the skill and memory targets.
- `src/transcript.ts`: reading a headless run's output.

## Testing

```bash
pnpm --filter @sous-io/sous-plugin-claude-code test
```
