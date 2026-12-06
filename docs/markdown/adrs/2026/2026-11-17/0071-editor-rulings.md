---
summary: The rulings behind the editor's decisions; direct users undo their own work, a removed declarer's edits are undone, one entry form, no id, rollback to the stored value, folders sous did not create stay, rollback protection, edits never fail, and automatic warn assertions find conflicts.
extends: ["0026", "0027"]
packages: ["sous-plugin-editor"]
---

# ADR 0071: The editor's rulings

ADRs 0026 and 0027 decide how sous edits files it does not own and how assertions check them. This record keeps
Luke's rulings of 2026-11-17 behind those decisions, each under the decision it supports. The user page is
[Editing files Sous does not own](../../../editing-files.md).

## Context

ADRs 0026 and 0027 state the decisions; the reasons were held only in the editor's design notes, which are
removed.

## Decision

1. **A plugin that edits through the `editor` service directly undoes its own work.**

   > "for direct usages, the implementers are responsible for undoing anything they've done, using
   > the 'bad-ass' service we provide"
   >
   >   -- **Luke Chavers** in an agent session (2026-11-17)

2. **Every declared edit is an entry in `editor.edits`, and one that is no longer declared is undone,** so one
   undo covers a removed plugin, an unsubscribed recipe, a changed setting, a removed harness and a flipped
   condition.

   > "Given that our separate plugin is declarative and has a state, then a plugin can just write to
   > its declarative config. If the plugin is removed, then it would no longer write to the config,
   > and the declarative processor would know to undo the operations that no longer exist in the
   > stack."
   >
   >   -- **Luke Chavers** in an agent session (2026-11-17)

3. **One entry shape, no short form.**

   > "It's just getting confusing. I'm all for versatility, but having too many forms will confuse
   > people, especially when some forms only work for certain cases. I'm now leaning toward banning the
   > short form, entirely."
   >
   >   -- **Luke Chavers** in an agent session (2026-11-17)

4. **No `id`;** an entry's identity is who declared it plus what it says.

   > "The only thing I don't like is that `id`. Its utility value is obvious, but we should try to find
   > a way to generate them automatically."
   >
   >   -- **Luke Chavers** in an agent session (2026-11-17)

5. **A rollback restores the stored previous value.**

   > "when the editor 'rolls back' (for whatever reason), it will roll back to what it stored as the
   > previous value. Again, we're not going to over-complicate this."
   >
   >   -- **Luke Chavers** in an agent session (2026-11-17)

6. **A rollback removes only a folder sous created, and only when it is empty.**

   > "if the directory was already there, the rollback should not delete it (this aligns with other
   > things we've already discussed). If the directory is not-empty, then it should not be deleted."
   >
   >   -- **Luke Chavers** in an agent session (2026-11-17)

7. **Every entry carries rollback protection** (`once`, `rollback`, `backupBeforeChange`, `backupOnRemoval`).

   > "The main thing we should worry about is Sous screwing up and a 'rollback' occuring
   > unintentionally. Our main goal should be preventing this, but we should assume that it will
   > happen, given how complex everything is."
   >
   >   -- **Luke Chavers** in an agent session (2026-11-17)

8. **Edits do not fail; assertions fail.** A missing file is created, and an unparseable one is skipped with a
   warning.

   > "edits dont fail, assertions fail"
   >
   >   -- **Luke Chavers** in an agent session (2026-11-17)

9. **The conflict detector is automatic `warn` assertions,** with no duplicate of an assertion the author wrote.

   > "Given a+b, perhaps our conflict detector should just auto-create `warn` assertions. The hard part
   > is ensuring it doesnt create assertions that the author has also created."
   >
   >   -- **Luke Chavers** in an agent session (2026-11-17)

## Consequences

- A later change to any of these decisions is weighed against the ruling quoted under it.
