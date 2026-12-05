/**
 * What a recipe version installs into a subscriber, item by item, as the index records it under
 * `contents` (ADR 0052): one entry per skill, memory, prompt, config file or item of a kind a plugin
 * adds, each with a hash over its files.
 *
 * A release reads its working tree and a client reading a repository's tags reads the listing of
 * each tag's tree, so the hash is built from what both have without reading file contents twice:
 * each file's path inside the item and its git object id (the id `git ls-tree` lists, which a
 * working tree's file gets by hashing it the way git does). Equal hashes mean the same files.
 *
 * Every branch of an expression in the manifest's `contents` counts, since a release cannot
 * evaluate it: an item only some subscribers get is still recorded.
 */

import { createHash } from "node:crypto";
import path from "node:path";
import { possibleContentGroups } from "@sous-io/sous-plugin-formats";
import type { ContentHash, IndexContentItem, InlineContent, RecipeManifest } from "@sous-io/sous-plugin-formats/types";
import type { HostGlobs } from "@sous-io/sous-plugin-host/types";
import { inlineText } from "../../part-a/contents.js";

/** What naming the items needs of `host.globs`. */
export type ContentGlobs = Pick<HostGlobs, "hasGlob" | "isMatch" | "staticBase">;

/**
 * The git object id of a file's bytes: the SHA-1 of `blob <length>\0<bytes>`, the id `git ls-tree`
 * lists for the same file committed with no conversion.
 *
 * ```ts
 * gitObjectId(Buffer.from("hello\n")); // -> "ce013625030ba8dba906f756967f9e9ca394464a"
 * ```
 */
export function gitObjectId(bytes: Buffer): string {
    return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

/**
 * The name of the item a file belongs to, from its path under the folder its pattern starts at.
 * A skill is the first folder under it, or a lone file's name without its extensions (as
 * `sous-plugin-skills` names skills); a memory or a prompt is its path without its extensions; any
 * other kind is its path with `.tpl.` removed.
 *
 * ```ts
 * itemName("skills", "resume-task/SKILL.tpl.md");   // -> "resume-task"
 * itemName("memories", "rules/task-files.tpl.md");  // -> "rules/task-files"
 * itemName("config", "layers/team.tpl.yaml");       // -> "layers/team.yaml"
 * ```
 */
export function itemName(kind: string, relative: string): string {
    const parts = relative.split("/");
    const last = parts.pop()!;

    if (kind === "skills") {
        return parts.length > 0 ? parts[0]! : withoutExtensions(last);
    }

    if (kind === "memories" || kind === "prompts") {
        return [...parts, withoutExtensions(last)].join("/");
    }

    return [...parts, last.replace(".tpl.", ".")].join("/");
}

/** A file name without its extensions: `SKILL.tpl.md` gives `SKILL`; a leading dot is kept. */
function withoutExtensions(name: string): string {
    const dot = name.indexOf(".", 1);

    return dot === -1 ? name : name.slice(0, dot);
}

/**
 * The items a recipe version installs, by kind then name, from its manifest and its files.
 *
 * ```ts
 * describeContents(globs, manifest, new Map([["skills/resume-task/SKILL.md", "9f3f..."], ["sous.recipe.yaml", "1a2b..."]]));
 * // -> [{ kind: "skills", name: "resume-task", hash: "sha256-..." }]
 * ```
 *
 * @param files - Every file of the recipe folder, by path relative to it (forward slashes), with its git object id.
 */
export function describeContents(globs: ContentGlobs, manifest: Pick<RecipeManifest, "contents">, files: ReadonlyMap<string, string>): IndexContentItem[] {
    const items = new Map<string, { kind: string; name: string; files: Map<string, string> }>();
    const add = (kind: string, base: string, file: string, object: string): void => {
        const relative = base === "" ? file : file.slice(base.length + 1);
        const name = itemName(kind, relative);
        const id = `${kind}\0${name}`;
        const item = items.get(id) ?? { kind, name, files: new Map<string, string>() };
        // Its path inside the item, so moving a whole item elsewhere leaves its hash alone.
        const skillFolder = kind === "skills" && relative.includes("/") ? `${name}/` : "";

        item.files.set(skillFolder === "" ? relative : relative.slice(skillFolder.length), object);
        items.set(id, item);
    };

    for (const group of possibleContentGroups(manifest.contents ?? [])) {
        const excluded = (file: string) => group.exclude.some((pattern) => globs.isMatch(file, pattern, { dot: true }));

        for (const include of group.include) {
            if (typeof include !== "string") {
                const file = normalize(include.path);

                if (!excluded(file)) {
                    add(group.kind, inlineBase(file), file, gitObjectId(Buffer.from(inlineText(include as InlineContent), "utf8")));
                }

                continue;
            }

            const pattern = normalize(include);
            const base = baseOf(globs, pattern);

            for (const [file, object] of files) {
                if (globs.isMatch(file, pattern, { dot: true }) && !excluded(file) && (base === "" || file.startsWith(`${base}/`))) {
                    add(group.kind, base, file, object);
                }
            }
        }
    }

    return [...items.values()]
        .map((item) => ({ kind: item.kind, name: item.name, hash: itemHash(item.files) }))
        .sort((left, right) => bytewise(left.kind, right.kind) || bytewise(left.name, right.name));
}

/** The folder a pattern starts at, relative to the recipe: `""` for the recipe's own folder. */
function baseOf(globs: ContentGlobs, pattern: string): string {
    const base = globs.hasGlob(pattern) ? globs.staticBase(pattern) : path.posix.dirname(pattern);

    return base === "/" || base === "." ? "" : base.replace(/\/+$/, "");
}

/** Inline content's base: its path's first folder, as `recipes.contents` reads it. */
function inlineBase(file: string): string {
    const slash = file.indexOf("/");

    return slash === -1 ? "" : file.slice(0, slash);
}

/** A path with forward slashes and no leading `./`. */
function normalize(file: string): string {
    return file.split("\\").join("/").replace(/^(?:\.\/)+/, "");
}

/** The hash over an item's files: each path and object id, in bytewise order of the paths. */
function itemHash(files: ReadonlyMap<string, string>): ContentHash {
    const hash = createHash("sha256");

    for (const file of [...files.keys()].sort(bytewise)) {
        hash.update(`${file}\0${files.get(file)}\0`);
    }

    return `sha256-${hash.digest("hex")}` as ContentHash;
}

function bytewise(left: string, right: string): number {
    return left < right ? -1 : left > right ? 1 : 0;
}
