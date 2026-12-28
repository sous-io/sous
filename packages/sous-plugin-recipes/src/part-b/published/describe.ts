/**
 * What a recipe version publishes beyond its hash, tag and date: the range each dependency may take
 * (the declared range, or the same major as a sibling named with no range), how each was declared,
 * the lists its manifest declares, its recommendations (settled the same way, each with its reason,
 * and never counted as dependencies) and the variables it publishes; and the replacements a repository
 * names for a recipe it retired. A release records these in the index, and a client reading a
 * repository's tags builds the same facts from the manifests at each tag.
 */

import { recommendationsOf } from "@sous-io/sous-plugin-formats";
import type { DependencyKind, IndexDependency, IndexRecommendation, IndexReplacement, Requirements } from "@sous-io/sous-plugin-formats/types";
import type {
    DeclaredDependencies,
    DeclaredDependency,
    DeclaredLocation,
    PublishedProblem,
    PublishedRecipe,
    PublishedRepo,
    SettledDependency,
    SettledRecommendation,
    VersionDescription,
} from "../../types.js";
import {
    declarationFor,
    foldDeclaration,
    isNamedRef,
    keyOf,
    locationOf,
    namespaceNameOf,
    rangeOf,
    readingsOf,
    type CoveringEntry,
    type GatheredDeclaration,
} from "./refs.js";
import type { PublishedTools } from "./tools.js";

/** The version each recipe is released at, for one resolution. */
export interface SiblingState {
    /** The version each recipe is released at: a sibling named with no range takes its major. */
    readonly settled: Map<string, string>;
}

/** The dependencies a manifest declares, a whole-namespace one expanded into its recipes. */
export function declaredDependencies(
    tools: PublishedTools,
    recipe: PublishedRecipe,
    validation: PublishedRepo,
    settled: Map<string, SettledDependency> = new Map(),
): DeclaredDependencies {
    const byKey = new Map<string, DeclaredLocation>();
    const namespaces = new Set<string>();
    const gathered = new Map<string, GatheredDeclaration>();
    const declared: ReadonlyArray<readonly [DependencyKind, string]> = [
        ...(recipe.manifest.depends ?? []).map((written) => ["depends", written] as const),
        ...(recipe.manifest.subscribes ?? []).map((written) => ["subscribes", written] as const),
    ];
    const cover = (key: string, entry: CoveringEntry): void => {
        gathered.set(key, foldDeclaration(gathered.get(key), entry));
    };
    const addSibling = (key: string, range: string | undefined, named: boolean): void => {
        const before = byKey.get(key);
        const namedBefore = before?.where === "sibling" && before.named;

        byKey.set(key, { where: "sibling", ...(range === undefined ? {} : { range }), named: named || namedBefore });
    };

    for (const [kind, written] of declared) {
        const answer = settled.get(written.trim());

        if (answer !== undefined) {
            for (const key of answer.keys) {
                byKey.set(key, { where: "remote", repo: answer.identity, range: answer.range ?? "*" });
                cover(key, { written, kind, named: answer.keys.length === 1 });
            }

            continue;
        }

        const readings = readingsOf(tools, written);
        const parsed = readings?.[0];

        // Several readings, or a browser path, are settled above or reported by settling.
        if (readings === undefined || readings.length !== 1 || parsed === undefined || !isNamedRef(parsed)) {
            continue;
        }

        const location = locationOf(tools, parsed);

        if (location !== undefined) {
            // A whole namespace elsewhere is read from that repository's own index by the consumer.
            if (parsed.kind === "recipe") {
                byKey.set(keyOf(tools, parsed), { where: "remote", repo: location.identity, range: rangeOf(tools, parsed) ?? "*" });
                cover(keyOf(tools, parsed), { written, kind, named: true });
            }

            continue;
        }

        if (parsed.kind === "recipe") {
            addSibling(keyOf(tools, parsed), rangeOf(tools, parsed), true);
            cover(keyOf(tools, parsed), { written, kind, named: true });
            continue;
        }

        namespaces.add(parsed.name);

        for (const entry of validation.recipes) {
            if (entry.manifest.namespace === parsed.name && entry.key !== recipe.key) {
                addSibling(entry.key, undefined, false);
                cover(entry.key, { written, kind, named: false });
            }
        }
    }

    const described = new Map<string, DeclaredDependency>();
    const source = { depends: recipe.manifest.depends ?? [], subscribes: recipe.manifest.subscribes ?? [] };
    // An entry settled from several readings is known only here; otherwise the owner says.
    const usesSettled = [...source.depends, ...source.subscribes].some((entry) => settled.has(entry.trim()));

    for (const [key, dependency] of byKey) {
        const fold = gathered.get(key)!;
        const how = (usesSettled ? undefined : declarationFor(tools, source, key, fold)) ?? fold;

        described.set(key, { ...dependency, declared: how.declared, kind: how.kind });
    }

    return { byKey: described, namespaces };
}

