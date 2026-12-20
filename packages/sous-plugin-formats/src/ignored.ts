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
 * One plain-language sentence about an item left out, naming the file, the place and why.
 *
 * ```ts
 * describeIgnored({ file: "a/sous.recipe.yaml", format: "recipe manifest", path: "later", kind: "key", reason: "..." });
 * // -> "The recipe manifest at a/sous.recipe.yaml has the key 'later', which this version of Sous does not
 * //     know, so Sous ignored it. Check its spelling, or upgrade Sous if the key is newer than this version."
 * ```
 */
export function describeIgnored(item: IgnoredInFile): string {
    if (item.kind === "key") {
        return (
            `The ${item.format} at ${item.file} has the key '${item.path}', which this version of Sous does not know, ` +
            `so Sous ignored it. Check its spelling, or upgrade Sous if the key is newer than this version.`
        );
    }

    return (
        `The ${item.format} at ${item.file} has an entry at '${item.path}' that this version of Sous cannot read, ` +
        `so Sous left it out: ${item.reason.replace(/\.$/, "")}. Upgrade Sous if the entry is newer than this version.`
    );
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
