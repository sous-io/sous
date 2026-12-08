/**
 * The names sous-plugin-overrides uses, and the ids of the contributors that apply config override
 * files. Other plugins import these from the package root.
 */

/** The machine-wide file that lists the overrides, inside `$SOUS_HOME`. */
export const GLOBAL_CONFIG_FILE_NAME = "global.config.jsonc";

/** The folder inside `$SOUS_HOME` that holds the override files sous writes itself. */
export const OVERRIDES_DIR_NAME = "overrides";

/** The prefix of every contributor that applies a config override file. */
export const OVERRIDE_CONTRIBUTOR_PREFIX = "overrides/";

/** A wildcard naming every contributor that applies a config override file, for `before` and `after`. */
export const OVERRIDE_CONTRIBUTORS = `${OVERRIDE_CONTRIBUTOR_PREFIX}*`;

/** The value of `managedBy` on an entry sous wrote into `global.config.jsonc`; sous edits only those. */
export const MANAGED_BY_SOUS = "sous";

/**
 * Whether a contributor applies a config override file, by its id.
 *
 * ```ts
 * isOverrideContributor("overrides//home/ada/.sous/overrides/everywhere/conf.d/540-tools.jsonc"); // true
 * isOverrideContributor("confd/540-tools.jsonc");                                                // false
 * ```
 */
export function isOverrideContributor(id: string): boolean {
    return id.startsWith(OVERRIDE_CONTRIBUTOR_PREFIX);
}

/**
 * The id of the contributor that applies one config override file.
 *
 * ```ts
 * overrideContributorId("/home/ada/work/sous-extra.config.jsonc");
 * // "overrides//home/ada/work/sous-extra.config.jsonc"
 * ```
 */
export function overrideContributorId(file: string): string {
    return `${OVERRIDE_CONTRIBUTOR_PREFIX}${file}`;
}

/**
 * The file a config override contributor applies, or `undefined` for any other contributor.
 *
 * ```ts
 * overrideFileOf("overrides//home/ada/work/sous-extra.config.jsonc"); // "/home/ada/work/sous-extra.config.jsonc"
 * overrideFileOf("config-files.main");                                // undefined
 * ```
 */
export function overrideFileOf(contributorId: string): string | undefined {
    return isOverrideContributor(contributorId) ? contributorId.slice(OVERRIDE_CONTRIBUTOR_PREFIX.length) : undefined;
}
