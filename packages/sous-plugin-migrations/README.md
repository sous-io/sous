# @sous-io/sous-plugin-migrations

Sous's own migrations: the steps that bring a project's files in line with a newer version of sous.

- A plugin adds one with `sous.migrations.add({ version, order, up })`.
- The project's lockfile records the version of sous whose migrations it last ran (`migratedVersion`); every
  migration of a later version is pending. A new project's first lockfile records the version that created it.
- `sous migrate` runs the pending ones (its earlier name, `sous migrations run`, still works); `sous doctor` and
  `sous upgrade` run them too.
- Every other command runs them first (`src/migrate-first.ts`): with a terminal it asks before; without one it
  fails when a question is left. `--yes` and `--skip-failed-migrations`, which this plugin adds to every command
  as global arguments, take the defaults, and skip a migration that fails for that command only (it stays pending).

## Adding a migration

```ts
sous.migrations.add({
    version: "1.1.0",
    order: 500,
    description: "Move the memories file out of the project's CLAUDE.md",
    questions: [
        {
            id: "memories.location",
            message: "Where should the memories file be written?",
            choices: [
                { value: "move", label: "To .claude/rules/SOUS-MEMORIES.md" },
                { value: "keep", label: "To CLAUDE.md, as before" },
            ],
            default: "move",
            answered: (ctx) => (ctx.config.get("some.setting") === undefined ? undefined : "keep"),
        },
    ],
    async up(ctx, { answers }) {
        return { summary: `Chose ${answers["memories.location"]}.` };
    },
});
```

The plugin registers after this one (it is a built-in, loaded early). Migrations run lowest version first, then by
`order` (default 500, higher later), then in the order they were added. There is no `down`.

Every question is asked before anything runs. Without a terminal, `--yes` takes each default and
`--answer <id>=<value>` answers one; with neither, nothing runs and `sous migrate` lists each question and the
`--answer` for it. A question whose `answered` returns a value is not asked. A question may leave out `default`;
`--yes` then cannot answer it.

## Tests

```bash
corepack pnpm vitest run packages/sous-plugin-migrations
```
