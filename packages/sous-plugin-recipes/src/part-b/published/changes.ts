/**
 * What an update from one published version of a recipe to another changes, read from the two
 * versions' index entries (ADR 0052): the items added, updated and removed (from `contents`, which
 * a release records from sous 1.6.0), the variable definitions added, removed and changed, the
 * dependencies and recommendations added, removed and changed, and whether its repository retired
 * it (ADR 0042). Nothing is fetched: the update plan runs before anything is.
 *
 * The summary is a short list of labels and values, never a diff and never file contents:
 *
 * ```text
 * Added:      the skill resume-task
 * Updated:    the skills start-task and update-task-file
 * Removed:    the memory task-file-rules
 * Variables:  asks one new question, taskFileTemplate
 * ```
 */

import type { VariableEntry } from "@sous-io/sous-plugin-api";
import type { IndexContentItem, IndexDependency, IndexFile, IndexRecommendation, IndexVersion, VariableDefinition } from "@sous-io/sous-plugin-formats/types";
import type { ContentItemName, DependencyChange, RetiredRecipe, VariableDefinitionChange, VersionChanges } from "../../types.js";
import { publishedOrRetired } from "../support.js";

// --- Variables ----------------------------------------------------------------------------------

/**
 * The variable definitions added, removed and changed between two versions: the added and changed
 * ones in the order `after` lists them, then the removed ones in the order `before` did.
 *
 * ```ts
 * compareVariables([{ name: "a", ... }], [{ name: "a", ... }, { name: "b", ... }]);
 * // -> [{ name: "b", change: "added", breaking: false }]
 * ```
 */
export function compareVariables(before: readonly VariableDefinition[], after: readonly VariableDefinition[]): VariableDefinitionChange[] {
    const changes: VariableDefinitionChange[] = [];
    const beforeByName = new Map(before.map((definition) => [definition.name, definition]));
    const afterNames = new Set(after.map((definition) => definition.name));

    for (const definition of after) {
        const previous = beforeByName.get(definition.name);

        if (previous === undefined) {
            changes.push({ name: definition.name, change: "added", breaking: false });
            continue;
        }

        const fields = changedFields(previous, definition);

        if (fields.length > 0) {
            changes.push({ name: definition.name, change: "changed", fields, breaking: isTightened(previous, definition) });
        }
    }

    for (const definition of before) {
        if (!afterNames.has(definition.name)) {
            changes.push({ name: definition.name, change: "removed", breaking: true });
        }
    }

    return changes;
}

/**
 * Whether a changed definition accepts less than it did: a different type, a newly required answer,
 * an empty answer no longer allowed, or a rule that rejects something the old one accepted. A
 * changed pattern counts.
 *
 * ```ts
 * isTightened({ name: "v", type: "number", validate: { min: 1 } }, { name: "v", type: "number", validate: { min: 5 } }); // -> true
 * ```
 */
export function isTightened(before: VariableDefinition, after: VariableDefinition): boolean {
    if (before.type !== after.type || (!before.required && after.required) || (before.allowEmpty === true && after.allowEmpty !== true)) {
        return true;
    }

    const was = before.validate ?? {};
    const now = after.validate ?? {};

    if (now.pattern !== undefined && now.pattern !== was.pattern) {
        return true;
    }

    if (raised(was.minLength, now.minLength) || lowered(was.maxLength, now.maxLength) || raised(was.min, now.min) || lowered(was.max, now.max)) {
        return true;
    }

    if (now.enum !== undefined) {
        return was.enum === undefined || was.enum.some((option) => !now.enum!.includes(option));
    }

    return false;
}

function raised(was: number | undefined, now: number | undefined): boolean {
    return now !== undefined && (was === undefined || now > was);
}

function lowered(was: number | undefined, now: number | undefined): boolean {
    return now !== undefined && (was === undefined || now < was);
}

function changedFields(before: VariableDefinition, after: VariableDefinition): string[] {
    const was = before as unknown as Record<string, unknown>;
    const now = after as unknown as Record<string, unknown>;
    const keys = new Set([...Object.keys(was), ...Object.keys(now)]);

    return [...keys].sort().filter((key) => JSON.stringify(was[key]) !== JSON.stringify(now[key]));
}

// --- Contents -----------------------------------------------------------------------------------

