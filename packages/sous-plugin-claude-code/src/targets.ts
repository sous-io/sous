/**
 * The `claude-code/targets` contributor: while Claude Code is on (it is by default;
 * `tools.claude-code.enabled: false` turns it off), the harness, its launch defaults, the skill
 * target, the memory target and the pointer file. They come from a contributor, not from
 * `register`, because whether Claude Code is on, and this plugin's options (a different skills
 * directory, a different memories file, memories off), are part of the config.
 */

import type { ConfigBuilder, ContributorDefinition } from "@sous-io/sous-plugin-api";
import { isToolOn } from "@sous-io/sous-plugin-harnesses";
import type { MemoryTargetEntity } from "@sous-io/sous-plugin-memories/types";
import type { SkillTargetEntity } from "@sous-io/sous-plugin-skills/types";
import { claudeHarness, DEFAULT_COMMAND, HARNESS_ID } from "./harness.js";
import type { ClaudeCodePluginOptions } from "./types.js";

/** The contributor's id. */
export const TARGETS_CONTRIBUTOR = "claude-code/targets";

/** The id of both targets. */
export const TARGET_ID = "claude-code";

/** Where Claude Code reads skills from, under the project root. */
export const SKILLS_DIRECTORY = ".claude/skills";

/**
 * Where the memories file goes by default: a rules file, which Claude Code loads beside any
 * `CLAUDE.md` the project has, so sous never writes over the project's own instructions.
 */
export const MEMORIES_OUTPUT_PATH = "${projectRoot}/.claude/rules/SOUS-MEMORIES.md";

/** The file Claude Code reads in every directory it works in, which a pointer file is made of. */
export const POINTER_FILE = "CLAUDE.md";

/**
 * While Claude Code is on: adds the harness; the defaults `tools.claude-code.command: "claude"` and
 * `launch.claude-code: { tool: "claude-code" }` (the project's files apply later, so they win); the
 * skill target; the memory target unless the plugin's `memories` option is `false`; and the
 * `CLAUDE.md` pointer file every folder sous creates gets. While it is off, adds nothing.
 *
 * ```ts
 * // plugins.options."@sous-io/sous-plugin-claude-code": { memoriesOutputPath: "${projectRoot}/CLAUDE.md" }
 * // -> memory-target { id: "claude-code", harness: "claude-code", outputPath: "${projectRoot}/CLAUDE.md", backupExisting: true }
 * ```
 */
export function contributeTargets(config: ConfigBuilder): void {
    if (!isToolOn(config, HARNESS_ID)) {
        return;
    }

    config.addEntity("harness", claudeHarness);
    config.atPath(["tools", HARNESS_ID, "command"]).set(DEFAULT_COMMAND);
    config.atPath(["launch", HARNESS_ID, "tool"]).set(HARNESS_ID);

    const options = config.options<ClaudeCodePluginOptions>() ?? {};
    const skills: SkillTargetEntity = {
        id: TARGET_ID,
        harness: HARNESS_ID,
        directory: options.skillsDirectory ?? SKILLS_DIRECTORY,
        description: "Claude Code reads skills from .claude/skills.",
    };

    config.addEntity("skill-target", skills);

    // Claude Code reads CLAUDE.md in every directory it works in, so each folder sous creates gets one
    // pointing at the folder's README.
    config.addEntity("pointer-file", { id: TARGET_ID, fileName: POINTER_FILE });

    if (options.memories !== false) {
        const memories: MemoryTargetEntity = {
            id: TARGET_ID,
            harness: HARNESS_ID,
            outputPath: options.memoriesOutputPath ?? MEMORIES_OUTPUT_PATH,
            backupExisting: true,
        };

        config.addEntity("memory-target", memories);
    }
}

/**
 * A directory from this plugin's options as an output directory: absolute and variable paths as
 * written, anything else under `${projectRoot}`, with no trailing slash.
 *
 * ```ts
 * outputDirectory(".claude/skills");   // -> "${projectRoot}/.claude/skills"
 * outputDirectory("/abs/skills/");     // -> "/abs/skills"
 * ```
 */
export function outputDirectory(directory: string): string {
    const trimmed = directory.trim().replace(/\/+$/, "");

    if (trimmed.startsWith("${") || trimmed.startsWith("/") || /^[A-Za-z]:[\\/]/.test(trimmed)) {
        return trimmed;
    }

    return `\${projectRoot}/${trimmed.replace(/^\.\/+/, "")}`;
}

/** The contributor. */
export const targetsContributor: ContributorDefinition = {
    id: TARGETS_CONTRIBUTOR,
    contribute: contributeTargets,
};
