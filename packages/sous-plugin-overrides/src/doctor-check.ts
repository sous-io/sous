/**
 * `sous doctor`'s check for entries sous wrote into `global.config.jsonc` that no longer apply to
 * any project: a project renamed or moved after `--for-me` or `--for-this-checkout` wrote an
 * override leaves its entry matching nothing. The fix removes those entries, and only those.
 */

import type { Context } from "@sous-io/sous-plugin-api";
import { DOCTOR_CHECK_ORDER, type DoctorCheckEntity, type DoctorCheckResult } from "@sous-io/sous-plugin-doctor";
import { LIST_KEYS } from "./global-file.js";
import { shownPath } from "./reserved.js";
import type { ListedOverride, OverrideTarget } from "./types.js";

/** A target in words: `the project name Sous`, `the folder ~/work/app and its worktrees`. */
function describeTarget(target: OverrideTarget): string {
    if (target.type === "name") {
        return `the project name ${target.target}`;
    }

    return target.includeWorktrees === false ? `the folder ${target.target}` : `the folder ${target.target} and its worktrees`;
}

/** One entry in words, for the check's details. */
function describeEntry(entry: ListedOverride): string {
    return `${LIST_KEYS[entry.kind]}[${entry.index}] loads ${entry.load}, for ${entry.applyTo.map(describeTarget).join(" or ")}`;
}

/** Looks for entries sous wrote that match no project sous has written overrides for. */
export function checkStaleEntries(ctx: Context, configFailed: boolean): DoctorCheckResult {
    if (configFailed) {
        return { status: "skipped", summary: "The config did not load, so the overrides could not be read." };
    }

    if (ctx.project === undefined) {
        return { status: "skipped", summary: "There is no sous project here." };
    }

    const overrides = ctx.services.get("overrides");
    const stale = overrides.staleEntries();

    if (stale.length === 0) {
        return { status: "ok" };
    }

    const file = shownPath(overrides.globalConfigPath(), ctx.env);

    return {
        status: "warning",
        summary:
            stale.length === 1
                ? `${file} lists an override entry sous wrote that matches no project sous has written overrides for.`
                : `${file} lists ${stale.length} override entries sous wrote that match no project sous has written overrides for.`,
        details: stale.map(describeEntry),
        fix: stale.length === 1 ? `Remove the entry from ${file}` : `Remove the entries from ${file}`,
        hint: `A renamed or moved project leaves its entries behind; delete them from ${file} by hand.`,
    };
}

/** The check, at its reserved place. */
export const staleEntriesCheck: DoctorCheckEntity = {
    id: "overrides",
    order: DOCTOR_CHECK_ORDER.overrides,
    description: "Every override entry sous wrote in global.config.jsonc still applies to a project",
    check: (ctx, run) => checkStaleEntries(ctx, run.configFailed),
    async fix(ctx) {
        const overrides = ctx.services.get("overrides");
        const stale = overrides.staleEntries();
        const removed = await overrides.removeEntries(stale);

        // The entries are part of the config, so it is built again before the check looks again.
        ctx.configChanged();
        await ctx.refreshConfig();

        return {
            summary: `Removed ${removed === 1 ? "one entry" : `${removed} entries`} from ${shownPath(overrides.globalConfigPath(), ctx.env)}.`,
            details: stale.map(describeEntry),
        };
    },
};
