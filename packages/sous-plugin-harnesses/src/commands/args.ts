/**
 * Adding arguments to, and removing them from, an `args` array in a config file, for `sous tool
 * add-arg|remove-arg` and `sous launch-config add-arg|remove-arg`.
 */

import { SousError, type DocumentNode } from "@sous-io/sous-plugin-api";

/** The array at a node, or `[]` when there is none. */
function argsAt(node: DocumentNode): string[] {
    const value = node.get();

    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/**
 * Appends arguments, in order, after those already written.
 *
 * ```ts
 * // ["--a"]
 * addArgs(node, ["--model", "opus"]);
 * // ["--a", "--model", "opus"]
 * ```
 */
export function addArgs(node: DocumentNode, args: readonly string[]): void {
    for (const arg of args) {
        node.append(arg);
    }
}

/**
 * The index where a run of arguments starts in a list, or `-1`.
 *
 * ```ts
 * findRun(["--a", "--model", "opus"], ["--model", "opus"]);   // -> 1
 * ```
 */
export function findRun(list: readonly string[], run: readonly string[]): number {
    for (let start = 0; start + run.length <= list.length; start++) {
        if (run.every((arg, offset) => list[start + offset] === arg)) {
            return start;
        }
    }

    return -1;
}

/**
 * Removes the first place the arguments appear together, in order; the key goes when nothing is
 * left. Throws when they are not there, naming the setting.
 *
 * ```ts
 * // ["--a", "--model", "opus"]
 * removeArgs(node, ["--model", "opus"], "tools.codex.args");
 * // ["--a"]
 * ```
 */
export function removeArgs(node: DocumentNode, args: readonly string[], setting: string): void {
    const list = argsAt(node);
    const start = findRun(list, args);

    if (start === -1) {
        throw new SousError(`The arguments ${args.join(" ")} are not among those sous wrote to ${setting}, so nothing was removed.`, {
            details: list.length === 0 ? [`Sous has written no ${setting} for this project.`] : [`Sous wrote: ${list.join(" ")}`],
        });
    }

    const rest = [...list.slice(0, start), ...list.slice(start + args.length)];

    if (rest.length === 0) {
        node.delete();
    } else {
        node.set(rest);
    }
}