/**
 * What each recipe is released at for one resolution. A new version counts this run's versions; a
 * version rebuilt from its tag counts the manifests at that tag.
 */
export function siblingState(validation: PublishedRepo, publishing?: Readonly<Record<string, string>>): SiblingState {
    const settled = new Map<string, string>();

    for (const recipe of validation.recipes) {
        const version = publishing?.[recipe.key] ?? recipe.manifest.version;

        if (version !== undefined) {
            settled.set(recipe.key, version);
        }
    }

    return { settled };
}

/**
 * A recipe's declared dependencies as the ranges its entry publishes (ADR 0023). A sibling with no
 * range may take the same major as the version released alongside it (`^<that version>`); a declared
 * range is recorded as written; one in another repository records that repository and the range. No
 * exact version is recorded: the consuming project's lockfile is the only lock.
 */
function resolveIndexDependencies(declared: DeclaredDependencies, siblings: SiblingState): Record<string, IndexDependency> {
    const resolved: Record<string, IndexDependency> = {};

    for (const [key, dependency] of declared.byKey) {
        const how = { declared: dependency.declared, kind: dependency.kind };

        if (dependency.where === "remote") {
            resolved[key] = { repo: dependency.repo, range: dependency.range, ...how };
            continue;
        }

        resolved[key] = { range: dependency.range ?? siblingRange(siblings.settled.get(key)), ...how };
    }

    return resolved;
}

/** The range a sibling named with no range is recorded with: its major at release, else anything. */
function siblingRange(version: string | undefined): string {
    return version === undefined ? "*" : `^${version}`;
}

/**
 * What a version records beyond its hash, tag and date. The lists are recorded even when empty;
 * the manifest's format version only when it is above 1, and its `requires` block, unchanged, only
 * when it states a requirement, so a consumer can tell without a download whether its Sous can use
 * the version. An emptied `requires` (`{}`, or `plugins: {}` alone) is left out, as if never written.
 */
export function describeVersion(
    recipe: PublishedRecipe,
    declared: DeclaredDependencies,
    siblings: SiblingState,
    recommendations: readonly SettledRecommendation[],
): VersionDescription {
    const { formatVersion, requires } = recipe.manifest;

    return {
        dependencies: resolveIndexDependencies(declared, siblings),
        depends: (recipe.manifest.depends ?? []).map((written) => written.trim()),
        subscribes: (recipe.manifest.subscribes ?? []).map((written) => written.trim()),
        recommends: recommendations.map((recommendation) => recommendation.entry),
        variables: recipe.manifest.variables ?? [],
        ...(formatVersion > 1 ? { manifestFormatVersion: formatVersion } : {}),
        ...(statesRequirement(requires) ? { requires } : {}),
    };
}

