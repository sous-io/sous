/**
 * Test helpers for the rule every schema change follows (see `formatObject` in
 * `src/formats/common.ts`): an older Sous drops what it does not know, so new content must be safe
 * to drop, and a rewrite by an older Sous must keep it.
 *
 * - `expectOlderOutcome` shows that a file without its new content reads cleanly and gives the
 *   outcome an older Sous gives, and that the new content changes the outcome here.
 * - `expectIgnoredSurviveRewrite` shows that what reading left out is written back.
 */

import { expect } from "vitest";
import type { IgnoredItem } from "../../src/types.js";

/** A path into a parsed file: keys and list indexes. */
export type ContentPath = ReadonlyArray<string | number>;

/** What `expectOlderOutcome` needs. */
export interface OlderOutcomeCase<T, R> {
    /** The whole file, parsed but unchecked, new content included. */
    readonly content: unknown;
    /** Where the new content is; each path is removed to make the file an older Sous reads. */
    readonly newContent: readonly ContentPath[];
    /** Reads a parsed file as the format, returning the value and what was left out. */
    readonly read: (value: unknown) => { readonly value: T; readonly ignored: readonly IgnoredItem[] };
    /** What a command does with the value read: the behavior the new content changes. */
    readonly outcome: (value: T) => R;
    /** The outcome an older Sous, which drops the new content, gives. */
    readonly olderOutcome: R;
}

/**
 * Asserts that the file with its new content removed reads with nothing left out, that the
 * outcome then equals `olderOutcome`, and that the outcome of the whole file differs from it.
 *
 * ```ts
 * expectOlderOutcome({
 *     content: { formatVersion: 1, name: "a", requires: { sous: ">=9.0.0" } },
 *     newContent: [["requires", "sous"]],
 *     read: (value) => readRecipe(value),
 *     outcome: (manifest) => unmetRequirements(manifest.requires ?? {}, running),
 *     olderOutcome: [],
 * });
 * ```
 */
export function expectOlderOutcome<T, R>(options: OlderOutcomeCase<T, R>): void {
    const older = withoutPaths(options.content, options.newContent);
    const olderRead = options.read(older);

    expect(olderRead.ignored).toEqual([]);
    expect(options.outcome(olderRead.value)).toEqual(options.olderOutcome);
    expect(options.outcome(options.read(options.content).value)).not.toEqual(options.olderOutcome);
}

/** What `expectIgnoredSurviveRewrite` needs. */
export interface RewriteCase<T> {
    /** The file's text, holding content this Sous leaves out. */
    readonly text: string;
    /** Reads the text as the format, returning the value and what was left out. */
    readonly read: (text: string) => { readonly value: T; readonly ignored: readonly IgnoredItem[] };
    /** Writes the value back, given the text as it was read. */
    readonly write: (value: T, previous: string) => string;
    /** Parses written text for comparison; `JSON.parse` by default. */
    readonly parseText?: (text: string) => unknown;
}

/**
 * Asserts that reading the text leaves something out, and that writing the value read back, with
 * the text as it was read, gives a file with the same content that leaves out the same items.
 */
export function expectIgnoredSurviveRewrite<T>(options: RewriteCase<T>): void {
    const parseText = options.parseText ?? ((text: string) => JSON.parse(text) as unknown);
    const read = options.read(options.text);

    expect(read.ignored.length).toBeGreaterThan(0);

    const written = options.write(read.value, options.text);

    expect(parseText(written)).toEqual(parseText(options.text));
    expect(options.read(written).ignored).toEqual(read.ignored);
}

/** A deep copy of `value` with each path removed: a list entry is taken out, a key deleted. */
function withoutPaths(value: unknown, paths: readonly ContentPath[]): unknown {
    const copy = structuredClone(value);

    // The deepest paths, then the highest list indexes, go first, so no removal moves another path.
    const ordered = [...paths].sort((left, right) => right.length - left.length || Number(right[right.length - 1]) - Number(left[left.length - 1]));

    for (const path of ordered) {
        const holder = path.slice(0, -1).reduce<unknown>((current, part) => (current as Record<string | number, unknown>)[part], copy);
        const last = path[path.length - 1]!;

        if (Array.isArray(holder)) holder.splice(last as number, 1);
        else delete (holder as Record<string | number, unknown>)[last];
    }

    return copy;
}
