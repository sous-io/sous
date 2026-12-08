import path from "node:path";
import type { Environment, ProjectInfo } from "@sous-io/sous-plugin-api";
import { expandHome, homeDirectory } from "@sous-io/sous-plugin-host";

/** What resolving a path a user wrote needs. */
export interface PathBase {
    readonly project: ProjectInfo | undefined;
    /** The working directory: a chain's `ctx.cwd` (the front end's), or a service's (the engine's). */
    readonly cwd?: string;
    /** The environment a leading `~` is read from (`HOME`); default: the operating system's home directory. */
    readonly env?: Environment;
}

/**
 * Resolves a file path a user wrote (`--file`, `--answers-file`). A leading `~` is the home
 * directory. Plugins never read `process.cwd()`, so a relative path resolves against the working
 * directory the front end gave (`ctx.cwd`), else the project root. Intents resolve it with their
 * `ctx` before handing it to a service, so MCP's directory is honoured too.
 *
 * ```ts
 * resolveUserPath("answers.yaml", { cwd: "/work", project: undefined });
 * // -> "/work/answers.yaml"
 * resolveUserPath("~/answers.yaml", { project: undefined, env: { HOME: "/home/me" } });
 * // -> "/home/me/answers.yaml"
 * ```
 */
export function resolveUserPath(file: string, base: PathBase): string {
    const expanded = expandHome(file, homeDirectory(base.env));

    if (path.isAbsolute(expanded)) {
        return expanded;
    }

    const from = base.cwd ?? base.project?.root;

    return from === undefined ? expanded : path.resolve(from, expanded);
}
