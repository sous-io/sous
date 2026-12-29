/**
 * Release tags: `namespace/recipe@1.2.3`, one per published version, and the
 * `Sous-Hash` line an annotated release tag's message carries.
 *
 * The recipe manifest is the source of truth for versions; a tag points at the
 * commit a version was published from, and the two must agree. The hash line
 * lets a reader learn a tagged version's content hash from the tag alone:
 *
 *     Release core/sous-skills@1.4.0
 *
 *     Sous-Hash: sha256-3f0c...
 *
 * A version whose manifest has copies carries a second line after it, the hash of the copied files
 * (`Sous-Copies-Hash: sha256-...`). A reader that predates it looks only for `Sous-Hash`.
 */

import { CONTENT_HASH_PATTERN, RECIPE_KEY_PATTERN } from "./formats/patterns.js";
import type { ContentHash, FormatsTags, RecipeTag } from "./types.js";

/** The name of the line in a tag message that carries the content hash. */
export const SOUS_HASH_TRAILER = "Sous-Hash";

/** The name of the line in a tag message that carries the hash of the files a version's copies bring in. */
export const SOUS_COPIES_HASH_TRAILER = "Sous-Copies-Hash";

/**
 * The tag that publishes one version of one recipe.
 *
 * ```ts
 * tagFor("core", "one", "1.0.0");   // "core/one@1.0.0"
 * ```
 */
export function tagFor(namespace: string, name: string, version: string): string {
    return `${namespace}/${name}@${version}`;
}

/** The tag of one version of a recipe key: `tagOfKey("core/one", "1.0.0")` gives `"core/one@1.0.0"`. */
export function tagOfKey(key: string, version: string): string {
    return `${key}@${version}`;
}

/** The recipe key a tag belongs to: `namespace/name`. */
export function recipeTagKey(tag: RecipeTag): string {
    return `${tag.namespace}/${tag.name}`;
}

/**
 * Takes a tag apart, or `undefined` when it is not a recipe release tag (a repository may carry tags
 * of its own shape, such as `v1.2.0`). The last at sign separates the version, so a prerelease
 * version comes back whole.
 *
 * ```ts
 * parseRecipeTag("core/one@2.0.0-beta.1");
 * // -> { tag: "core/one@2.0.0-beta.1", namespace: "core", name: "one", version: "2.0.0-beta.1" }
 * ```
 */
export function parseRecipeTag(tag: string): RecipeTag | undefined {
    const at = tag.lastIndexOf("@");

    if (at <= 0 || at === tag.length - 1) {
        return undefined;
    }

    const key = tag.slice(0, at);

    if (!RECIPE_KEY_PATTERN.test(key)) {
        return undefined;
    }

    const slash = key.indexOf("/");

    return { tag, namespace: key.slice(0, slash), name: key.slice(slash + 1), version: tag.slice(at + 1) };
}

/** The hash line of a tag message: `Sous-Hash: sha256-...`. */
export function formatHashTrailer(hash: ContentHash): string {
    return `${SOUS_HASH_TRAILER}: ${hash}`;
}

/** The copies hash line of a tag message: `Sous-Copies-Hash: sha256-...`. */
export function formatCopiesHashTrailer(hash: ContentHash): string {
    return `${SOUS_COPIES_HASH_TRAILER}: ${hash}`;
}

/**
 * A whole annotated tag message: the subject, a blank line, then the hash line, and the copies hash
 * line after it when one is given.
 *
 * ```ts
 * tagMessageWithHash("Release core/one@1.0.0", "sha256-3f0c...");
 * // -> "Release core/one@1.0.0\n\nSous-Hash: sha256-3f0c...\n"
 * tagMessageWithHash("Release core/one@1.0.0", "sha256-3f0c...", "sha256-9a1b...");
 * // -> "Release core/one@1.0.0\n\nSous-Hash: sha256-3f0c...\nSous-Copies-Hash: sha256-9a1b...\n"
 * ```
 */
export function tagMessageWithHash(subject: string, hash: ContentHash, copiesHash?: ContentHash): string {
    const copiesLine = copiesHash === undefined ? "" : `${formatCopiesHashTrailer(copiesHash)}\n`;

    return `${subject.trimEnd()}\n\n${formatHashTrailer(hash)}\n${copiesLine}`;
}

/** A `Sous-Hash` line: the name in any case, then the hash. */
const HASH_TRAILER_LINE = /^sous-hash:[ \t]*(\S+)[ \t]*$/i;

/** A `Sous-Copies-Hash` line: the name in any case, then the hash. */
const COPIES_HASH_TRAILER_LINE = /^sous-copies-hash:[ \t]*(\S+)[ \t]*$/i;

/**
 * The content hash a tag message carries, or `undefined` when it carries none or the value is not
 * a well-formed hash. When the message holds the line more than once, the last one counts, as git
 * reads trailers. The hash is read in lowercase.
 *
 * ```ts
 * parseHashTrailer("Release core/one@1.0.0\n\nSous-Hash: sha256-3f0c...\n");  // -> "sha256-3f0c..."
 * parseHashTrailer("Hand-made tag");                                          // -> undefined
 * ```
 */
export function parseHashTrailer(message: string): ContentHash | undefined {
    return lastHashLine(message, HASH_TRAILER_LINE);
}

/**
 * The copies hash a tag message carries, read the way `parseHashTrailer` reads the hash, or
 * `undefined` when it carries none (a version with no copies, or one released before copies).
 *
 * ```ts
 * parseCopiesHashTrailer("Release core/one@1.0.0\n\nSous-Hash: sha256-3f0c...\nSous-Copies-Hash: sha256-9a1b...\n");
 * // -> "sha256-9a1b..."
 * ```
 */
export function parseCopiesHashTrailer(message: string): ContentHash | undefined {
    return lastHashLine(message, COPIES_HASH_TRAILER_LINE);
}

/** The hash on the last line matching `line`, in lowercase, or `undefined` when none holds a well-formed hash. */
function lastHashLine(message: string, line: RegExp): ContentHash | undefined {
    let found: string | undefined;

    for (const text of message.split(/\r?\n/)) {
        const match = line.exec(text.trim());

        if (match !== null) {
            found = match[1]!.toLowerCase();
        }
    }

    return found !== undefined && CONTENT_HASH_PATTERN.test(found) ? (found as ContentHash) : undefined;
}

/** `formats.tags`. */
export const recipeTags: FormatsTags = {
    tagFor,
    tagOfKey,
    keyOf: recipeTagKey,
    parse: parseRecipeTag,
    hashTrailer: formatHashTrailer,
    copiesHashTrailer: formatCopiesHashTrailer,
    messageWithHash: tagMessageWithHash,
    parseHash: parseHashTrailer,
    parseCopiesHash: parseCopiesHashTrailer,
};
