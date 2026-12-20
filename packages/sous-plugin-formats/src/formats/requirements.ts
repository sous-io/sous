/**
 * What a file requires to be used: a range of Sous versions, and npm plugins each with a range.
 * One schema, `requirementsSchema`, is the `requires` block of every format that states
 * requirements (the recipe manifest today), and one function, `unmetRequirements`, says what the
 * running Sous and the loaded plugins do not meet.
 *
 * ```yaml
 * requires:
 *   sous: 1.8.0                      # read as ">=1.8.0"
 *   plugins:
 *     sous-plugin-claude-code: ^1.0.0
 * ```
 */

import { z } from "zod";
import semver from "semver";
import { formatObject } from "./common.js";

/**
 * Reads a version range as a requirement states it, or `undefined` when it is not one. A range is
 * an npm semantic version range; a bare version means "this version or newer", so `1.2.0` reads as
 * `>=1.2.0`, which is how it is stored and shown. Surrounding spaces are ignored.
 *
 * ```ts
 * readRequirementRange("1.2.0");    // -> ">=1.2.0"
 * readRequirementRange("^1.2.0");   // -> "^1.2.0"
 * readRequirementRange("soon");     // -> undefined
 * ```
 */
export function readRequirementRange(text: string): string | undefined {
  const trimmed = text.trim();
  if (trimmed.length === 0) return undefined;
  if (semver.valid(trimmed) !== null) return `>=${trimmed}`;
  return semver.validRange(trimmed) === null ? undefined : trimmed;
}

/**
 * Whether a version is inside a range. Prerelease versions count, as they do where the engine
 * checks the plugins a plugin depends on, so `1.8.0-beta.1` meets `>=1.7.0`.
 */
export function satisfiesRequirement(version: string, range: string): boolean {
  return semver.satisfies(version, range, { includePrerelease: true });
}

/** A version range a requirement states, stored in its read form (`readRequirementRange`). */
export const requirementRangeSchema = z.string().transform((text, ctx) => {
  const range = readRequirementRange(text);
  if (range !== undefined) return range;
  ctx.addIssue({
    code: "custom",
    message: "must be a version, such as '1.8.0' (read as that version or newer), or a semantic version range, such as '^1.8.0'",
  });
  return z.NEVER;
});

/** The `requires` block: the Sous versions and the npm plugins a file needs. */
export const requirementsSchema = formatObject({
  /** The Sous versions the file can be used with. */
  sous: requirementRangeSchema.optional(),
  /** npm plugins, by package name, each with the versions the file can be used with. */
  plugins: z.record(z.string().min(1, "a plugin name must not be empty"), requirementRangeSchema).optional(),
});

/** A validated `requires` block. */
export type Requirements = z.infer<typeof requirementsSchema>;

/** One requirement that what is running does not meet. */
export type UnmetRequirement =
  | {
      readonly kind: "sous";
      /** The range required. */
      readonly range: string;
      /** The running Sous's version. */
      readonly running: string;
    }
  | {
      readonly kind: "plugin";
      readonly plugin: string;
      /** The range required. */
      readonly range: string;
      /** The version loaded, when one is, outside the range; absent when the plugin is not loaded. */
      readonly installed?: string;
    };

/** What is running, as `unmetRequirements` compares requirements with it. */
export interface RunningSoftware {
  /** The running Sous's version. */
  readonly sous: string;
  /** Every loaded plugin; one that declares no version meets any range. */
  readonly plugins: ReadonlyArray<{ readonly name: string; readonly version: string | undefined }>;
}

/**
 * The requirements that what is running does not meet, Sous first, then each plugin in the order
 * the requirements list them; `[]` when every one is met.
 *
 * ```ts
 * unmetRequirements({ sous: ">=1.8.0", plugins: { x: "^2.0.0" } }, { sous: "1.7.0", plugins: [{ name: "x", version: "1.0.0" }] });
 * // -> [{ kind: "sous", range: ">=1.8.0", running: "1.7.0" }, { kind: "plugin", plugin: "x", range: "^2.0.0", installed: "1.0.0" }]
 * ```
 */
export function unmetRequirements(requirements: Requirements, running: RunningSoftware): UnmetRequirement[] {
  const unmet: UnmetRequirement[] = [];

  if (requirements.sous !== undefined && !satisfiesRequirement(running.sous, requirements.sous)) {
    unmet.push({ kind: "sous", range: requirements.sous, running: running.sous });
  }

  for (const [plugin, range] of Object.entries(requirements.plugins ?? {})) {
    const found = running.plugins.find((entry) => entry.name === plugin);
    const version = found?.version;

    if (found !== undefined && (version === undefined || satisfiesRequirement(version, range))) continue;

    unmet.push({ kind: "plugin", plugin, range, ...(found === undefined || version === undefined ? {} : { installed: version }) });
  }

  return unmet;
}
