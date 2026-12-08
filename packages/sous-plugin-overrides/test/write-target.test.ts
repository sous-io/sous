/**
 * Writing overrides: where each scope writes, the entry sous adds to `global.config.jsonc` (and
 * only once, keeping the user's text), the fallback for a project with no name, and `sous
 * doctor`'s check for entries no project matches any more.
 */

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseDocument } from "@sous-io/sous-lib-documents";
import type { DoctorCheckEntity } from "@sous-io/sous-plugin-doctor";
import { chosenOverrideScope, overrideScopeFlags, type OverrideWriteScope } from "../src/types.js";
import { nameAsFolder, pathAsFolders } from "../src/write-target.js";
import { makeEngine, makeMachine, type TestMachine } from "./helpers.js";

let machine: TestMachine;

beforeEach(() => {
    machine = makeMachine();
});

afterEach(() => {
    machine.cleanup();
});

/** The overrides service of a project's built config. */
async function overridesOf(project: ReturnType<TestMachine["project"]>) {
    const { engine, reporter } = makeEngine(project, machine.env);
    const config = await engine.buildConfig();

    return { engine, reporter, config, overrides: config.services.get("overrides") };
}

/** `global.config.jsonc` as data. */
function globalData(): Record<string, any> {
    return parseDocument(fs.readFileSync(path.join(machine.sousHome, "global.config.jsonc"), "utf8"), "jsonc").value() as Record<string, any>;
}

describe("chosenOverrideScope()", () => {
    /**
     * chosenOverrideScope should return the one flag given, or the fallback when none is.
     *
     * chosenOverrideScope({ forMe: true }, "everyone", "x");   // -> "me"
     * chosenOverrideScope({}, "everyone", "x");                // -> "everyone"
     */
    it("should return the flag given, or the fallback", () => {
        expect(chosenOverrideScope({ forMe: true }, "everyone", "x")).toBe("me");
        expect(chosenOverrideScope({ forThisCheckout: true }, "me", "x")).toBe("this-checkout");
        expect(chosenOverrideScope({}, "everyone", "x")).toBe("everyone");
        expect(chosenOverrideScope({ forMe: false }, undefined, "x")).toBeUndefined();
    });

    /**
     * chosenOverrideScope should refuse two flags, naming both.
     *
     * chosenOverrideScope({ forMe: true, forEveryone: true }, "everyone", "x");
     * // throws: --for-everyone and --for-me cannot be used together ...
     */
    it("should refuse two flags at once, naming both", () => {
        expect(() => chosenOverrideScope({ forMe: true, forEveryone: true }, "everyone", "config.set")).toThrow(/input to "config.set"/);

        try {
            chosenOverrideScope({ forMe: true, forEveryone: true }, "everyone", "config.set");
        } catch (error) {
            expect((error as { details: string[] }).details[0]).toContain("--for-everyone and --for-me cannot be used together");
        }
    });
});

describe("overrideScopeFlags()", () => {
    /**
     * overrideScopeFlags should declare the four flags, the default's help saying so.
     *
     * overrideScopeFlags("me").forMe.description;   // -> "... (the default)"
     */
    it("should name the default in its flag's help", () => {
        const flags = overrideScopeFlags("me");

        expect(Object.keys(flags)).toEqual(["forEveryone", "forMe", "forMeEverywhere", "forThisCheckout"]);
        expect(flags.forMe.description).toMatch(/\(the default\)$/);
        expect(flags.forEveryone.description).not.toContain("default");
    });
});

describe("folder names", () => {
    /**
     * pathAsFolders should drop the root; nameAsFolder should make a name one safe folder name.
     *
     * pathAsFolders("/home/ada/sous");   // -> "home/ada/sous"
     * nameAsFolder("acme/web app");      // -> "acme-web-app"
     */
    it("should turn paths and names into folder names", () => {
        expect(pathAsFolders("/home/ada/sous")).toBe("home/ada/sous");
        expect(nameAsFolder("acme/web app")).toBe("acme-web-app");
        expect(nameAsFolder("..")).toBe("-");
    });
});

