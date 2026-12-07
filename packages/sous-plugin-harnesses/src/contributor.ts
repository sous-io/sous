/**
 * The `harnesses.tools` contributor: adds a `harness` entity, and the launch config
 * `launch.<id>: { tool: "<id>" }`, for each tool written under `tools` that no plugin knows, so
 * such a tool launches with no plugin at all. A tool set to `enabled: false` gets neither.
 */

import type { ConfigBuilder, ContributorDefinition } from "@sous-io/sous-plugin-api";
import { LAUNCH_KEY, TOOLS_KEY } from "./settings.js";
import { toolHarness } from "./tool.js";
import { isToolOn } from "./types.js";

/** The contributor's id. */
export const TOOLS_CONTRIBUTOR = "harnesses.tools";

/**
 * Adds the missing entities and launch configs. Reading each entity records it, so a harness added
 * later re-runs this. A tool a plugin knows (it has a `tool` entity) is left to that plugin, which
 * adds its harness only while the tool is on.
 */
export function contributeToolHarnesses(config: ConfigBuilder): void {
    const tools = config.atPath(TOOLS_KEY).get();

    if (!tools || typeof tools !== "object" || Array.isArray(tools)) {
        return;
    }

    for (const id of Object.keys(tools)) {
        if (config.entity("tool", id) !== undefined || config.entity("harness", id) !== undefined || !isToolOn(config, id)) {
            continue;
        }

        config.addEntity("harness", toolHarness(id));

        // The project's own launch config for this name, when it has one, names the tool itself.
        if (config.atPath([LAUNCH_KEY, id, "tool"]).get() === undefined) {
            config.atPath([LAUNCH_KEY, id, "tool"]).set(id);
        }
    }
}

/** The contributor. It runs after other plugins, which add their harnesses first. */
export const toolsContributor: ContributorDefinition = {
    id: TOOLS_CONTRIBUTOR,
    after: ["*"],
    contribute: contributeToolHarnesses,
};
