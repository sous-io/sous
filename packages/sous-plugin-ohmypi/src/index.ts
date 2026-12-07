/**
 * sous-plugin-ohmypi: Everything sous knows about Oh My Pi: its harness, its memories file
 * (`.agents/rules/SOUS-MEMORIES.md`) and, when no other tool writes skills where it reads them, its
 * skills folder. Off until a project sets `tools.ohmypi.enabled: true`.
 *
 * The contract other plugins code against is `./types.ts`.
 */

import { definePlugin, type PluginDefinition } from "@sous-io/sous-plugin-api";
import type {} from "@sous-io/sous-plugin-host/types";
import { HARNESS_ID, TOOL_NAME } from "./harness.js";
import { targetsContributor } from "./targets.js";
import "./types.js";
import packageJson from "../package.json" with { type: "json" };

/** The plugin's name. */
export const PLUGIN_NAME = "@sous-io/sous-plugin-ohmypi";

/** The plugin. */
export const ohMyPiPlugin: PluginDefinition = definePlugin({
    name: PLUGIN_NAME,
    version: packageJson.version,
    description:
        "Everything sous knows about Oh My Pi: its harness, its memories file (.agents/rules/SOUS-MEMORIES.md) and, when no other tool writes skills where it reads them, its skills folder. Off until a project sets tools.ohmypi.enabled to true.",
    dependsOn: {
        "@sous-io/sous-plugin-skills": `^${packageJson.version}`,
        "@sous-io/sous-plugin-memories": `^${packageJson.version}`,
        "@sous-io/sous-plugin-harnesses": `^${packageJson.version}`,
        "@sous-io/sous-plugin-host": `^${packageJson.version}`,
    },

    register(sous) {
        sous.entities.add("tool", { id: HARNESS_ID, name: TOOL_NAME, enabledByDefault: false });
        sous.config.contribute(targetsContributor);
    },
});

export default ohMyPiPlugin;

export type * from "./types.js";

export { DEFAULT_COMMAND, HARNESS_ID, ohMyPiHarness, TOOL_NAME } from "./harness.js";
export {
    contributeTargets,
    IGNORE_LINE,
    MEMORIES_FRONTMATTER,
    MEMORIES_OUTPUT_PATH,
    projectDirectory,
    READ_SKILL_DIRECTORIES,
    readsSkillsFrom,
    RUNS_AFTER,
    SKILLS_DIRECTORY,
    TARGET_ID,
    TARGETS_CONTRIBUTOR,
} from "./targets.js";
