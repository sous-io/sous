/**
 * The user's home directory, and `~` in a path a user wrote. This is the one place sous expands
 * `~`: every path read from config, an env file, a flag or a recipe variable's answer goes through
 * `expandHome`.
 */

import os from "node:os";
import path from "node:path";
import type { Environment } from "@sous-io/sous-plugin-api";

/**
 * The home directory of an environment: `HOME`, else `USERPROFILE` (Windows), else the operating
 * system's own answer. A blank value counts as unset.
 *
 * ```ts
 * homeDirectory({ HOME: "/home/me" }); // -> "/home/me"
 * homeDirectory({});                   // -> os.homedir()
 * ```
 */
export function homeDirectory(env: Environment = {}): string {
    for (const value of [env.HOME, env.USERPROFILE]) {
        if (typeof value === "string" && value.trim() !== "") {
            return value;
        }
    }

    return os.homedir();
}

/**
 * A path with a leading `~` expanded to the home directory: a lone `~`, `~/...` and, for Windows,
 * `~\...`. Anything else, `~user/...` included, is returned unchanged; a relative path stays
 * relative.
 *
 * ```ts
 * expandHome("~/notes", "/home/me");  // -> "/home/me/notes"
 * expandHome("~", "/home/me");        // -> "/home/me"
 * expandHome("notes/~", "/home/me");  // -> "notes/~"
 * ```
 *
 * @param value - The path as written.
 * @param home - The home directory. Default: `os.homedir()`; pass `homeDirectory(ctx.env)` where
 * an environment is at hand.
 */
export function expandHome(value: string, home: string = os.homedir()): string {
    if (value === "~") {
        return home;
    }

    if (value.startsWith("~/") || value.startsWith("~\\")) {
        return path.join(home, value.slice(2));
    }

    return value;
}
