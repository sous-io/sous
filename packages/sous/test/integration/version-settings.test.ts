/**
 * `sous set`, `sous get` and `sous unset` with the version settings (always-pull, range), and
 * always-pull carrying down to what a recipe brings in, end to end through the real CLI.
 *
 * Everything runs against a local fixture repository read through the `local` provider; newer
 * versions are published into it by the test itself, so nothing here touches the network.
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashDirectory } from "@sous-io/sous-plugin-formats";
import { makeTmpDir, type TmpDir } from "../utils/tmp.js";
import { buildFixtureRepo, gitIn, writeFixtureFile } from "../utils/fixture-repo.js";
import { binPath } from "../utils/sous-bin.js";

/** Per-test budget: every one of these boots the real CLI several times. */
const CLI_TIMEOUT = 120_000;

let tmp: TmpDir;
let sousHome: string;
let repo: string;
let project: string;

/** Runs `sous <args...>` through the real bin, from the project, with no terminal. */
function sous(...args: string[]): { status: number | null; output: string } {
    const env: NodeJS.ProcessEnv = { ...process.env, SOUS_HOME: sousHome };

    delete env.SOUS_CONFIG;
    delete env.SOUS_DIR;
    delete env.SOUS_CONFD;
    // A build in CI holds always-pull moves (ADR 0053); these tests build as a developer would, on every machine.
    delete env.CI;

    const result = spawnSync(process.execPath, [binPath, ...args], { cwd: project, encoding: "utf8", env });

    return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

function sousOk(...args: string[]): string {
    const result = sous(...args);

    expect(result.status, result.output).toBe(0);

    return result.output;
}

/** The versions the project's lockfile pins, by recipe. */
function locked(): Record<string, string> {
    const lock = JSON.parse(fs.readFileSync(path.join(project, ".sous", "sous.lock.json"), "utf8")) as { recipes: Record<string, { version: string }> };

    return Object.fromEntries(Object.entries(lock.recipes).map(([key, entry]) => [key, entry.version]));
}

/** Publishes a new version of a recipe into the fixture repository: manifest, a file, the index and a tag. */
async function publish(namespace: string, name: string, version: string): Promise<void> {
    const relative = `recipes/${namespace}/${name}`;
    const recipeDir = path.join(repo, relative);
    const manifestPath = path.join(recipeDir, "sous.recipe.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;

    manifest["version"] = version;
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    writeFixtureFile(path.join(recipeDir, "skills", name, "SKILL.md"), `# ${name}\n\nVersion ${version}.\n`);

    const indexPath = path.join(repo, "sous.index.json");
    const index = JSON.parse(fs.readFileSync(indexPath, "utf8")) as { recipes: Record<string, { versions: Record<string, unknown> }> };
    const key = `${namespace}/${name}`;

    index.recipes[key]!.versions[version] = { hash: await hashDirectory(recipeDir), tag: `${key}@${version}`, prerelease: false, releasedAt: "2026-02-01T00:00:00.000Z" };
    fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));
    gitIn(repo, "add", "-A");
    gitIn(repo, "commit", "--quiet", "-m", `Release ${key}@${version}`);
    gitIn(repo, "tag", `${key}@${version}`);
}

beforeAll(async () => {
    tmp = makeTmpDir("sous-version-settings-");
    sousHome = path.join(tmp.path, "sous-home");
    repo = path.join(tmp.path, "fixtures");
    project = path.join(tmp.path, "project");

    // house subscribes to member, which depends on support/lib; other stands alone.
    await buildFixtureRepo(repo, "fixtures", [
        { namespace: "omakase", name: "house", version: "1.0.0", subscribes: ["workflow/member@^1.0.0"], files: { "skills/house/SKILL.md": "# house\n" } },
        { namespace: "workflow", name: "member", version: "1.0.0", depends: ["support/lib@^1.0.0"], files: { "skills/member/SKILL.md": "# member\n" } },
        { namespace: "support", name: "lib", version: "1.0.0", files: { "skills/lib/SKILL.md": "# lib\n" } },
        { namespace: "workflow", name: "other", version: "1.0.0", files: { "skills/other/SKILL.md": "# other\n" } },
    ]);
    writeFixtureFile(
        path.join(project, ".sous", "sous.config.js"),
        [
            "export const config = {",
            '  name: "Version Settings Project",',
            '  repos: { "the-pantry": { enabled: false } }, subscriptions: { core: { enabled: false } },',
            "  store: { freshnessSeconds: 0 },",
            "};",
            "",
        ].join("\n"),
    );
    sousOk("repo", "add", repo, "--name", "fixtures", "--trust");
    sousOk("subscription", "add", "omakase/house", "--yes", "--no-build");
    sousOk("subscription", "add", "workflow/other", "--yes", "--no-build");
}, CLI_TIMEOUT * 2);

afterAll(() => {
    tmp.cleanup();
});