/** The items added, updated (same kind and name, different files) and removed, each by kind then name. */
export function compareContents(before: readonly IndexContentItem[], after: readonly IndexContentItem[]): NonNullable<VersionChanges["contents"]> {
    const id = (item: IndexContentItem) => `${item.kind}\0${item.name}`;
    const beforeById = new Map(before.map((item) => [id(item), item]));
    const afterIds = new Set(after.map(id));
    const name = (item: IndexContentItem): ContentItemName => ({ kind: item.kind, name: item.name });

    return {
        added: after.filter((item) => !beforeById.has(id(item))).map(name),
        updated: after.filter((item) => beforeById.has(id(item)) && beforeById.get(id(item))!.hash !== item.hash).map(name),
        removed: before.filter((item) => !afterIds.has(id(item))).map(name),
    };
}

// --- Dependencies -------------------------------------------------------------------------------

/** The range a recorded dependency may take: its range, or `^<version>` for an entry recorded before ranges. */
function rangeOf(entry: IndexDependency): string | undefined {
    return entry.range ?? (entry.version === undefined ? undefined : `^${entry.version}`);
}

/** The dependencies (by key) and recommendations (by key and repository) added, removed and changed. */
export function compareDependencies(before: IndexVersion, after: IndexVersion): DependencyChange[] | undefined {
    if (before.dependencies === undefined || after.dependencies === undefined) {
        return undefined;
    }

    const changes: DependencyChange[] = [];
    const was = before.dependencies;
    const now = after.dependencies;

    for (const key of Object.keys(now).sort()) {
        const entry = now[key]!;
        const previous = was[key];

        if (previous === undefined) {
            changes.push({ key, change: "added", ...(entry.kind === undefined ? {} : { list: entry.kind }) });
            continue;
        }

        const kindChanged = entry.kind !== undefined && previous.kind !== undefined && entry.kind !== previous.kind;
        const rangeChanged = rangeOf(entry) !== rangeOf(previous) || entry.repo !== previous.repo;

        if (kindChanged || rangeChanged) {
            changes.push({
                key,
                change: "changed",
                ...(entry.kind === undefined ? {} : { list: entry.kind }),
                was: { ...(kindChanged ? { list: previous.kind! } : {}), ...(rangeChanged && rangeOf(previous) !== undefined ? { range: rangeOf(previous)! } : {}) },
                ...(rangeChanged && rangeOf(entry) !== undefined ? { range: rangeOf(entry)! } : {}),
            });
        }
    }

    for (const key of Object.keys(was).sort()) {
        if (!Object.hasOwn(now, key)) {
            const kind = was[key]!.kind;

            changes.push({ key, change: "removed", ...(kind === undefined ? {} : { list: kind }) });
        }
    }

    const recommendation = (entry: IndexRecommendation) => `${entry.repo ?? ""}\0${entry.key}`;
    const recommendedBefore = new Set((before.recommends ?? []).map(recommendation));
    const recommendedNow = new Set((after.recommends ?? []).map(recommendation));

    for (const entry of after.recommends ?? []) {
        if (!recommendedBefore.has(recommendation(entry))) {
            changes.push({ key: entry.key, list: "recommends", change: "added" });
        }
    }

    for (const entry of before.recommends ?? []) {
        if (!recommendedNow.has(recommendation(entry))) {
            changes.push({ key: entry.key, list: "recommends", change: "removed" });
        }
    }

    return changes;
}

// --- One update ---------------------------------------------------------------------------------

/** What `versionChanges` reads. */
export interface VersionChangesInput {
    readonly key: string;
    readonly repo: string;
    readonly from: string;
    readonly to: string;
    /** The repository's index; `undefined` when sous has no copy of it. */
    readonly index: IndexFile | undefined;
    /** Set when its repository retired it. */
    readonly retired?: RetiredRecipe;
}

/**
 * What one recipe's update changes, with its summary.
 *
 * ```ts
 * versionChanges({ key: "workflow/task-files", repo: "pantry", from: "1.2.0", to: "1.3.0", index }).summary;
 * // -> [{ label: "Added", value: "the skill resume-task" }, { label: "Variables", value: "asks one new question, taskFileTemplate" }]
 * ```
 */
