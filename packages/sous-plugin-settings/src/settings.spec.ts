import { describe, expect, it } from "vitest";
import { IntentOutputs, type Context } from "@sous-io/sous-plugin-api";
import { changesFromWords, findSetting, isClearingWord, requireSetting, runGet, runSet, runUnset } from "./settings.js";
import type { SettingChangeRequest, SettingEntity, SettingShowRequest } from "./types.js";

/** A setting that records what it was asked, reading `on`/`off` and splitting `ref@value`. */
function fakeSetting(id: string, aliases: string[] = []): SettingEntity & { changes: SettingChangeRequest[]; shows: SettingShowRequest[] } {
    const changes: SettingChangeRequest[] = [];
    const shows: SettingShowRequest[] = [];

    return {
        id,
        aliases,
        description: `The ${id} setting.`,
        accepts: "on or off",
        changes,
        shows,
        parse: (written) => {
            if (written !== "on" && written !== "off") {
                throw new Error(`'${written}' is not on or off.`);
            }

            return written === "on";
        },
        splitRef: (word) => (word.includes("@") ? { ref: word.slice(0, word.lastIndexOf("@")), value: word.slice(word.lastIndexOf("@") + 1) } : undefined),
        change: async (request) => {
            changes.push(request);

            return IntentOutputs.of({ changed: true });
        },
        show: async (request) => {
            shows.push(request);

            return (request.refs ?? ["every/one"]).map((target) => ({ target, kind: "recipe", value: "on", data: true, from: "the default" }));
        },
    };
}

function contextWith(settings: SettingEntity[]): Context {
    return { entities: { list: () => settings } } as unknown as Context;
}

describe("findSetting()", () => {
    /**
     * findSetting should find a setting by its id or an alias, ignoring case.
     *
     * findSetting([range], "Max-Version"); // -> range
     */
    it("should find a setting by id or alias", () => {
        const range = fakeSetting("range", ["max-version"]);

        expect(findSetting([range], "RANGE")).toBe(range);
        expect(findSetting([range], "Max-Version")).toBe(range);
        expect(findSetting([range], "other")).toBeUndefined();
    });

    /**
     * requireSetting should name every setting there is when the word names none.
     *
     * requireSetting([range], "colour"); // throws "There is no setting called 'colour'."
     */
    it("should list the settings when none matches", () => {
        expect(() => requireSetting([fakeSetting("range", ["max-version"])], "colour")).toThrow("There is no setting called 'colour'.");

        try {
            requireSetting([fakeSetting("range", ["max-version"])], "colour");
        } catch (error) {
            expect((error as { details: string[] }).details).toEqual(["The settings are:", "  range (also max-version): The range setting."]);
        }
    });
});

describe("changesFromWords()", () => {
    /**
     * changesFromWords should give every ref before the last word the last word's value, read
     * the clearing words as undefined, and read `ref@value` words one by one.
     *
     * changesFromWords(setting, ["a", "b", "on"]);  // -> [{ ref: "a", value: true }, { ref: "b", value: true }]
     * changesFromWords(setting, ["a@on", "b@off"]); // -> [{ ref: "a", value: true }, { ref: "b", value: false }]
     */
    it("should read refs and a value, clearing words, and ref@value words", () => {
        const setting = fakeSetting("always-pull");

        expect(changesFromWords(setting, ["a", "b", "on"])).toEqual([
            { ref: "a", value: true },
            { ref: "b", value: true },
        ]);
        expect(changesFromWords(setting, ["a", "Inherit"])).toEqual([{ ref: "a", value: undefined }]);
        expect(changesFromWords(setting, ["a@on", "b@off"])).toEqual([
            { ref: "a", value: true },
            { ref: "b", value: false },
        ]);
        expect(isClearingWord(" NULL ")).toBe(true);
    });

    /**
     * changesFromWords should refuse a ref with no value, and pass on the setting's error for a
     * value it does not accept.
     *
     * changesFromWords(setting, ["a"]);          // throws "'sous set always-pull' needs at least one ref and a value, ..."
     * changesFromWords(setting, ["a", "maybe"]); // throws the setting's own error
     */
    it("should refuse a missing or unreadable value", () => {
        const setting = fakeSetting("always-pull");

        expect(() => changesFromWords(setting, ["a"])).toThrow("'sous set always-pull' needs at least one ref and a value, or a ref and a value written together as <ref>@<value>.");
        expect(() => changesFromWords(setting, ["a", "maybe"])).toThrow("'maybe' is not on or off.");
    });
});

