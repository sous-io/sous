// Replaced by sous-plugin-api's indicatesEnabled when the branches merge.

/** The words read as on, lowercase. */
const ON = new Set(["true", "t", "yes", "y", "on", "1", "enable", "enabled"]);

/** The words read as off, lowercase. */
const OFF = new Set(["false", "f", "no", "n", "off", "0", "disable", "disabled"]);

/** Every spelling accepted, as an error lists them. */
export const ACCEPTED_BOOLEAN_SPELLINGS = "true or false, t or f, yes or no, y or n, on or off, 1 or 0, enable or disable, enabled or disabled";

/**
 * Whether a value says "on": the common spellings of a boolean, case-insensitive and trimmed, the
 * numbers 1 and 0, and booleans as they are. Anything else gives `defaultValue`.
 *
 * ```ts
 * indicatesEnabled("Yes");          // true
 * indicatesEnabled(" off ");        // false
 * indicatesEnabled("maybe");        // undefined
 * indicatesEnabled("maybe", false); // false
 * ```
 */
export function indicatesEnabled(value: string | number | boolean, defaultValue: boolean | null | undefined = undefined): boolean | null | undefined {
    if (typeof value === "boolean") {
        return value;
    }

    if (typeof value === "number") {
        return value === 1 ? true : value === 0 ? false : defaultValue;
    }

    const word = value.trim().toLowerCase();

    return ON.has(word) ? true : OFF.has(word) ? false : defaultValue;
}
