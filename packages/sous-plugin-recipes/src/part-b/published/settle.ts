/**
 * Settling, at release time, the dependencies (and the recommendations, and the replacements of
 * retired recipes) that read more than one way: a GitLab URL with nested groups (where does the
 * project path end?) and a browser URL copied from a host's file view (which recipe is that folder?).
 * Each is settled once, by reading the index of every candidate repository through its
 * `repository-host` entity, and keeping the reading whose index publishes what was named.
 * What it settled on is recorded in the index, so a consumer never probes.
 *
 * A failed read fails the release: it never falls through to the next reading, because that reading
 * could be the wrong one. Two readings that both publish it are a tie, and an error.
 */

import path from "node:path";
import { ConfigError } from "@sous-io/sous-plugin-api";
import type { Reporter } from "@sous-io/sous-plugin-api";
import { recommendationsOf } from "@sous-io/sous-plugin-formats";
import type { IndexFile } from "@sous-io/sous-plugin-formats/types";
import type { RefLocation, SousRef } from "@sous-io/sous-plugin-refs/types";
import type { IndexReader, PublishedProblem, PublishedRepo, RepositoryToken, SettledDependency, SettleResult } from "../../types.js";
import { describeError } from "../../part-a/util.js";
import { readPublishedData, type RepoFileReader } from "../index-cache/published-read.js";
import { saysMissing } from "../index-cache/read-chain.js";
import { keyOf, locationOf, namespaceNameOf, rangeOf, readingsOf } from "./refs.js";
import type { PublishedTools } from "./tools.js";

export type { IndexReader, SettledDependency, SettleResult };

/** Whether readings need an index to settle: more than one, or a browser path. */
export function needsSettling(readings: readonly SousRef[]): boolean {
    return readings.length > 1 || readings.some((reading) => reading.kind === "repo" && reading.browsed !== undefined);
}

/**
 * Settles every dependency that reads more than one way. Nothing is read for the others, so a
 * repository that uses none of these forms releases offline, nor for one `known` already settled.
 */
export async function settleDependencyLocations(
    tools: PublishedTools,
    validation: PublishedRepo,
    readIndex?: IndexReader,
    known: ReadonlyMap<string, SettledDependency> = new Map(),
): Promise<SettleResult> {
    const settled = new Map<string, SettledDependency>();
    const problems: PublishedProblem[] = [];
    const indexes = new Map<string, Promise<IndexFile>>();
    const reader = readIndex ?? ((location: RefLocation) => readIndexThroughHost(tools, location));
    const indexAt = (location: RefLocation): Promise<IndexFile> => {
        let pending = indexes.get(location.identity);

        if (pending === undefined) {
            pending = reader(location);
            indexes.set(location.identity, pending);
        }

        return pending;
    };

    // Each recipe's dependencies and recommendations, then the replacements the repository manifest
    // names for each recipe it retired.
    const entries: Array<{ recipe: string; where: string; written: readonly string[] }> = [
        ...validation.recipes.map((recipe) => ({
            recipe: recipe.key,
            where: recipe.path,
            written: [
                ...(recipe.manifest.depends ?? []),
                ...(recipe.manifest.subscribes ?? []),
                ...recommendationsOf(recipe.manifest).map((entry) => entry.ref),
            ],
        })),
        ...Object.entries(validation.manifest.retired ?? {}).map(([key, retired]) => ({
            recipe: key,
            where: `${path.basename(validation.manifestPath)} retired['${key}']`,
            written: retired.replacements ?? [],
        })),
    ];

    for (const entry of entries) {
        for (const written of entry.written) {
            const trimmed = written.trim();

            if (settled.has(trimmed)) {
                continue;
            }

            // Settled once already (a client reading tags keeps what it settled): nothing is read again.
            const before = known.get(trimmed);

            if (before !== undefined) {
                settled.set(trimmed, before);
                continue;
            }

            const readings = readingsOf(tools, trimmed);

            if (readings === undefined || !needsSettling(readings)) {
                continue;
            }

            try {
                settled.set(trimmed, await settleOne(tools, readings, indexAt));
            } catch (error) {
                problems.push({ level: "error", recipe: entry.recipe, where: `${entry.where} ('${trimmed}')`, message: describeError(error) });
            }
        }
    }

    return { settled, problems };
}

/** One match of a reading in a fetched index. */
interface IndexMatch {
    readonly reading: SousRef;
    readonly location: RefLocation;
    readonly keys: string[];
    readonly label: string;
}

