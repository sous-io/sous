/**
 * What `sous set`, `sous unset` and `sous get` do with the settings plugins register: find the
 * setting a word names, read the refs and the value from the words that follow it, and hand the
 * change or the question to the setting. Nothing here knows any setting by name.
 */

import { IntentOutput, IntentOutputs, SousError, Table, VariableSet, type Context, type EntityReader, type TableColumn } from "@sous-io/sous-plugin-api";
import { chosenOverrideScope, type OverrideScope } from "@sous-io/sous-plugin-overrides/types";
import type { GetInput, GetResult, SetInput, SettingChange, SettingEntity, SettingShown, UnsetInput } from "./types.js";

/** The words that clear a setting, whatever its type. */
export const CLEARING_WORDS: readonly string[] = ["default", "inherit", "null", "unset"];

/** Whether a value typed on the command line clears the setting. */
export function isClearingWord(written: string): boolean {
    return CLEARING_WORDS.includes(written.trim().toLowerCase());
}

/** Every setting registered, by name. */
export function settingsOf(entities: Pick<EntityReader, "list">): SettingEntity[] {
    return entities.list("setting") as SettingEntity[];
}

/** The setting a word names, by its id or an alias, ignoring case; `undefined` when none does. */
export function findSetting(settings: readonly SettingEntity[], word: string): SettingEntity | undefined {
    const wanted = word.trim().toLowerCase();

    return settings.find((setting) => setting.id.toLowerCase() === wanted || (setting.aliases ?? []).some((alias) => alias.toLowerCase() === wanted));
}

/** The setting a word names, or an error listing every setting there is. */
export function requireSetting(settings: readonly SettingEntity[], word: string): SettingEntity {
    const found = findSetting(settings, word);

    if (found !== undefined) {
        return found;
    }

    throw new SousError(`There is no setting called '${word}'.`, {
        details: settings.length === 0 ? ["No plugin registers any setting."] : ["The settings are:", ...settings.map((setting) => `  ${describeName(setting)}: ${setting.description}`)],
    });
}

/** A setting's name with its aliases: `range (also max-version, version)`. */
function describeName(setting: SettingEntity): string {
    return setting.aliases === undefined || setting.aliases.length === 0 ? setting.id : `${setting.id} (also ${setting.aliases.join(", ")})`;
}

/** A typed value as the setting reads it, or `undefined` for a clearing word. */
export function readValue(setting: SettingEntity, written: string): unknown {
    return isClearingWord(written) ? undefined : setting.parse(written);
}

/**
 * The changes `sous set` asks for: the refs, then one value for all of them; or words that each
 * hold a ref and its value (`workflow/task-files@^1.2`), for a setting that reads them.
 *
 * ```ts
 * changesFromWords(alwaysPull, ["workflow", "lint/rules", "on"]);
 * // -> [{ ref: "workflow", value: true }, { ref: "lint/rules", value: true }]
 * changesFromWords(range, ["workflow/task-files@^1.2"]);
 * // -> [{ ref: "workflow/task-files", value: "^1.2" }]
 * ```
 */
export function changesFromWords(setting: SettingEntity, words: readonly string[]): SettingChange[] {
    const split = setting.splitRef === undefined ? [] : words.map((word) => setting.splitRef!(word));

    if (words.length > 0 && split.length === words.length && split.every((entry) => entry !== undefined)) {
        return split.map((entry) => ({ ref: entry!.ref, value: readValue(setting, entry!.value) }));
    }

    if (words.length < 2) {
        throw new SousError(`'sous set ${setting.id}' needs at least one ref and a value${setting.splitRef === undefined ? "" : ", or a ref and a value written together as <ref>@<value>"}.`, {
            details: [`It accepts ${setting.accepts}; the words ${CLEARING_WORDS.join(", ")} clear it.`],
        });
    }

    const value = readValue(setting, words[words.length - 1]!);

    return words.slice(0, -1).map((ref) => ({ ref, value }));
}

/** `set`: changes a setting on the refs named, or on every target with `--all`. */
export async function runSet(input: SetInput, ctx: Context): Promise<IntentOutputs<object>> {
    const setting = requireSetting(settingsOf(ctx.entities), input.setting);
    const flags = flagsOf(input, chosenOverrideScope(input, "everyone", "set"));

    if (input.all === true) {
        if (input.refs.length !== 1) {
            throw new SousError(`With --all, 'sous set ${setting.id}' takes the value alone, and no refs.`, { details: [`It accepts ${setting.accepts}.`] });
        }

        return setting.change({ changes: [], all: { value: readValue(setting, input.refs[0]!) }, ...flags }, ctx);
    }

    return setting.change({ changes: changesFromWords(setting, input.refs), ...flags }, ctx);
}

