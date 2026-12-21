/**
 * What the project's own config requires of the Sous running it: the `requires` key, and the
 * `config-files.requirements` contributor that checks it, with the config's `version`, while the
 * config is built. The contributor responds to the values the config files set, after every other
 * contributor in the same pass, so an unmet requirement is reported before validation and before
 * any recipe is read, whatever else is wrong with the config.
 *
 * ```yaml
 * # .sous/sous.config.yaml
 * requires:
 *   sous: ">=1.9.0"
 *   plugins:
 *     "@acme/sous-plugin-lint": "^2.0.0"
 * ```
 *
 * `requires.plugins` is checked where it matters, before `sous build` and `sous update` write
 * anything (sous-plugin-recipes), from the finished config.
 */

import {
    type ConfigBuilder,
    type ContributorDefinition,
    NeedsNewerSousError,
    skipsSousVersionChecks,
    SousRequirementError,
    sousRequirementChoices,
} from "@sous-io/sous-plugin-api";
import { exceedsRequirement, readRequirementRange, requirementsSchema, satisfiesRequirement } from "@sous-io/sous-plugin-formats";

/** The contributor's id. */
export const REQUIREMENTS_CONTRIBUTOR = "config-files.requirements";

/** The config key that states what the project requires. */
export const REQUIRES_KEY = "requires";

/** The newest version of the project config's format this Sous reads (the `version` key). */
export const CONFIG_FORMAT_VERSION = 1;

/** The project config format's name, as `NeedsNewerSousError` names it. */
export const CONFIG_FORMAT_NAME = "Project Config";

/** The `requires` config key: the Sous versions and the npm Sous plugins the project needs. */
export const requiresConfigKey = {
    id: REQUIRES_KEY,
    description:
        "What this project requires: `sous`, a semantic version range the running Sous must be in, and `plugins`, npm Sous plugins by package name, each with a range.",
    schema: requirementsSchema,
};

/**
 * The `config-files.requirements` contributor. It sets nothing; it stops the build when the
 * config's `version` is newer than this Sous reads, or when `requires.sous` excludes the running
 * Sous (unless `--skip-sous-version-checks` is on).
 *
 * @param running - The running Sous's version.
 */
export function requirementsContributor(running: () => string): ContributorDefinition {
    return {
        id: REQUIREMENTS_CONTRIBUTOR,
        // After every file, so it sees the value the last of them set.
        after: ["*"],
        contribute(config) {
            checkConfigFormat(config, running());

            if (!skipsSousVersionChecks(config)) {
                checkSousRequirement(config, running());
            }
        },
    };
}

/**
 * Throws `NeedsNewerSousError` when the config's `version` is a number past
 * {@link CONFIG_FORMAT_VERSION}. Any other value is left to validation.
 */
export function checkConfigFormat(config: ConfigBuilder, running: string): void {
    const version = config.atPath("version").get();

    if (typeof version !== "number" || version <= CONFIG_FORMAT_VERSION) {
        return;
    }

    throw new NeedsNewerSousError({ file: config.setBy("version") ?? "the project config", format: CONFIG_FORMAT_NAME, found: version, newest: CONFIG_FORMAT_VERSION, running });
}

/**
 * Throws `SousRequirementError` when `requires.sous` is a range the running Sous is outside. A value
 * that is not a range is left to validation, which names the problem.
 *
 * ```text
 * This project requires Sous >=1.9.0, via .sous/sous.config.yaml. Your current version of Sous (1.8.3) does not meet the requirement.
 *   Before Sous can run commands for this project, you must do one of the following:
 *
 *     1. Update Sous to >=1.9.0 using the `sous upgrade` command (recommended)
 *     2. Disable Sous version dependency checks by adding `--skip-sous-version-checks`
 *     3. Change or remove `requires.sous` in .sous/sous.config.yaml
 * ```
 */
export function checkSousRequirement(config: ConfigBuilder, running: string): void {
    const stated = config.atPath([REQUIRES_KEY, "sous"]).get();
    const range = typeof stated === "string" ? readRequirementRange(stated) : undefined;

    if (range === undefined || satisfiesRequirement(running, range)) {
        return;
    }

    const file = config.setBy([REQUIRES_KEY, "sous"]) ?? "the project config";

    throw new SousRequirementError(
        `This project requires Sous ${range}, via ${file}. Your current version of Sous (${running}) does not meet the requirement.`,
        { subject: file, range, running },
        {
            details: sousRequirementChoices({
                range,
                runningIsNewer: exceedsRequirement(running, range),
                blocked: "run commands for this project",
                otherwise: `Change or remove \`requires.sous\` in ${file}`,
            }),
        },
    );
}
