# @sous-io/sous-plugin-harnesses

Runs coding agents for a project: builds first, then starts the agent a launch config names, or runs one with
nobody at the keyboard. It also owns which tools and plugins are on, and the commands that change that.

It adds these commands:

| Command | Does |
| --- | --- |
| `sous launch <name>` | builds the outputs, then starts what the launch config `<name>` names; `--no-build` skips the build |
| `sous tool list\|enable\|disable\|add-arg\|remove-arg\|set` | which tools are on, and how each starts (`tools.<id>`) |
| `sous plugin enable\|disable <name>` | whether a plugin loads (`plugins."<name>".enabled`) |
| `sous launch-config list\|set\|add-arg\|remove-arg\|remove` | the named launch configs (`launch.<name>`) |
| (hidden) `sous harness run-headless` | runs a harness without a person and reads its transcript |

The `tool`, `plugin` and `launch-config` commands write `.sous/conf.d/540-tools.jsonc`, every write going
through `writeToolSetting` (`src/write.ts`).

## Using it from another plugin

A plugin that knows a tool registers a `tool` entity, and adds its harness and outputs only while the tool is
on:

```ts
import { isToolOn } from "@sous-io/sous-plugin-harnesses";

sous.entities.add("tool", { id: "mytool", name: "My Tool", enabledByDefault: false });
sous.config.contribute({
    id: "mytool/targets",
    contribute(config) {
        if (!isToolOn(config, "mytool")) return;
        config.addEntity("harness", myHarness);
        config.atPath(["tools", "mytool", "command"]).set("mytool");
        config.atPath(["launch", "mytool", "tool"]).set("mytool");
    },
});

await ctx.run("launch", { tool: ["claude-code"], noBuild: true });
```

## Where things are

- `src/types.ts`: the contract, with `isToolOn`.
- `src/launch.ts` and `src/resolve.ts`: the `launch` intent and how a launch name becomes a command and
  arguments. It returns data only: the build reports while it runs and the tool owns the terminal.
- `src/commands/`: the `tool`, `plugin` and `launch-config` commands.
- `src/write.ts`: where those commands write.
- `src/migrations.ts`: `plugins.disabled` becomes `plugins."<name>".enabled: false`.
- `src/run-headless.ts`: headless runs.
- `src/settings.ts`: the `tools` and `launch` config keys.
- `src/tool.ts`: starting a tool, and the harness of a tool no plugin knows.

## Testing

```bash
pnpm --filter @sous-io/sous-plugin-harnesses test
```