/** `unset`: clears a setting on the refs named, or on every target with `--all`. */
export async function runUnset(input: UnsetInput, ctx: Context): Promise<IntentOutputs<object>> {
    const setting = requireSetting(settingsOf(ctx.entities), input.setting);
    const refs = input.refs ?? [];
    const flags = flagsOf(input, chosenOverrideScope(input, "everyone", "unset"));

    if (input.all === true) {
        if (refs.length > 0) {
            throw new SousError("Name refs or pass --all, not both.");
        }

        return setting.change({ changes: [], all: { value: undefined }, ...flags }, ctx);
    }

    if (refs.length === 0) {
        throw new SousError(`'sous unset ${setting.id}' needs at least one ref, or --all.`);
    }

    return setting.change({ changes: refs.map((ref) => ({ ref, value: undefined })), ...flags }, ctx);
}

/** The flags a change passes on, with the scope the override flags chose. */
function flagsOf(
    input: Pick<SetInput, "dryRun" | "yes" | "noBuild" | "acceptFirst">,
    scope: OverrideScope,
): { scope: OverrideScope; dryRun?: boolean; yes?: boolean; noBuild?: boolean; acceptFirst?: boolean } {
    return {
        scope,
        ...(input.dryRun === undefined ? {} : { dryRun: input.dryRun }),
        ...(input.yes === undefined ? {} : { yes: input.yes }),
        ...(input.noBuild === undefined ? {} : { noBuild: input.noBuild }),
        ...(input.acceptFirst === undefined ? {} : { acceptFirst: input.acceptFirst }),
    };
}

/** The columns of `sous get <setting>`. */
const TABLE_COLUMNS: TableColumn[] = [
    { key: "target", header: "Ref", kind: "path", overflow: "truncate", minWidth: 12 },
    { key: "value", header: "Value", overflow: "wrap", minWidth: 8 },
    { key: "from", header: "Comes from", overflow: "wrap", flex: 1, minWidth: 16 },
];

/**
 * `get`, in three forms: `sous get <setting> <ref...>` (one setting for the refs named),
 * `sous get <ref>` (every setting for one ref) and `sous get <setting>` (one setting for every
 * target the project holds, as a table). Each value says where it comes from.
 */
export async function runGet(input: GetInput, ctx: Context): Promise<IntentOutputs<GetResult>> {
    const settings = settingsOf(ctx.entities);
    const [first, ...rest] = input.words;
    const acceptFirst = input.acceptFirst === undefined ? {} : { acceptFirst: input.acceptFirst };

    if (first === undefined) {
        throw new SousError("'sous get' needs a setting, a ref, or both.", {
            details: settings.length === 0 ? [] : [`The settings are: ${settings.map((setting) => setting.id).join(", ")}.`],
        });
    }

    const setting = findSetting(settings, first);

    if (setting !== undefined && rest.length === 0) {
        const values = (await setting.show({ ...acceptFirst }, ctx)).map((shown) => ({ ...shown, setting: setting.id }));

        return outputs(
            [
                new IntentOutput({
                    title: `The ${setting.id} setting in effect`,
                    result: new Table(TABLE_COLUMNS, values.map((shown) => ({ target: shown.target, value: shown.value, from: shown.from })), {
                        empty: "This project holds nothing this setting applies to.",
                    }),
                }),
            ],
            { setting: setting.id, values },
        );
    }

    if (setting !== undefined) {
        const values = (await setting.show({ refs: rest, ...acceptFirst }, ctx)).map((shown) => ({ ...shown, setting: setting.id }));

        return outputs(
            [
                new IntentOutput({
                    title: `The ${setting.id} setting in effect`,
                    result: new VariableSet(values.map((shown) => ({ label: shown.target, value: shown.value, detail: `from ${shown.from}` }))),
                }),
            ],
            { setting: setting.id, values },
        );
    }

    // Every setting, for the refs named.
    const values: Array<SettingShown & { setting: string }> = [];

    for (const each of settings) {
        values.push(...(await each.show({ refs: input.words, ...acceptFirst }, ctx)).map((shown) => ({ ...shown, setting: each.id })));
    }

    const targets = [...new Set(values.map((shown) => shown.target))];

    return outputs(
        targets.map(
            (target) =>
                new IntentOutput({
                    title: `The settings of '${target}'`,
                    result: new VariableSet(values.filter((shown) => shown.target === target).map((shown) => ({ label: shown.setting, value: shown.value, detail: `from ${shown.from}` }))),
                }),
        ),
        { values },
    );
}

function outputs(list: IntentOutput[], result: GetResult): IntentOutputs<GetResult> {
    return new IntentOutputs(list).withData(result);
}