async function settleOne(tools: PublishedTools, readings: readonly SousRef[], indexAt: (location: RefLocation) => Promise<IndexFile>): Promise<SettledDependency> {
    const matches: IndexMatch[] = [];

    for (const reading of readings) {
        const location = locationOf(tools, reading);

        if (location === undefined) {
            continue;
        }

        let index: IndexFile;

        try {
            index = await indexAt(location);
        } catch (error) {
            const folder = reading.kind === "repo" && reading.browsed !== undefined;

            throw new ConfigError(
                `the dependency reads ${folder ? "as a folder in" : "as something in"} the repository at ${location.url}, ` +
                    `and its index could not be read, so the release cannot settle what it means. A release never ` +
                    `guesses past an index it could not read.\n  ${describeError(error)}`,
            );
        }

        const keys = matchIndex(tools, reading, index);

        if (keys.length > 0) {
            matches.push({ reading, location, keys, label: tools.format.format(reading) });
        }
    }

    if (matches.length === 0) {
        throw new ConfigError(
            `no repository it could name publishes what it names. It was read as:\n` +
                readings.map((reading) => `    ${tools.format.format(reading)}`).join("\n"),
        );
    }

    if (matches.length > 1) {
        const namespace = matches.find((match) => match.reading.kind === "namespace") ?? matches[0]!;
        const written = namespace.reading.kind === "namespace" ? `${namespace.label}/*` : namespace.label;

        throw new ConfigError(
            `it names more than one thing, and each of these publishes it:\n` +
                matches.map((match) => `    ${match.label}`).join("\n") +
                `\n  Write the one you mean. A namespace is written with '/*' after it, as in '${written}', and a ` +
                `recipe as its canonical locator above.`,
        );
    }

    const [choice] = matches as [IndexMatch];
    const range = readings.map((reading) => rangeOf(tools, reading)).find((written) => written !== undefined);
    const namespace = choice.reading.kind === "namespace" ? namespaceNameOf(tools, choice.reading) : undefined;

    return {
        identity: choice.location.identity,
        keys: choice.keys,
        ...(range === undefined ? {} : { range }),
        ...(namespace === undefined ? {} : { namespace }),
    };
}

/** The recipe keys a reading reaches in an index; empty when it publishes nothing of the kind. */
function matchIndex(tools: PublishedTools, reading: SousRef, index: IndexFile): string[] {
    if (reading.kind === "recipe") {
        const key = keyOf(tools, reading);

        return Object.hasOwn(index.recipes, key) ? [key] : [];
    }

    if (reading.kind === "namespace") {
        const namespace = namespaceNameOf(tools, reading);
        const keys = Object.keys(index.recipes)
            .filter((key) => key.startsWith(`${namespace}/`))
            .sort();

        return keys.length > 0 || (namespace !== undefined && Object.hasOwn(index.namespaces, namespace)) ? keys : [];
    }

    if (reading.kind === "repo" && reading.browsed !== undefined) {
        const browsed = reading.browsed.replace(/\/+$/, "");

        return Object.entries(index.recipes)
            .filter(([, recipe]) => browsed === recipe.path || browsed.endsWith(`/${recipe.path.replace(/\/+$/, "")}`))
            .map(([key]) => key)
            .sort();
    }

    return [];
}

/**
 * Reads the index a repository publishes, at `HEAD`, through the location's `repository-host`
 * entity: its token sources in order, then its read strategies in order, the first that reads a file
 * winning. `sous.repo.yaml` is read first and followed (`readPublishedData`); a repository that
 * publishes through its tags alone is read through `tools.readTagsIndex`.
 */
export async function readIndexThroughHost(tools: PublishedTools, location: RefLocation, reporter?: Reporter): Promise<IndexFile> {
    const host = tools.entities.get("repository-host", location.provider);

    if (host === undefined) {
        throw new ConfigError(`No plugin reads repositories of the host '${location.provider}', so ${location.url} cannot be read.`);
    }

    const ctx = tools.hostContext(reporter);
    const repository = host.canonicalize(location.url);
    let token: RepositoryToken | undefined;

    for (const source of host.tokenSources ?? []) {
        token = await source.token(repository, ctx).catch(() => undefined);

        if (token !== undefined) {
            break;
        }
    }

    const read: RepoFileReader = async (file) => {
        const attempts: string[] = [];
        let missing = false;

        for (const strategy of host.readStrategies) {
            if (strategy.usesToken === true && token === undefined) {
                continue;
            }

            const outcome = await strategy.read({ repository, path: file, ref: "HEAD", ...(token === undefined ? {} : { token }) }, ctx);

            if (outcome.ok && "text" in outcome) {
                return { found: true, text: outcome.text };
            }

            missing ||= saysMissing(outcome);
            attempts.push(`${strategy.label}: ${outcome.ok ? "the host answered without the file" : outcome.reason}`);
        }

        if (missing) {
            return { found: false };
        }

        throw new ConfigError(`Sous could not read ${file} from ${location.url}.\n${attempts.map((line) => `    ${line}`).join("\n")}`);
    };

    const published = await readPublishedData(read, tools, { label: location.url, fallbackName: repository.name });

    if (published.kind === "index") {
        return published.index;
    }

    if (published.kind === "tags" && tools.readTagsIndex !== undefined) {
        return tools.readTagsIndex(location);
    }

    /* c8 ignore next: nothing was cached, so no read answers "not modified" */
    throw new ConfigError(`${location.url} publishes through its tags alone, and this command cannot read tags.`);
}
