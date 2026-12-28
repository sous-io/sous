/**
 * What the parsers left out: `formats.ignored`, the record of every item in this process, and
 * the one sentence that describes an item. Nothing here prints; another plugin reads the record
 * and reports it.
 */

import type { FormatParser, FormatsIgnored, IgnoredInFile, IgnoredItem } from "./types.js";

/** A new, empty `formats.ignored`. */
export function createIgnoredRecord(): FormatsIgnored {
    const items: IgnoredInFile[] = [];
    const seen = new Set<string>();
    let taken = 0;

    return {
        record(found) {
            for (const item of found) {
                const key = JSON.stringify([item.file, item.format, item.path, item.kind]);

                if (seen.has(key)) continue;
                seen.add(key);
                items.push(item);
            }
        },
        all: () => [...items],
        takeNew() {
            const fresh = items.slice(taken);
            taken = items.length;

            return fresh;
        },
    };
}

/** An item with the file it was in and the format that read it. */
export function inFile(item: IgnoredItem, file: string, format: string): IgnoredInFile {
    return { file, format, path: item.path, kind: item.kind, reason: item.reason };
}

/**
 * Where an item was, in words: `the key "exlude" in contents[0]`, `the key "later"` for a key at
 * the top of the file, or `the entry recipes.acme/widget`. A key is the last segment of the path.
 */
export function describeIgnoredPlace(item: IgnoredItem): string {
    if (item.kind === "entry") {
        return `the entry ${item.path}`;
    }

    // The key is what follows the last dot that is not inside a list index (`contents[0].exlude`).
    const dot = item.path.lastIndexOf(".");

    if (dot <= item.path.lastIndexOf("]") || dot === -1) {
        return `the key "${item.path}"`;
    }

    return `the key "${item.path.slice(dot + 1)}" in ${item.path.slice(0, dot)}`;
}

/** An item's reason as the end of a sentence: without its final period. */
function reasonOf(item: IgnoredItem): string {
    return item.reason.replace(/\.$/, "");
}

/**
 * One plain-language sentence about an item left out, naming the file, the place, the running
 * version of Sous and the two things it can be.
 *
 * ```ts
 * describeIgnored({ file: ".sous/recipes/local/lint/sous.recipe.yaml", format: "recipe manifest", path: "contents[0].exlude", kind: "key", reason: "..." }, "1.8.3");
 * // -> 'The recipe manifest at .sous/recipes/local/lint/sous.recipe.yaml has the key "exlude" in contents[0], which this
 * //     version of Sous (1.8.3) does not know, so it was ignored. It is a typo, or a key a newer Sous reads.'
 * ```
 */
export function describeIgnored(item: IgnoredInFile, sousVersion: string): string {
    if (item.kind === "key") {
        return (
            `The ${item.format} at ${item.file} has ${describeIgnoredPlace(item)}, which this version of Sous (${sousVersion}) does not know, ` +
            `so it was ignored. It is a typo, or a key a newer Sous reads.`
        );
    }

    return (
        `The ${item.format} at ${item.file} has ${describeIgnoredPlace(item)}, which this version of Sous (${sousVersion}) cannot read, ` +
        `so it was left out: ${reasonOf(item)}. It is a mistake, or an entry a newer Sous reads.`
    );
}

/**
 * The same, for a list that already names the file or the recipe it is about (a release's
 * problems): the sentence starts at the place.
 *
 * ```ts
 * describeIgnoredInFile({ path: "contents[0].exlude", kind: "key", reason: "..." }, "1.8.3");
 * // -> 'the key "exlude" in contents[0] is not known to this version of Sous (1.8.3). It is a typo, or a key a newer Sous reads.'
 * ```
 */
export function describeIgnoredInFile(item: IgnoredItem, sousVersion: string): string {
    if (item.kind === "key") {
        return `${describeIgnoredPlace(item)} is not known to this version of Sous (${sousVersion}). It is a typo, or a key a newer Sous reads.`;
    }

    return `${describeIgnoredPlace(item)} cannot be read by this version of Sous (${sousVersion}): ${reasonOf(item)}. It is a mistake, or an entry a newer Sous reads.`;
}

/**
 * A parser that also records what it leaves out in `record`, for the parsers the service container
 * hands out.
 */
export function recording<Parser extends FormatParser<unknown>>(parser: Parser, record: () => FormatsIgnored): Parser {
    return {
        ...parser,
        parse: (value: unknown, sourceLabel: string, onIgnored?: (item: IgnoredItem) => void) =>
            parser.parse(value, sourceLabel, (item) => {
                record().record([inFile(item, sourceLabel, parser.label)]);
                onIgnored?.(item);
            }),
        check: (value: unknown, sourceLabel: string) => {
            const checked = parser.check(value, sourceLabel);

            if (checked.ignored !== undefined) record().record(checked.ignored.map((item) => inFile(item, sourceLabel, parser.label)));

            return checked;
        },
    };
}