describe("runSet() and runUnset()", () => {
    /**
     * runSet and runUnset should hand the setting the changes and the flags, `--all` with the
     * value alone, and refuse refs beside `--all`.
     *
     * runSet({ setting: "always-pull", refs: ["on"], all: true }, ctx); // change({ changes: [], all: { value: true }, scope: "everyone" })
     * runUnset({ setting: "always-pull", all: true, forMe: true }, ctx); // change({ changes: [], all: { value: undefined }, scope: "me" })
     */
    it("should hand the setting what to change, and where", async () => {
        const setting = fakeSetting("always-pull");
        const ctx = contextWith([setting]);

        await runSet({ setting: "always-pull", refs: ["workflow", "on"], dryRun: true }, ctx);
        await runSet({ setting: "always-pull", refs: ["off"], all: true, forMeEverywhere: true }, ctx);
        await runUnset({ setting: "always-pull", refs: ["workflow"], noBuild: true }, ctx);
        await runUnset({ setting: "always-pull", all: true, forMe: true }, ctx);

        expect(setting.changes).toEqual([
            { scope: "everyone", changes: [{ ref: "workflow", value: true }], dryRun: true },
            { scope: "me-everywhere", changes: [], all: { value: false } },
            { scope: "everyone", changes: [{ ref: "workflow", value: undefined }], noBuild: true },
            { scope: "me", changes: [], all: { value: undefined } },
        ]);
        await expect(runSet({ setting: "always-pull", refs: ["a", "on"], forMe: true, forThisCheckout: true }, ctx)).rejects.toThrow('The input to "set" is not valid.');
        await expect(runSet({ setting: "always-pull", refs: ["a", "on"], all: true }, ctx)).rejects.toThrow("With --all, 'sous set always-pull' takes the value alone, and no refs.");
        await expect(runUnset({ setting: "always-pull", refs: ["a"], all: true }, ctx)).rejects.toThrow("Name refs or pass --all, not both.");
        await expect(runUnset({ setting: "always-pull" }, ctx)).rejects.toThrow("'sous unset always-pull' needs at least one ref, or --all.");
    });
});

describe("runGet()", () => {
    /**
     * runGet should read its first word as a setting when one is called that, and otherwise as a
     * ref, asking every setting about it.
     *
     * runGet({ words: ["always-pull"] }, ctx);          // one setting, every target
     * runGet({ words: ["always-pull", "a/b"] }, ctx);   // one setting, the refs named
     * runGet({ words: ["a/b"] }, ctx);                  // every setting, for a/b
     */
    it("should answer in its three forms", async () => {
        const alwaysPull = fakeSetting("always-pull");
        const range = fakeSetting("range");
        const ctx = contextWith([alwaysPull, range]);

        expect((await runGet({ words: ["always-pull"] }, ctx)).toPlain()).toEqual({
            setting: "always-pull",
            values: [{ target: "every/one", kind: "recipe", value: "on", data: true, from: "the default", setting: "always-pull" }],
        });
        expect((await runGet({ words: ["always-pull", "a/b"] }, ctx)).toPlain().values.map((value) => value.target)).toEqual(["a/b"]);
        expect((await runGet({ words: ["a/b"] }, ctx)).toPlain().values.map((value) => value.setting)).toEqual(["always-pull", "range"]);
        await expect(runGet({ words: [] }, ctx)).rejects.toThrow("'sous get' needs a setting, a ref, or both.");
    });
});
