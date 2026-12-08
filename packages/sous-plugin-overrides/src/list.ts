/** `sous override list`: the overrides that apply to this project, and why each matched. */

import { IntentOutput, IntentOutputs, Table, type Context, type TableColumn } from "@sous-io/sous-plugin-api";
import { shownPath } from "./reserved.js";
import type { OverrideListEntry, OverrideListInput, OverrideListResult, OverrideMatch } from "./types.js";

const COLUMNS: TableColumn[] = [
    { key: "kind", header: "Kind" },
    { key: "load", header: "Loads", overflow: "truncate", truncate: "middle", minWidth: 12 },
    { key: "applies", header: "Applies" },
    { key: "why", header: "Why", flex: 1, priority: "low" },
];

/** `override.list`: the entries that apply here (every entry with `all`), and why each matched or not. */
export async function overrideList(input: OverrideListInput, ctx: Context): Promise<IntentOutputs<OverrideListResult>> {
    const overrides = ctx.services.get("overrides");
    const source = overrides.globalConfigPath();
    const matches = (["config", "env"] as const).flatMap((kind) => overrides.describe(kind));
    const shown = input.all === true ? matches : matches.filter((match) => match.applies);
    const entries = shown.map(toEntry);
    const rows = shown.map((match) => ({
        kind: match.entry.kind,
        load: match.entry.load,
        applies: match.applies ? "yes" : "no",
        why: reasonsOf(match).join(" "),
    }));
    const empty =
        input.all === true
            ? `${shownPath(source, ctx.env)} lists no overrides.`
            : `No override applies to this project. ${shownPath(source, ctx.env)} lists ${matches.length === 1 ? "1 override" : `${matches.length} overrides`}.`;

    return new IntentOutputs<OverrideListResult>(
        new IntentOutput<OverrideListResult>({
            data: { source, overrides: entries },
            result: new Table(COLUMNS, rows, { empty, rowNotes: shown.map((match) => filesNote(match, ctx)) }),
        }),
    );
}

/** The targets that matched, or, for an entry that does not apply, why each did not. */
function reasonsOf(match: OverrideMatch): string[] {
    const matched = match.targets.filter((target) => target.matched);

    return (matched.length > 0 ? matched : match.targets).map((target) => target.reason);
}

function toEntry(match: OverrideMatch): OverrideListEntry {
    return {
        kind: match.entry.kind,
        index: match.entry.index,
        load: match.entry.load,
        applies: match.applies,
        reasons: reasonsOf(match),
        files: match.files.map((file) => file.path),
        ...(match.entry.managedBy === undefined ? {} : { managedBy: match.entry.managedBy }),
    };
}

/** The files an applying entry loads, under its row. */
function filesNote(match: OverrideMatch, ctx: Context): string | undefined {
    if (!match.applies) {
        return undefined;
    }

    return match.files.length === 0 ? "It loads no files: nothing matches its load pattern." : `Files: ${match.files.map((file) => shownPath(file.path, ctx.env)).join(", ")}`;
}