export function versionChanges(input: VersionChangesInput): VersionChanges {
    const { key, repo, from, to } = input;
    const versions = input.index === undefined ? undefined : publishedOrRetired(input.index, key)?.entry.versions;
    const before = versions?.[from];
    const after = versions?.[to];
    const base = { key, repo, from, to, ...(input.retired === undefined ? {} : { retired: input.retired }) };

    if (before === undefined || after === undefined) {
        const unknownVersions = versions === undefined ? [from, to] : [from, to].filter((version) => versions[version] === undefined);
        const changes = { ...base, unknownVersions };

        return { ...changes, summary: summarize(changes, { noIndex: input.index === undefined }) };
    }

    const notRecorded = [before.contents === undefined ? from : undefined, after.contents === undefined && to !== from ? to : undefined].filter(
        (version): version is string => version !== undefined,
    );
    const dependencies = compareDependencies(before, after);
    const changes = {
        ...base,
        ...(notRecorded.length === 0 ? { contents: compareContents(before.contents!, after.contents!) } : { contentsNotRecorded: notRecorded }),
        ...(before.variables === undefined || after.variables === undefined ? {} : { variables: compareVariables(before.variables, after.variables) }),
        ...(dependencies === undefined ? {} : { dependencies }),
    };

    const lacking = (field: "variables" | "dependencies") =>
        [before[field] === undefined ? from : undefined, after[field] === undefined ? to : undefined].filter((version): version is string => version !== undefined);

    return { ...changes, summary: summarize(changes, { noIndex: false, variablesNotRecorded: lacking("variables"), dependenciesNotRecorded: lacking("dependencies") }) };
}

// --- Words --------------------------------------------------------------------------------------