describe("the overrides service's write targets", () => {
    /**
     * Each scope writes to its own folder under $SOUS_HOME/overrides, applying to what it names.
     *
     * writeTarget("me")              // -> overrides/projects/Shop, { type: "name", target: "Shop" }
     * writeTarget("me-everywhere")   // -> overrides/everywhere, { type: "path", target: "**" }
     * writeTarget("this-checkout")   // -> overrides/paths/<root>, includeWorktrees: false
     */
    it("should place each scope in its own folder", async () => {
        const project = machine.project("work/shop", { "sous.config.json": JSON.stringify({ name: "Shop" }) });
        const { overrides } = await overridesOf(project);
        const root = path.join(machine.sousHome, "overrides");
        const targets = Object.fromEntries((["me", "me-everywhere", "this-checkout"] as OverrideWriteScope[]).map((scope) => [scope, overrides.writeTarget(scope)]));

        expect(targets.me).toMatchObject({ folder: path.join(root, "projects/Shop"), applyTo: { type: "name", target: "Shop" }, envFile: path.join(root, "projects/Shop/.env") });
        expect(targets.me!.notice).toBeUndefined();
        expect(targets["me-everywhere"]).toMatchObject({ folder: path.join(root, "everywhere"), applyTo: { type: "path", target: "**" } });
        expect(targets["this-checkout"]).toMatchObject({
            folder: path.join(root, "paths", pathAsFolders(project.root)),
            applyTo: { type: "path", target: project.root, includeWorktrees: false },
        });
    });

    /**
     * A project with no name falls back to its main checkout path, worktrees included, and the
     * target says so in a sentence.
     *
     * writeTarget("me").notice
     * // -> "This project has no name, so the override applies to <main checkout> and its worktrees."
     */
    it("should fall back to the main checkout for a project with no name", async () => {
        machine.project("src/app");
        const worktree = machine.worktree("src/app", "trees/feature");
        const { overrides } = await overridesOf(worktree);
        const target = overrides.writeTarget("me");
        const main = path.join(machine.root, "src/app");

        expect(target.notice).toBe(`This project has no name, so the override applies to ${main} and its worktrees.`);
        expect(target.applyTo).toEqual({ type: "path", target: main, includeWorktrees: true });
        expect(target.folder).toBe(path.join(machine.sousHome, "overrides/paths", pathAsFolders(main), "with-worktrees"));
    });

    /**
     * A write through the target's managed files lists the folder in global.config.jsonc once,
     * marked as sous's, and keeps what the user wrote there; the next build applies it.
     *
     * global.config.jsonc before: // mine \n { "theme": "dark" }
     * managed.set("540-tools.jsonc", "colors.accent", "blue") twice
     * // -> one configOverrides entry { load: "~/.sous/overrides/projects/Shop/conf.d/*", applyTo: { type: "name", target: "Shop" }, managedBy: "sous" }
     */
    it("should list the folder once in global.config.jsonc, keeping the user's text, and apply it", async () => {
        const project = machine.project("work/shop", { "sous.config.json": JSON.stringify({ name: "Shop" }) });
        const globalFile = machine.write(path.join(machine.sousHome, "global.config.jsonc"), '// mine\n{ "theme": "dark" }\n');
        const { overrides } = await overridesOf(project);
        const target = overrides.writeTarget("me");

        await target.managed.set("540-tools.jsonc", "colors.accent", "blue", { dryRun: true });
        expect(fs.readFileSync(globalFile, "utf8")).toBe('// mine\n{ "theme": "dark" }\n');

        await target.managed.set("540-tools.jsonc", "colors.accent", "blue");
        await target.managed.set("540-tools.jsonc", "colors.accent", "green");

        const text = fs.readFileSync(globalFile, "utf8");

        expect(text.startsWith("// mine\n")).toBe(true);
        expect(globalData().theme).toBe("dark");
        expect(globalData().configOverrides).toEqual([{ load: "~/.sous/overrides/projects/Shop/conf.d/*", applyTo: { type: "name", target: "Shop" }, managedBy: "sous" }]);

        const rebuilt = await overridesOf(project);

        expect((rebuilt.config.value() as Record<string, any>).colors.accent).toBe("green");
    });

    /**
     * An env entry is added on its own, loading the folder's .env.
     *
     * target.ensureEntry("env")   // -> envOverrides: [{ load: "~/.sous/overrides/everywhere/.env", ... }]
     */
    it("should add the env entry for the folder's .env", async () => {
        const project = machine.project("work/shop");
        const { overrides } = await overridesOf(project);
        const target = overrides.writeTarget("me-everywhere");

        expect(await target.ensureEntry("env", { dryRun: true })).toBe(true);
        expect(fs.existsSync(path.join(machine.sousHome, "global.config.jsonc"))).toBe(false);
        expect(await target.ensureEntry("env")).toBe(true);
        expect(await target.ensureEntry("env")).toBe(false);
        expect(globalData().envOverrides).toEqual([{ load: "~/.sous/overrides/everywhere/.env", applyTo: { type: "path", target: "**" }, managedBy: "sous" }]);
    });

    /**
     * Two names that make the same folder name get folders of their own.
     *
     * "acme web" -> projects/acme-web; "acme-web" -> projects/acme-web-2
     */
    it("should give two names with the same folder name their own folders", async () => {
        const first = machine.project("a", { "sous.config.json": JSON.stringify({ name: "acme web" }) });
        const second = machine.project("b", { "sous.config.json": JSON.stringify({ name: "acme-web" }) });

        await (await overridesOf(first)).overrides.writeTarget("me").ensureEntry("config");

        const target = (await overridesOf(second)).overrides.writeTarget("me");

        expect(target.folder).toBe(path.join(machine.sousHome, "overrides/projects/acme-web-2"));
    });
});

