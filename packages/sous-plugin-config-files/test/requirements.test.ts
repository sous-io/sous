/**
 * The project config's own requirements, in a real engine: `requires.sous` and the config's
 * `version`, checked while the config is built, before validation.
 */

import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NeedsNewerSousError, SousRequirementError } from "@sous-io/sous-plugin-api";
import { configFilesPlugin } from "../src/index.js";
import { makeEngine, makeProject, type TestProject } from "./helpers.js";

let project: TestProject;

beforeEach(() => {
    project = makeProject();
});

afterEach(() => {
    project.cleanup();
});

/** The error the config build of the test project rejects with, running Sous 1.8.3. */
async function buildError(options: Parameters<typeof makeEngine>[2] & { plan?: Record<string, unknown> } = {}): Promise<(Error & { details: string[] }) | undefined> {
    const { engine } = makeEngine(project.info(), [configFilesPlugin], { sousVersion: "1.8.3", ...options });

    try {
        await engine.buildConfig(options.plan === undefined ? {} : { plan: { intent: undefined, globals: options.plan } });

        return undefined;
    } catch (error) {
        return error as Error & { details: string[] };
    }
}

/** The config file as messages name it, from the project root. */
const MAIN = path.join(".sous", "sous.config.yaml");

describe("requires.sous in the project config", () => {
    /**
     * An unmet range stops the build with the maintainer's message, naming the file that set it, and
     * the three choices.
     *
     * requires: { sous: ">=1.9.0" }  (running 1.8.3)
     * // -> This project requires Sous >=1.9.0, via .sous/sous.config.yaml. ...
     */
    it("should stop the build with the message naming the file", async () => {
        project.write("sous.config.yaml", 'requires:\n  sous: ">=1.9.0"\n');

        const error = await buildError();

        expect(error).toBeInstanceOf(SousRequirementError);
        expect(error?.message).toBe(`This project requires Sous >=1.9.0, via ${MAIN}. Your current version of Sous (1.8.3) does not meet the requirement.`);
        expect(error?.details).toEqual([
            "Before Sous can run commands for this project, you must do one of the following:",
            "",
            "  1. Update Sous to >=1.9.0 using the `sous upgrade` command (recommended)",
            "  2. Disable Sous version dependency checks by adding `--skip-sous-version-checks`",
            `  3. Change or remove \`requires.sous\` in ${MAIN}`,
        ]);
    });

    /**
     * A range that excludes the running Sous because it is too new names a version to install.
     *
     * requires: { sous: "1.7.x" }  (running 1.8.3)  // -> 1. Install Sous 1.7.x using ...
     */
    it("should name a version to install when the range excludes newer versions", async () => {
        project.write("sous.config.yaml", 'requires:\n  sous: "1.7.x"\n');

        const error = await buildError();

        expect(error?.details[2]).toBe('  1. Install Sous 1.7.x using the `sous upgrade --version "1.7.x"` command (recommended)');
    });

    /** A bare version means exactly that version, so a newer Sous does not meet it. */
    it("should read a bare version as exactly that version", async () => {
        project.write("sous.config.yaml", 'requires:\n  sous: "1.8.2"\n');

        expect((await buildError())?.message).toContain("This project requires Sous 1.8.2,");

        project.write("sous.config.yaml", 'requires:\n  sous: "1.8.3"\n');

        expect(await buildError()).toBeUndefined();
    });

    /** A met range, or none, builds as before. */
    it("should build when the range is met", async () => {
        project.write("sous.config.yaml", 'requires:\n  sous: "^1.8.0"\n  plugins:\n    "@acme/sous-plugin-lint": "^2.0.0"\n');

        const { engine } = makeEngine(project.info(), [configFilesPlugin], { sousVersion: "1.8.3" });
        const config = await engine.buildConfig();

        expect(config.get("requires")).toEqual({ sous: "^1.8.0", plugins: { "@acme/sous-plugin-lint": "^2.0.0" } });
    });

    /**
     * `--skip-sous-version-checks`, read from the front end's plan, or its environment variable,
     * gets past the check.
     */
    it("should get past the check with the skip flag or its variable", async () => {
        project.write("sous.config.yaml", 'requires:\n  sous: ">=1.9.0"\n');

        expect(await buildError({ plan: { "skip-sous-version-checks": true } })).toBeUndefined();
        expect(await buildError({ env: { SOUS_SKIP_SOUS_VERSION_CHECKS: "1" } })).toBeUndefined();
        expect(await buildError({ plan: { "skip-plugin-checks": true } })).toBeInstanceOf(SousRequirementError);
    });

    /**
     * The check runs before validation: a config that also holds a value validation refuses
     * shows the requirement's message, not the validation error.
     */
    it("should be checked before validation", async () => {
        project.write("sous.config.yaml", 'name: 5\nrequires:\n  sous: ">=1.9.0"\n');

        expect(await buildError()).toBeInstanceOf(SousRequirementError);

        project.write("sous.config.yaml", "name: 5\n");

        expect((await buildError())?.message).toMatch(/not valid/);
    });

    /** A conf.d-style patch file beside the main config that sets the value is the file named. */
    it("should name the file that set the value last", async () => {
        project.write("sous.config.yaml", 'requires:\n  sous: ">=1.0.0"\n');
        project.write("sous.config.patch.json", JSON.stringify({ op: "setKey", path: "requires", key: "sous", value: ">=2.0.0" }));

        const error = await buildError();

        expect(error?.message).toBe(
            `This project requires Sous >=2.0.0, via ${path.join(".sous", "sous.config.patch.json")}. Your current version of Sous (1.8.3) does not meet the requirement.`,
        );
    });

    /** A value that is not a range is left to validation, which names the problem. */
    it("should leave a value that is not a range to validation", async () => {
        project.write("sous.config.yaml", 'requires:\n  sous: "soon"\n');

        const error = await buildError();

        expect(error).not.toBeInstanceOf(SousRequirementError);
        expect(error?.details.join("\n")).toContain("requires.sous: must be a semantic version range");
    });
});

describe("the project config's version", () => {
    /**
     * A config in a newer format stops the build with NeedsNewerSousError, whatever the skip flag
     * says: no flag makes a newer format readable.
     */
    it("should stop on a newer config format, even with the skip flag", async () => {
        project.write("sous.config.yaml", "version: 2\n");

        const error = await buildError({ plan: { "skip-sous-version-checks": true } });

        expect(error).toBeInstanceOf(NeedsNewerSousError);
        expect(error?.message).toBe(
            `The file ${MAIN} is written in Project Config Format Version 2, and this Sous (version 1.8.3) reads Project Config Format Version 1 at the newest. Sous did not change the file. Run "sous upgrade" to install a newer Sous.`,
        );
    });
});