/**
 * Whether a `requires` block states anything: a `sous` range, or at least one plugin.
 *
 * ```ts
 * statesRequirement({ plugins: {} });       // -> false
 * statesRequirement({ sous: ">=1.9.0" });   // -> true
 * ```
 */
function statesRequirement(requires: Requirements | undefined): requires is Requirements {
    return requires !== undefined && (requires.sous !== undefined || Object.keys(requires.plugins ?? {}).length > 0);
}

/**
 * A recipe's `recommends` list as the index records it, in the manifest's order: one entry per
 * manifest entry (one per recipe when a browser URL settled to several). A recipe records its key,
 * and its range: the one written, `*` for one in another repository written with none, or
 * `^<version at release>` for a sibling written with none. A namespace records its bare name and no
 * range. Another repository is recorded by its identity. The reason is kept exactly as written.
 * Recommendations are never dependencies: nothing here enters `dependencies`.
 */
export function resolveRecommendations(
    tools: PublishedTools,
    recipe: PublishedRecipe,
    siblings: SiblingState,
    settled: Map<string, SettledDependency> = new Map(),
): SettledRecommendation[] {
    const resolved: SettledRecommendation[] = [];

    for (const { ref, reason } of recommendationsOf(recipe.manifest)) {
        const how = { declared: ref, ...(reason === undefined ? {} : { reason }) };
        const add = (key: string, where: { repo?: string; range?: string }, siblingDefault = false): void => {
            const entry: IndexRecommendation = {
                key,
                ...(where.repo === undefined ? {} : { repo: where.repo }),
                ...how,
                ...(where.range === undefined ? {} : { range: where.range }),
            };

            resolved.push({ entry, siblingDefault });
        };
        const answer = settled.get(ref);

        if (answer !== undefined) {
            if (answer.namespace !== undefined) {
                add(answer.namespace, { repo: answer.identity });
            } else {
                for (const key of answer.keys) {
                    add(key, { repo: answer.identity, range: answer.range ?? "*" });
                }
            }

            continue;
        }

        const readings = readingsOf(tools, ref);
        const parsed = readings?.[0];

        // Several readings, or a browser path, are settled above or reported by settling.
        if (readings === undefined || readings.length !== 1 || parsed === undefined || !isNamedRef(parsed)) {
            continue;
        }

        const location = locationOf(tools, parsed);
        const range = rangeOf(tools, parsed);

        if (parsed.kind === "namespace") {
            const namespace = namespaceNameOf(tools, parsed);

            if (namespace !== undefined) {
                add(namespace, location === undefined ? {} : { repo: location.identity });
            }

            continue;
        }

        const key = keyOf(tools, parsed);

        if (location !== undefined) {
            add(key, { repo: location.identity, range: range ?? "*" });
        } else if (range !== undefined) {
            add(key, { range });
        } else {
            add(key, { range: siblingRange(siblings.settled.get(key)) }, true);
        }
    }

    return resolved;
}


/**
 * The replacements `sous.repo.yaml` names for one retired recipe, each settled to one recipe: in
 * this repository (which must publish it) or in another one (named by a locator, and recorded with
 * that repository's identity). Nothing is read upstream for a locator that reads one way.
 */
