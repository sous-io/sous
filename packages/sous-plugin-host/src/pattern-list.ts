/**
 * Matching text against a list of patterns written in a config: each entry is a glob
 * (`communication/*`), or, when written between two slashes (`/^tool-usage\//`), a regular
 * expression. A regular expression is written as a string because the config is plain JSON, which
 * has no way to carry a `RegExp`.
 *
 * `recipes.memories.first` and `recipes.memories.exclude` match recipe keys this way, and
 * `compilation.varOverrides` matches output paths; this is the one implementation.
 *
 * Reading a regular expression written as a string, with optional flags after the closing slash
 * (`/^docs\//i`), lives here too (`readRegexSpelling`, `compileRegexSpelling`), for every other
 * value that takes one. A pattern list takes no flags: `/a/i` in a pattern list is a glob.
 */

import { ConfigError } from "@sous-io/sous-plugin-api";

/** Tells whether text matches a glob: `host.globs.isMatch`, in a plugin. */
export type GlobMatcher = (text: string, pattern: string) => boolean;

/** A regular expression written as a string, taken apart: `/^docs\//i` gives `{ source: "^docs\\/", flags: "i" }`. */
export interface RegexSpelling {
    /** The text between the slashes, never empty. */
    readonly source: string;
    /** The letters after the closing slash; `""` when there are none. */
    readonly flags: string;
}

/** `/`, at least one character, `/`, then any of JavaScript's flag letters. */
const REGEX_SPELLING = /^\/(.+)\/([dgimsuvy]*)$/s;

/**
 * Takes apart a string written as a regular expression: a slash, the expression, a slash, then
 * optional flag letters (`d`, `g`, `i`, `m`, `s`, `u`, `v`, `y`). `undefined` when the string is
 * not written that way. It does not check that the expression compiles; `compileRegexSpelling`
 * does.
 *
 * ```ts
 * readRegexSpelling("/-draft/g");  // -> { source: "-draft", flags: "g" }
 * readRegexSpelling("docs/");      // -> undefined
 * readRegexSpelling("//");         // -> undefined
 * ```
 */
export function readRegexSpelling(text: string): RegexSpelling | undefined {
    const match = REGEX_SPELLING.exec(text);

    return match === null ? undefined : { source: match[1]!, flags: match[2]! };
}

/**
 * The regular expression a string spells (see `readRegexSpelling`), or `undefined` when the string
 * is not written as one.
 *
 * ```ts
 * compileRegexSpelling("/^DOCS\\//i");  // -> /^DOCS\//i
 * compileRegexSpelling("docs/");        // -> undefined
 * compileRegexSpelling("/(/");          // throws SyntaxError
 * ```
 *
 * @throws SyntaxError when the string is written as a regular expression that does not compile,
 *   including repeated or conflicting flags (`/a/gg`, `/a/uv`).
 */
export function compileRegexSpelling(text: string): RegExp | undefined {
    const spelling = readRegexSpelling(text);

    return spelling === undefined ? undefined : new RegExp(spelling.source, spelling.flags);
}

/** True when the string is written `/.../` with no flags, the spelling of a regular expression in a pattern list. */
export function isRegexSpelling(entry: string): boolean {
    return readRegexSpelling(entry)?.flags === "";
}

/**
 * Compiles one entry into a matcher.
 *
 * @param entry - A glob, or a regular expression written `/.../`.
 * @param where - The config key the entry came from, named in the error.
 * @param isMatch - How a glob is matched.
 * @throws ConfigError when the entry is a regular expression that does not compile.
 */
function compileEntry(entry: string, where: string, isMatch: GlobMatcher): (text: string) => boolean {
    if (!isRegexSpelling(entry)) {
        return (text) => isMatch(text, entry);
    }

    let expression: RegExp;

    try {
        expression = new RegExp(readRegexSpelling(entry)!.source);
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);

        throw new ConfigError(
            `The value ${JSON.stringify(entry)} in '${where}' is written as a regular expression, but it is not a valid one: ${reason}`,
        );
    }

    return (text) => expression.test(text);
}

/**
 * Compiles a list of globs and `/.../` regular expressions into one matcher. It is true when any
 * entry matches; an empty or missing list matches nothing.
 *
 * ```ts
 * compilePatternList(["communication/*", "/^tool-usage\\//"], "recipes.memories.first", isMatch)(
 *     "communication/tone",
 * );
 * // -> true
 * ```
 *
 * @param entries - The configured list.
 * @param where - The config key the list came from, named in any error.
 * @param isMatch - How a glob is matched.
 * @throws ConfigError when an entry is an invalid regular expression.
 */
export function compilePatternList(entries: readonly string[] | undefined, where: string, isMatch: GlobMatcher): (text: string) => boolean {
    const matchers = (entries ?? []).map((entry) => compileEntry(entry, where, isMatch));

    return (text) => matchers.some((matches) => matches(text));
}

/**
 * Like {@link compilePatternList}, but says which entry matched, as a config path
 * (`recipes.memories.exclude[1]`), or `undefined` when none did.
 */
export function compilePatternFinder(entries: readonly string[] | undefined, where: string, isMatch: GlobMatcher): (text: string) => string | undefined {
    const matchers = (entries ?? []).map((entry) => compileEntry(entry, where, isMatch));

    return (text) => {
        const index = matchers.findIndex((matches) => matches(text));

        return index === -1 ? undefined : `${where}[${index}]`;
    };
}
