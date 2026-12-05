# @sous-io/sous-plugin-settings

Lets a user change and see the settings plugins offer, with one command for every setting.

It adds these commands, and the `setting` entity kind they read:

| Command | Does |
| --- | --- |
| `sous set <setting> <ref...> <value>` | changes a setting on the refs named (`--all` for every target); `default`, `inherit`, `null` and `unset` clear it |
| `sous unset <setting> <ref...>` | clears a setting, so the next less specific one applies |
| `sous get <setting> [ref...]`, `sous get <ref>` | shows a setting in effect, and where its value comes from |

The commands know no setting by name. `sous-plugin-recipes` registers `always-pull`, `range`, `prerelease`
and `enabled`.

## Using it from another plugin

```ts
import type {} from "@sous-io/sous-plugin-settings/types";

sous.entities.add("setting", {
    id: "colour",
    description: "The colour of the output.",
    accepts: "red or blue",
    parse: (written) => readColour(written), // throws a SousError naming what it accepts
    change: async (request, ctx) => changeColour(request, ctx), // returns IntentOutputs
    show: async (request, ctx) => showColour(request, ctx), // SettingShown[]: value and where it comes from
});
```

A setting's methods must not use `this`; the engine stores a copy of each entity.

## Where things are

- `src/types.ts`: the `setting` entity and the intents' inputs and results.
- `src/settings.ts`: finding the setting a word names, reading refs and values, and the outputs of `get`.
- `src/index.ts`: the entity kind and the intents.

## Testing

```bash
pnpm --filter @sous-io/sous-plugin-settings test
```