describe("sous set, sous get and sous unset", () => {
    /**
     * `sous set always-pull` writes the subscription entry of a recipe the project subscribes to,
     * and the `versions` entry of one it does not; `sous get` names where each value comes from.
     *
     * sous set always-pull omakase/house on;     // conf.d/510-subscriptions.jsonc
     * sous set always-pull support/lib off;      // conf.d/530-versions.jsonc
     * sous get always-pull workflow/member;      // "from 'omakase/house', which brings it in"
     */
    it(
        "should write where the project keeps each setting, and say where each value comes from",
        () => {
            sousOk("set", "always-pull", "omakase/house", "on", "--no-build");
            sousOk("set", "always-pull", "support/lib", "off", "--no-build");

            const subscriptions = fs.readFileSync(path.join(project, ".sous", "conf.d", "510-subscriptions.jsonc"), "utf8");
            const versions = fs.readFileSync(path.join(project, ".sous", "conf.d", "530-versions.jsonc"), "utf8");

            expect(subscriptions).toContain('"alwaysPull": true');
            // The fields written by `subscription add` are kept.
            expect(subscriptions).toContain('"addedBy": "user"');
            expect(versions).toContain('"support/lib"');
            expect(versions).toContain('"alwaysPull": false');

            const member = sousOk("get", "always-pull", "workflow/member");

            expect(member).toContain("always pulls");
            expect(member).toContain("'omakase/house', which brings it in");
            expect(sousOk("get", "support/lib")).toContain("the 'versions' entry for 'support/lib'");
        },
        CLI_TIMEOUT,
    );

    /**
     * A build moves what an always-pull recipe brings in, says why, keeps a recipe whose own
     * setting is off, and only reports an unrelated recipe.
     *
     * member, lib and other publish 1.1.0; sous build
     * // -> workflow/member moves "because 'omakase/house', which brings it in, is set to always pull"
     */
    it(
        "should carry always-pull down in a build, and name the setting behind each move",
        async () => {
            await publish("workflow", "member", "1.1.0");
            await publish("support", "lib", "1.1.0");
            await publish("workflow", "other", "1.1.0");

            // Long lines wrap in the terminal output.
            const output = sousOk("build").replace(/\s+/g, " ");

            expect(output).toContain("workflow/member moved from version 1.0.0 to version 1.1.0, because 'omakase/house', which brings it in, is set to always pull.");
            expect(locked()).toMatchObject({ "workflow/member": "1.1.0", "support/lib": "1.0.0", "workflow/other": "1.0.0" });
        },
        CLI_TIMEOUT,
    );

    /**
     * `sous set range` takes `ref@range`, moves a pin the new range no longer allows, refuses an
     * invalid range, and without a terminal fails naming --yes for a range nothing satisfies.
     *
     * sous set range workflow/other@>=1.1.0; // workflow/other moves to 1.1.0
     * sous set range workflow/other ^9;      // "No published version of 'workflow/other' satisfies ^9; the newest is 1.1.0."
     */
    it(
        "should set a range, relock, and refuse a range it cannot use",
        () => {
            sousOk("set", "range", "workflow/other@>=1.1.0", "--no-build");
            expect(locked()["workflow/other"]).toBe("1.1.0");

            const invalid = sous("set", "range", "workflow/other", "latest");

            expect(invalid.status).not.toBe(0);
            expect(invalid.output).toContain("Error: 'latest' is not a version range.");

            const unsatisfied = sous("set", "range", "workflow/other", "^9");

            expect(unsatisfied.status).not.toBe(0);
            expect(unsatisfied.output).toContain("No published version of 'workflow/other' satisfies ^9; the newest is 1.1.0.");
            expect(unsatisfied.output).toContain("--yes");
        },
        CLI_TIMEOUT,
    );

    /**
     * `sous unset` and the clearing words clear a setting, so the next less specific one applies,
     * and the list commands show the settings in effect.
     *
     * sous unset range workflow/other; sous set always-pull support/lib default
     * sous subscription list // -> "Always pull" and "Range" columns
     */
    it(
        "should clear settings, and show the settings in effect in the lists",
        () => {
            sousOk("unset", "range", "workflow/other", "--no-build");
            sousOk("set", "always-pull", "support/lib", "default", "--no-build");

            expect(sousOk("get", "range", "workflow/other")).toContain("any version");
            expect(fs.existsSync(path.join(project, ".sous", "conf.d", "530-versions.jsonc")) ? fs.readFileSync(path.join(project, ".sous", "conf.d", "530-versions.jsonc"), "utf8") : "").not.toContain(
                "support/lib",
            );

            const list = sousOk("subscription", "list");

            expect(list).toContain("Always pull");
            expect(list).toContain("always pulls");
            expect(sousOk("repo", "list")).toContain("Always pull");
        },
        CLI_TIMEOUT,
    );
});