describe("sous doctor's override check", () => {
    /**
     * An entry sous wrote for a project that was renamed since matches no project: the check
     * warns and its fix removes that entry alone, keeping the user's own entries.
     *
     * entry for name "Shop"; the project is now "Store" -> warning, fix removes it
     */
    it("should find and remove entries no project matches any more", async () => {
        const project = machine.project("work/shop", { "sous.config.json": JSON.stringify({ name: "Shop" }) });

        await (await overridesOf(project)).overrides.writeTarget("me").ensureEntry("config");

        const globalFile = path.join(machine.sousHome, "global.config.jsonc");
        const data = globalData();

        data.configOverrides.unshift({ load: "~/mine/*", applyTo: { type: "name", target: "Gone" } });
        fs.writeFileSync(globalFile, JSON.stringify(data, null, 4));

        const other = machine.project("work/other", { "sous.config.json": JSON.stringify({ name: "Other" }) });

        expect((await overridesOf(other)).overrides.staleEntries()).toEqual([]);

        fs.writeFileSync(path.join(project.sousDir, "sous.config.json"), JSON.stringify({ name: "Store" }));

        const { engine, config } = await overridesOf(other);
        const check = config.entities.list("doctor-check").find((entry) => entry.id === "overrides") as DoctorCheckEntity;
        const outputs = await engine.submit({ intent: "doctor", input: { only: ["overrides"], dryRun: true } });
        const report = (outputs.toPlain() as { checks: Array<{ found: { status: string; details?: string[] } }> }).checks[0]!;

        expect(check).toBeDefined();
        expect(report.found.status).toBe("warning");
        expect(report.found.details).toEqual(["configOverrides[1] loads ~/.sous/overrides/projects/Shop/conf.d/*, for the project name Shop"]);

        await engine.submit({ intent: "doctor", input: { only: ["overrides"], yes: true } });

        expect(globalData().configOverrides).toEqual([{ load: "~/mine/*", applyTo: { type: "name", target: "Gone" } }]);
    });
});