/** `a`, `a and b`, `a, b and c`. */
function joinWords(words: readonly string[]): string {
    return words.length <= 1 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

/** What an item of a kind is called: `skill`, `memory`, `config file`; a kind a plugin adds is `<kind> item`. */
function kindWord(kind: string, count: number): string {
    const one = count === 1;

    switch (kind) {
        case "skills":
            return one ? "skill" : "skills";
        case "memories":
            return one ? "memory" : "memories";
        case "prompts":
            return one ? "prompt" : "prompts";
        case "config":
            return one ? "config file" : "config files";
        default:
            return one ? `${kind} item` : `${kind} items`;
    }
}

/**
 * Items as words, grouped by kind in order: `the skill resume-task`, `the skills start-task and
 * update-task-file; the memory task-file-rules`.
 */
export function describeItems(items: readonly ContentItemName[]): string {
    const byKind = new Map<string, string[]>();

    for (const item of items) {
        byKind.set(item.kind, [...(byKind.get(item.kind) ?? []), item.name]);
    }

    return [...byKind].map(([kind, names]) => `the ${kindWord(kind, names.length)} ${joinWords(names)}`).join("; ");
}

/** The variable changes as words: `asks one new question, taskFileTemplate; no longer asks oldName`. */
export function describeVariables(changes: readonly VariableDefinitionChange[]): string {
    const named = (change: VariableDefinitionChange["change"]) => changes.filter((entry) => entry.change === change).map((entry) => entry.name);
    const added = named("added");
    const removed = named("removed");
    const changed = named("changed");
    const tightened = changes.filter((entry) => entry.change === "changed" && entry.breaking).map((entry) => entry.name);
    const parts: string[] = [];

    if (added.length > 0) {
        parts.push(added.length === 1 ? `asks one new question, ${added[0]}` : `asks ${added.length} new questions, ${joinWords(added)}`);
    }

    if (removed.length > 0) {
        parts.push(`no longer asks ${joinWords(removed)}`);
    }

    if (changed.length > 0) {
        parts.push(`changes the ${changed.length === 1 ? "question" : "questions"} ${joinWords(changed)}`);
    }

    if (tightened.length > 0) {
        parts.push(`${joinWords(tightened)} now ${tightened.length === 1 ? "accepts" : "accept"} fewer answers than before`);
    }

    return parts.join("; ");
}

/** What a dependency is, as a verb phrase: `depends on`, `subscribes to`, `recommends`, `needs`. */
function listVerb(list: DependencyChange["list"]): string {
    switch (list) {
        case "depends":
            return "depends on";
        case "subscribes":
            return "subscribes to";
        case "recommends":
            return "recommends";
        default:
            return "needs";
    }
}

/**
 * The dependency changes as words, alike ones grouped: `now depends on a/b and c/d; no longer
 * subscribes to e/f; takes g/h at ^2.0.0 instead of ^1.0.0`.
 */
export function describeDependencies(changes: readonly DependencyChange[]): string {
    const groups = new Map<string, string[]>();
    const add = (phrase: string, key: string) => groups.set(phrase, [...(groups.get(phrase) ?? []), key]);
    const singles: string[] = [];

    for (const change of changes) {
        if (change.change === "added") {
            add(`now ${listVerb(change.list)}`, change.key);
        } else if (change.change === "removed") {
            add(`no longer ${listVerb(change.list)}`, change.key);
        } else {
            if (change.was?.list !== undefined) {
                singles.push(change.list === "subscribes" ? `now subscribes to ${change.key} instead of only depending on it` : `now only depends on ${change.key} instead of subscribing to it`);
            }

            if (change.range !== undefined) {
                singles.push(change.was?.range === undefined ? `takes ${change.key} at ${change.range}` : `takes ${change.key} at ${change.range} instead of ${change.was.range}`);
            }
        }
    }

    return [...[...groups].map(([phrase, keys]) => `${phrase} ${joinWords(keys)}`), ...singles].join("; ");
}

/** The words for a retired recipe, from the same facts a build's retired warning lists. */
function describeRetired(retired: RetiredRecipe): string {
    const base = `its repository '${retired.repo}' retired it, so it gets no more updates`;

    return retired.replacements.length === 0 ? base : `${base}; offered in its place: ${joinWords(retired.replacements.map((replacement) => replacement.ref))}`;
}

/** The summary of one update, as labels and values. */
function summarize(
    changes: Omit<VersionChanges, "summary">,
    facts: { readonly noIndex: boolean; readonly variablesNotRecorded?: readonly string[]; readonly dependenciesNotRecorded?: readonly string[] },
): VariableEntry[] {
    const entries: VariableEntry[] = [];
    const notRecorded = (versions: readonly string[] | undefined) => `not recorded in the index for ${versions?.length === 1 ? "version" : "versions"} ${joinWords([...(versions ?? [])])}`;
    const noIndex = facts.noIndex;

    if (changes.retired !== undefined) {
        entries.push({ label: "Retired", value: describeRetired(changes.retired) });
    }

    if (changes.unknownVersions !== undefined) {
        const missing = changes.unknownVersions;

        entries.push({
            label: "Changes",
            value: noIndex
                ? `not known, because sous has no copy of the index of '${changes.repo}'`
                : `not known, because the copy of the index of '${changes.repo}' sous has does not list ${missing.length === 1 ? "version" : "versions"} ${joinWords([...missing])}`,
        });

        return entries;
    }

    const contents = changes.contents;

    if (contents !== undefined) {
        for (const [label, items] of [
            ["Added", contents.added],
            ["Updated", contents.updated],
            ["Removed", contents.removed],
        ] as const) {
            if (items.length > 0) {
                entries.push({ label, value: describeItems(items) });
            }
        }
    } else {
        const versions = changes.contentsNotRecorded ?? [];

        entries.push({
            label: "Contents",
            value:
                `the contents summary is not available for ${versions.length === 1 ? "version" : "versions"} ${joinWords([...versions])}, ` +
                `because ${versions.length === 1 ? "it was" : "they were"} released before sous recorded what each version installs`,
        });
    }

    if (changes.variables === undefined) {
        entries.push({ label: "Variables", value: notRecorded(facts.variablesNotRecorded) });
    } else if (changes.variables.length > 0) {
        entries.push({ label: "Variables", value: describeVariables(changes.variables) });
    }

    const dependencies = changes.dependencies?.filter((change) => change.list !== "recommends");
    const recommends = changes.dependencies?.filter((change) => change.list === "recommends");

    if (dependencies === undefined) {
        entries.push({ label: "Dependencies", value: notRecorded(facts.dependenciesNotRecorded) });
    } else if (dependencies.length > 0) {
        entries.push({ label: "Dependencies", value: describeDependencies(dependencies) });
    }

    if (recommends !== undefined && recommends.length > 0) {
        entries.push({ label: "Recommends", value: describeDependencies(recommends) });
    }

    const nothing = contents !== undefined && changes.variables?.length === 0 && dependencies?.length === 0 && (recommends?.length ?? 0) === 0;

    if (nothing && contents.added.length + contents.updated.length + contents.removed.length === 0 && changes.retired === undefined) {
        entries.push({ label: "Changes", value: "none to its contents, variables or dependencies" });
    }

    return entries;
}
