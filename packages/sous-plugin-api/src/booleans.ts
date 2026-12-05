/**
 * Reading a boolean from text: one function, used everywhere sous reads a yes-or-no value from a
 * flag, a prompt answer, a variable answer, an environment variable or a template option.
 */

/** The words read as `true`, lowercase. */
const ENABLED_WORDS: ReadonlySet<string> = new Set(["true", "t", "yes", "y", "on", "1", "enable", "enabled"]);

/** The words read as `false`, lowercase. */
const DISABLED_WORDS: ReadonlySet<string> = new Set(["false", "f", "no", "n", "off", "0", "disable", "disabled"]);

/**
 * Every spelling `indicatesEnabled` accepts, as `true` and `false` pairs, for messages that list
 * them: `true/false, t/f, yes/no, y/n, on/off, 1/0, enable/disable, enabled/disabled`.
 */
export const BOOLEAN_SPELLINGS = "true/false, t/f, yes/no, y/n, on/off, 1/0, enable/disable, enabled/disabled";

/**
 * Whether a value says "on" or "off".
 *
 * A string is trimmed and read case-insensitively: `true`, `t`, `yes`, `y`, `on`, `1`, `enable` and
 * `enabled` are `true`; `false`, `f`, `no`, `n`, `off`, `0`, `disable` and `disabled` are `false`.
 * The numbers `1` and `0` are `true` and `false`, and a boolean is returned as it is. Anything else
 * (another word, another number, an empty string) returns `defaultValue`.
 *
 * A caller reading an environment variable checks for "not set" before calling it.
 *
 * ```ts
 * indicatesEnabled(" Yes ");        // -> true
 * indicatesEnabled("disabled");     // -> false
 * indicatesEnabled(0);              // -> false
 * indicatesEnabled("maybe");        // -> undefined
 * indicatesEnabled("maybe", true);  // -> true
 * ```
 *
 * @param value - The value to read.
 * @param defaultValue - What to return when the value is not one of the spellings above.
 * @returns `true`, `false`, or `defaultValue`.
 */
export function indicatesEnabled(
    value: string | number | boolean,
    defaultValue: boolean | null | undefined = undefined,
): boolean | null | undefined {
    if (typeof value === "boolean") {
        return value;
    }

    if (typeof value === "number") {
        return value === 1 ? true : value === 0 ? false : defaultValue;
    }

    if (typeof value !== "string") {
        return defaultValue;
    }

    const word = value.trim().toLowerCase();

    return ENABLED_WORDS.has(word) ? true : DISABLED_WORDS.has(word) ? false : defaultValue;
}

/**
 * Whether sous runs in continuous integration (CI): the `CI` environment variable is set, not
 * empty, and not an "off" spelling. A value `indicatesEnabled` does not recognize (a CI system's
 * name, say) still means CI. This is the one place sous decides it: no prompts, and a build moves
 * no pin because of always-pull.
 *
 * ```ts
 * inContinuousIntegration({ CI: "true" });   // -> true
 * inContinuousIntegration({ CI: "github" }); // -> true
 * inContinuousIntegration({ CI: "off" });    // -> false
 * inContinuousIntegration({});               // -> false
 * ```
 */
export function inContinuousIntegration(env: Readonly<Record<string, string | undefined>>): boolean {
    const ci = env["CI"];

    return ci !== undefined && ci.trim() !== "" && indicatesEnabled(ci, true) === true;
}
