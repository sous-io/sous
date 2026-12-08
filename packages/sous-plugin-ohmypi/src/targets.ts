/**
 * The `ohmypi/targets` contributor: the Oh My Pi harness, its launch defaults, its memory target,
 * the `.gitignore` line for the memories folder and, when needed, a skill target, all added only
 * while the project has turned Oh My Pi on (`tools.ohmypi.enabled: true`; it is off by default).
 *
 * They come from a contributor, not from `register`, because whether Oh My Pi is on, and this
 * plugin's options, are part of the config, and because whether a skill target is needed depends
 * on the skill targets other plugins added.
 */

import path from "node:path";
import type { ConfigBuilder, ContributorDefinition } from "@sous-io/sous-plugin-api";
import { isToolOn } from "@sous-io/sous-plugin-harnesses";
import { DEFAULT_COMMAND, HARNESS_ID, ohMyPiHarness } from "./harness.js";
import type { OhMyPiMemoryTarget, OhMyPiPluginOptions, OhMyPiSkillTarget } from "./types.js";

/** The contributor's id. */
export const TARGETS_CONTRIBUTOR = "ohmypi/targets";

/** The id of both targets. */
export const TARGET_ID = "ohmypi";

/**
 * Where the memories file goes: a rules file, which Oh My Pi finds by walking `.agents/rules` up to
 * the repository root.
 */
export const MEMORIES_OUTPUT_PATH = "${projectRoot}/.agents/rules/SOUS-MEMORIES.md";

/**
 * The memories file's frontmatter: `alwaysApply: true` makes Oh My Pi put the rule into every
 * session's system prompt (sub-agents included), instead of offering it on request.
 */
export const MEMORIES_FRONTMATTER = {
    alwaysApply: true,
    description: "This project's standing instructions for agents, compiled by sous.",
} as const;

/**
 * The `.gitignore` line for the memories file. It names the folder, not the file: Oh My Pi lists
 * rule folders with `.gitignore` applied, so a line naming the file would hide it from Oh My Pi.
 */
export const IGNORE_LINE = "/.agents/rules/";

/** Where this plugin writes skills, when no other skill target writes where Oh My Pi reads them. */
export const SKILLS_DIRECTORY = ".agents/skills";

/** Every skills folder Oh My Pi reads under the project root. */
export const READ_SKILL_DIRECTORIES: readonly string[] = [".claude/skills", ".agents/skills", ".agent/skills", ".omp/skills"];

/**
 * The contributors that add the skill targets of Claude Code and Codex. This contributor runs
 * after them, so their skill targets are already in the config when it decides whether Oh My Pi
 * needs its own; naming one that is not loaded is harmless. A skill target any other contributor
 * adds later is still seen: the builder runs this contributor again when the list it read changes.
 */
export const RUNS_AFTER: readonly string[] = ["claude-code/targets", "codex/targets"];

/** The config key the editor applies. */
const EDITOR_EDITS_KEY = ["editor", "edits"];

/** The config variable a path under the project root starts with. */
const PROJECT_ROOT_PREFIX = "${projectRoot}/";

/**
 * A skill target's directory as a `/`-separated path under the project root, or `undefined` for a
 * directory outside the project or under another variable.
 *
 * ```ts
 * projectDirectory(".claude/skills/", "/work/app");                 // -> ".claude/skills"
 * projectDirectory("${projectRoot}/.agents/skills", "/work/app");   // -> ".agents/skills"
 * projectDirectory("/work/app/.omp/skills", "/work/app");           // -> ".omp/skills"
 * projectDirectory("/elsewhere/skills", "/work/app");               // -> undefined
 * ```
 */
export function projectDirectory(directory: string, projectRoot: string | undefined): string | undefined {
    let relative = directory.trim().replace(/\\/g, "/");

    if (relative.startsWith(PROJECT_ROOT_PREFIX)) {
        relative = relative.slice(PROJECT_ROOT_PREFIX.length);
    } else if (path.isAbsolute(relative)) {
        if (projectRoot === undefined) {
            return undefined;
        }

        relative = path.relative(projectRoot, relative).replace(/\\/g, "/");

        if (relative.startsWith("..") || path.isAbsolute(relative)) {
            return undefined;
        }
    }

    relative = relative.replace(/^(\.\/)+/, "").replace(/\/+$/, "");

    return relative.includes("${") ? undefined : relative;
}

/**
 * Whether one of the skill directories is a folder Oh My Pi already reads skills from.
 *
 * ```ts
 * readsSkillsFrom([".claude/skills"], "/work/app");   // -> true
 * readsSkillsFrom(["tools/skills"], "/work/app");     // -> false
 * ```
 */
export function readsSkillsFrom(directories: readonly string[], projectRoot: string | undefined): boolean {
    return directories.some((directory) => {
        const relative = projectDirectory(directory, projectRoot);

        return relative !== undefined && READ_SKILL_DIRECTORIES.includes(relative);
    });
}

/**
 * Adds, when Oh My Pi is on: the harness; the defaults `tools.ohmypi.command: "omp"` and
 * `launch.ohmypi: { tool: "ohmypi" }` (the project's files apply later, so they win); the memory
 * target and its `.gitignore` line, unless the `memories` option is `false`; and the skill target
 * `.agents/skills`, only when no skill target already writes to a folder Oh My Pi reads. Adds
 * nothing while Oh My Pi is off.
 */
export function contributeTargets(config: ConfigBuilder): void {
    if (!isToolOn(config, HARNESS_ID)) {
        return;
    }

    const options = config.options<OhMyPiPluginOptions>() ?? {};

    config.addEntity("harness", ohMyPiHarness);
    config.atPath(["tools", HARNESS_ID, "command"]).set(DEFAULT_COMMAND);
    config.atPath(["launch", HARNESS_ID, "tool"]).set(HARNESS_ID);

    const existing = config.entities("skill-target").map((target) => target.directory);

    if (!readsSkillsFrom(existing, config.project?.root)) {
        const skills: OhMyPiSkillTarget = {
            id: TARGET_ID,
            harness: HARNESS_ID,
            directory: SKILLS_DIRECTORY,
            description: "Oh My Pi reads skills from .agents/skills; written only when no other tool writes skills where Oh My Pi reads them.",
        };

        config.addEntity("skill-target", skills);
    }

    if (options.memories === false) {
        return;
    }

    const memories: OhMyPiMemoryTarget = {
        id: TARGET_ID,
        harness: HARNESS_ID,
        outputPath: MEMORIES_OUTPUT_PATH,
        backupExisting: true,
        frontmatter: { ...MEMORIES_FRONTMATTER },
    };

    config.addEntity("memory-target", memories);

    // Only when the editor is loaded, as for Codex's memories file.
    if (config.entity("config-key", "editor") !== undefined) {
        config.atPath(EDITOR_EDITS_KEY).append({ file: ".gitignore", ensureLine: { line: IGNORE_LINE } });
    }
}

/** The contributor. */
export const targetsContributor: ContributorDefinition = {
    id: TARGETS_CONTRIBUTOR,
    after: RUNS_AFTER,
    contribute: contributeTargets,
};