export function settleReplacements(
    tools: PublishedTools,
    key: string,
    written: readonly string[],
    live: ReadonlySet<string>,
    where: string,
    settled: Map<string, SettledDependency> = new Map(),
): { replacements: IndexReplacement[]; problems: PublishedProblem[] } {
    const replacements: IndexReplacement[] = [];
    const problems: PublishedProblem[] = [];
    const refuse = (index: number, message: string): void => {
        problems.push({ level: "error", recipe: key, where: `${where}.replacements[${index}]`, message });
    };

    written.forEach((entry, index) => {
        const declared = entry.trim();
        const answer = settled.get(declared);

        if (answer !== undefined) {
            if (answer.keys.length !== 1) {
                refuse(index, `'${declared}' names ${answer.keys.length === 0 ? "no recipe" : "several recipes"}, and a replacement names exactly one recipe.`);
            } else {
                replacements.push({ key: answer.keys[0]!, repo: answer.identity, declared });
            }

            return;
        }

        const readings = readingsOf(tools, declared);

        if (readings === undefined || readings.length === 0) {
            refuse(index, `'${declared}' could not be read as a recipe ref. Write 'namespace/recipe', or a locator naming a recipe in another repository.`);

            return;
        }

        // Several readings were settled above, or settling reported why it could not.
        if (readings.length > 1) {
            return;
        }

        const reading = readings[0]!;

        if (reading.kind !== "recipe") {
            refuse(
                index,
                `'${declared}' names a ${reading.kind === "namespace" ? "namespace" : "repository"}, and a replacement names one recipe: ` +
                    `write 'namespace/recipe', or a locator naming a recipe in another repository.`,
            );

            return;
        }

        const replacement = keyOf(tools, reading);
        const location = locationOf(tools, reading);

        if (location !== undefined) {
            replacements.push({ key: replacement, repo: location.identity, declared });

            return;
        }

        if (replacement === key) {
            refuse(index, `'${declared}' names the retired recipe itself.`);
        } else if (!live.has(replacement)) {
            refuse(
                index,
                `'${declared}' names a recipe this repository does not publish. A replacement in this repository must be a ` +
                    `recipe listed under 'recipes'; one in another repository is written as a locator.`,
            );
        } else {
            replacements.push({ key: replacement, declared });
        }
    });

    return { replacements, problems };
}


/**
 * The keys of the recipes in this repository a recipe depends on or recommends. A dependency written
 * with a location lives somewhere else and has nothing to do with the order tags are cut in here. A
 * recommendation counts too: a subscriber who accepts it needs it published.
 */
export function siblingKeysOf(tools: PublishedTools, validation: PublishedRepo, key: string): string[] {
    const recipe = validation.recipes.find((entry) => entry.key === key);

    if (recipe === undefined) {
        return [];
    }

    return [...new Set([...siblingsNamedBy(tools, validation, recipe, dependencyRefsOf(recipe)), ...siblingsNamedBy(tools, validation, recipe, recommendedRefsOf(recipe))])];
}

/** The keys of the recipes in this repository a recipe depends on, its recommendations left out. */
export function dependencySiblingKeysOf(tools: PublishedTools, validation: PublishedRepo, key: string): string[] {
    const recipe = validation.recipes.find((entry) => entry.key === key);

    return recipe === undefined ? [] : [...new Set(siblingsNamedBy(tools, validation, recipe, dependencyRefsOf(recipe)))];
}

function dependencyRefsOf(recipe: PublishedRecipe): string[] {
    return [...(recipe.manifest.depends ?? []), ...(recipe.manifest.subscribes ?? [])];
}

function recommendedRefsOf(recipe: PublishedRecipe): string[] {
    return recommendationsOf(recipe.manifest).map((entry) => entry.ref);
}

/** The keys of the recipes in this repository that a list of manifest entries names. */
function siblingsNamedBy(tools: PublishedTools, validation: PublishedRepo, recipe: PublishedRecipe, written: readonly string[]): string[] {
    const keys: string[] = [];

    for (const entry of written) {
        const parsed = readingsOf(tools, entry)?.[0];

        if (parsed === undefined || !isNamedRef(parsed) || locationOf(tools, parsed) !== undefined) {
            continue;
        }

        if (parsed.kind === "recipe") {
            keys.push(keyOf(tools, parsed));
            continue;
        }

        // A whole-namespace entry means every recipe in it.
        const namespace = namespaceNameOf(tools, parsed);

        for (const sibling of validation.recipes) {
            if (sibling.manifest.namespace === namespace && sibling.key !== recipe.key) {
                keys.push(sibling.key);
            }
        }
    }

    return keys;
}

