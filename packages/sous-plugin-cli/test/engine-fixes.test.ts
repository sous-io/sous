import { createEngine } from "@sous-io/sous-lib-core";
import { ConfigError, definePlugin, type PluginDefinition, SousRequirementError } from "@sous-io/sous-plugin-api";
import { describe, expect, it } from "vitest";
import { createCliPlugin } from "../src/plugin.js";
import { fakeIo, runCli } from "./helpers.js";
import { data, text } from "./outputs.js";

/** A plugin with a background intent that returns a value, like `mcp.serve`. */
const servePlugin: PluginDefinition = definePlugin({
    name: "test-serve",
    register(sous) {
        sous.intents.add({ intent: "serve", background: true, handle: () => data({ served: true }) });
        sous.intents.add({ intent: "where", handle: (_input, ctx) => text(ctx.cwd) });
    },
});

/** The error the broken contributor throws by default. */
const BROKEN = (): Error => new ConfigError("The config file is broken.", { details: ["Fix line 3."] });

/**
 * A plugin whose contributor fails, with intents that tolerate it (`upgrade`, and `migrate` unless a
 * newer Sous is needed) and one that does not.
 */
function brokenPlugin(error: () => Error): PluginDefinition {
    return definePlugin({
        name: "test-broken",
        register(sous) {
            sous.config.contribute({
                id: "broken",
                contribute() {
                    throw error();
                },
            });
            sous.intents.add({ intent: "upgrade", toleratesConfigErrors: true, handle: () => text("upgraded") });
            sous.intents.add({ intent: "migrate", toleratesConfigErrors: "unless-newer-sous-needed", handle: () => text("migrated") });
            sous.intents.add({ intent: "build", handle: () => text("built") });
        },
    });
}

/** Builds the config the way the bin does: a failed build still starts the front end. */
async function runBroken(argv: readonly string[], error: () => Error = BROKEN) {
    const io = fakeIo();
    const engine = createEngine({ builtIns: [createCliPlugin({ io: () => io }), brokenPlugin(error)], app: { name: "sous", version: "9.8.7" } });

    await engine.buildConfig().catch(() => undefined);
    await engine.frontEnd("cli").start(argv);

    return { stdout: io.out.join(""), stderr: io.err.join(""), exitCode: io.exitCode };
}

describe("the CLI and the engine", () => {
    /** A background intent's result is never printed: standard output belongs to it (sous mcp). */
    it("should not print a background intent's result", async () => {
        const run = await runCli([servePlugin], ["serve"]);

        expect(run.stdout).toBe("");
        expect(run.exitCode ?? 0).toBe(0);
    });

    /** Chains get the process's working directory as ctx.cwd. */
    it("should give chains the process's working directory", async () => {
        const run = await runCli([servePlugin], ["where"]);

        expect(run.stdout.trim()).toContain(process.cwd());
    });

    /** With a broken config, an ordinary command fails with the build's error, as before. */
    it("should fail an ordinary command with the config's error", async () => {
        const run = await runBroken(["build"]);

        expect(run.stdout).toBe("");
        expect(run.stderr).toContain("Error: The config file is broken.\n  Fix line 3.");
        expect(run.exitCode).not.toBe(0);
    });

    /**
     * --help and --version run despite a broken config, whatever its error, so a user can always
     * read the help and the version.
     */
    it("should show the help and the version despite the config's error", async () => {
        const unmet = () => new SousRequirementError("This project requires Sous >=99.0.0.", { subject: ".sous/sous.config.yaml", range: ">=99.0.0", running: "9.8.7" });

        for (const error of [BROKEN, unmet]) {
            const help = await runBroken(["--help"], error);
            const version = await runBroken(["--version"], error);

            expect(help.stdout).toContain("USAGE");
            expect(help.stderr).not.toContain("Error:");
            expect(help.stderr).toContain("The config could not be built, so this shows what was built before the error.");
            expect(help.exitCode ?? 0).toBe(0);
            expect(version.stdout).toBe("v9.8.7\n");
            expect(version.exitCode ?? 0).toBe(0);
        }
    });

    /**
     * An unmet Sous requirement stops `migrate`, which tolerates other config errors, and `build`;
     * `upgrade` still runs.
     */
    it("should stop migrate but run upgrade when the project needs a newer Sous", async () => {
        const unmet = () => new SousRequirementError("This project requires Sous >=99.0.0.", { subject: ".sous/sous.config.yaml", range: ">=99.0.0", running: "9.8.7" });

        expect((await runBroken(["migrate"])).stdout).toContain("migrated");

        const migrate = await runBroken(["migrate"], unmet);
        const build = await runBroken(["build"], unmet);
        const upgrade = await runBroken(["upgrade"], unmet);

        expect(migrate.stdout).toBe("");
        expect(migrate.stderr).toContain("Error: This project requires Sous >=99.0.0.");
        expect(migrate.exitCode).not.toBe(0);
        expect(build.stderr).toContain("Error: This project requires Sous >=99.0.0.");
        expect(build.exitCode).not.toBe(0);
        expect(upgrade.stdout).toContain("upgraded");
        expect(upgrade.exitCode ?? 0).toBe(0);
    });

    /** An intent that tolerates config errors runs, with the error as a warning. */
    it("should run an intent that tolerates config errors", async () => {
        const run = await runBroken(["upgrade"]);

        expect(run.stdout).toContain("upgraded");
        expect(run.stderr).toContain("The config could not be built, so upgrade runs");
        expect(run.exitCode ?? 0).toBe(0);
    });
});
