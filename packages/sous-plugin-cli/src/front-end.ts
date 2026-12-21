import {
    type EngineHandle,
    type Environment,
    indicatesEnabled,
    IntentOutput,
    IntentOutputs,
    isLogLevel,
    isSousErrorOfKind,
    LogLevel,
    SousError,
    skipsPluginChecks,
    skipsSousVersionChecks,
    TextBlock,
    toleratesConfigError,
    type Reporter,
    type RunPlan,
    type SubmitOptions,
} from "@sous-io/sous-plugin-api";
import type { Command, CommandTree } from "./command-tree.js";
import { COMPLETE_COMMAND } from "./completion.js";
import { describeError, errorForDisplay } from "./errors.js";
import { globalSpecs } from "./globals.js";
import { HelpPage } from "./help-page.js";
import { renderHelp } from "./help.js";
import type { CliIo } from "./io.js";
import { parseLine } from "./parse.js";
import { canPrompt, TerminalPrompter, whyCannotPrompt } from "./terminal-prompter.js";
import { TerminalReporter } from "./terminal-reporter.js";
import { reportTimings } from "./views.js";
import { showOutputs } from "./views/show.js";
import { listenForWatchKeys, startedWatching, WATCH_KEYS_HINT } from "./watch-keys.js";

/** What the CLI front end needs besides the engine. */
export interface CliRunOptions {
    readonly io: CliIo;
    readonly env: Environment;
    /** The working directory chains get as `ctx.cwd`: the process's. Default: the engine's. */
    readonly cwd?: string;
}

/**
 * Runs one command line: parses argv against the command tree, then shows help,
 * prints the version, or submits the intent as a chain with a terminal reporter and prompter and
 * shows the outputs it returns (JSON on standard output with `--json`, else through the reporter). Errors become `Error: ` lines on standard error and an exit code.
 */
export async function runCommandLine(engine: EngineHandle, argv: readonly string[], options: CliRunOptions): Promise<void> {
    const { io, env } = options;
    let reporter = new TerminalReporter({ stdout: io.stdout, stderr: io.stderr, threshold: LogLevel.Info, env });
    // `SOUS_DEBUG` asks for stack traces, as before the refactor, without changing the log level.
    let debug = debugRequested(env);
    // The engine keeps what was reported before this (the config build's messages) until it gets a
    // reporter, so it gets one only once `--log-level` is read, and those messages follow it too.
    let handedOver = false;

    try {
        const tree = engine.config.services.get("cli.commands") as CommandTree;
        const specs = globalSpecs(engine.config.entities.list("cli-global-argument"));
        const line = parseLine(versionArgv(argv, tree), tree, specs, engine.app.name);
        const level = thresholdOf(line.globals);
        // A background intent (`sous mcp`) owns standard output while it runs, so every message goes
        // to standard error, as under --json.
        const ownsStdout = line.kind === "run" && engine.intents.get(line.command.intent)?.definition.background === true;
        const json = line.globals.json === true || ownsStdout;

        debug = debug || line.globals.debug === true;
        reporter = new TerminalReporter({ stdout: io.stdout, stderr: io.stderr, threshold: level, env, json });
        engine.setReporter(reporter);
        handedOver = true;

        for (const warning of tree.warnings) {
            reporter.warning(warning);
        }

        // As a problem entry it opens with `Warning: `, as the other warnings do, not the `WARNING:` banner.
        for (const warning of skippedChecksWarnings({ env, globals: line.globals })) {
            reporter.problem(warning);
        }

        // A config that failed to build stops every command except help, the version, and an intent
        // that can run despite the error (`sous upgrade`), as it did before the front end started.
        if (engine.configError !== undefined && !runsDespiteConfigError(engine, line)) {
            throw engine.configError;
        }

        // Help and the version run despite it, so it is reported beside them (an intent that
        // tolerates it is told by the engine).
        if (engine.configError !== undefined && (line.kind === "help" || line.kind === "version")) {
            reporter.problem("The config could not be built, so this shows what was built before the error.", { cause: describeError(engine.configError).summary });
        }

        // Help shown next to an error goes to standard error, so it is painted for that stream.
        const help = (node: Parameters<typeof renderHelp>[0]) => renderHelp(node, { appName: engine.app.name, globals: specs, tree, style: reporter.styleFor() });

        switch (line.kind) {
            case "help":
                reporter.result(
                    new IntentOutputs(new IntentOutput({ result: new HelpPage(line.node, { appName: engine.app.name, globals: specs, tree }) })),
                );
                break;
            case "version":
                reporter.result(IntentOutputs.of({ name: engine.app.name, version: engine.app.version }, { result: new TextBlock(`v${engine.app.version}`, { verbatim: true }) }));
                break;
            case "error": {
                reportError(reporter, new SousError(line.message, { details: line.details, exitCode: 2 }), { debug }, io);

                if (line.showHelp) {
                    reporter.text(`\n${help(line.node)}`, LogLevel.Error);
                }

                break;
            }
            case "run": {
                const prompter = new TerminalPrompter(io.stdin, io.stderr, canPrompt(io, env, line.globals), whyCannotPrompt(io, env, line.globals));
                const intent = line.command.intent;
                const submitOptions = { reporter, prompter, globals: line.globals, ...(options.cwd === undefined ? {} : { cwd: options.cwd }) };
                // A background intent (`sous mcp`) owns standard output while it runs; its result is not printed.
                const background = engine.intents.get(intent)?.definition.background === true;
                const show = async (outputs: IntentOutputs<object>) => {
                    showOutputs(outputs, { reporter, stdout: io.stdout, json: line.globals.json === true });
                    reporter.finish();

                    if (outputs.exitCode !== undefined && outputs.exitCode !== 0) {
                        io.setExitCode(outputs.exitCode);
                    }
                };
                const fail = (error: unknown) => {
                    reportError(reporter, error, { debug, command: line.command }, io);

                    // Input the command could not take is fixed with the command's flags, so its help
                    // follows. A question that could not be asked is not: its error already names
                    // the flag that answers it, and the help would push that error off the screen.
                    if (wantsHelp(error)) {
                        reporter.text(`\n${help(line.node)}`, LogLevel.Error);
                    }
                };

                if (io.stderr.isTTY === true && !json && engine.intents.get(intent)?.definition.runsWithoutConfig !== true) {
                    reporter.banner();
                }

                try {
                    const outputs = await engine.submit({ intent, input: line.input }, submitOptions);

                    if (!background) {
                        await show(outputs);
                    }

                    if (startedWatching(outputs)) {
                        await watchUntilStopped(engine, io, reporter, intent, line.input, submitOptions, show, fail);
                    }
                } catch (error) {
                    fail(error);
                }

                break;
            }
        }

        if (line.globals.timings === true) {
            reportTimings(reporter, engine.timings.entries());
        }
    } catch (error) {
        if (!handedOver) {
            engine.setReporter(reporter);
        }

        // With a broken config, its error is the one to show, whatever failed after it.
        reportError(reporter, engine.configError ?? error, { debug }, io);
    } finally {
        reporter.finish();
    }
}

/** The warning `--skip-sous-version-checks` (or `SOUS_SKIP_SOUS_VERSION_CHECKS`) prints once per run. */
export const SKIP_SOUS_VERSION_CHECKS_WARNING =
    "--skip-sous-version-checks is on. Sous is not checking whether this version of Sous meets the project's or its recipes' requirements, which can produce wrong output or damage the project's Sous files.";

/** The warning `--skip-plugin-checks` (or `SOUS_SKIP_PLUGIN_CHECKS`) prints once per run. */
export const SKIP_PLUGIN_CHECKS_WARNING =
    "--skip-plugin-checks is on. Sous is not checking whether the Sous plugins that recipes require are installed, so parts of those recipes may fail or be left out.";

/**
 * The warnings for the requirement checks this run skips, one fixed line each, whether or not
 * anything was unmet.
 *
 * ```ts
 * skippedChecksWarnings({ env: {}, globals: { "skip-plugin-checks": true } });  // -> [SKIP_PLUGIN_CHECKS_WARNING]
 * ```
 */
export function skippedChecksWarnings(from: { env: Environment; globals: Readonly<Record<string, unknown>> }): string[] {
    return [...(skipsSousVersionChecks(from) ? [SKIP_SOUS_VERSION_CHECKS_WARNING] : []), ...(skipsPluginChecks(from) ? [SKIP_PLUGIN_CHECKS_WARNING] : [])];
}

/** Whether a line runs despite a config that failed to build: help, the version, and an intent that tolerates the error. */
function runsDespiteConfigError(engine: EngineHandle, line: ReturnType<typeof parseLine>): boolean {
    if (line.kind === "help" || line.kind === "version") {
        return true;
    }

    const definition = line.kind === "run" ? engine.intents.get(line.command.intent)?.definition : undefined;

    return definition !== undefined && toleratesConfigError(definition, engine.configError);
}

/**
 * Whether a command line needs the built config: not when it asks for help or the version, or runs
 * an intent that declares `runsWithoutConfig` (shell completion). A line that does not parse
 * (a command only a later plugin adds, say) needs it.
 */
export function commandLineNeedsConfig(engine: EngineHandle, argv: readonly string[]): boolean {
    const tree = engine.config.services.get("cli.commands") as CommandTree;
    const specs = globalSpecs(engine.config.entities.list("cli-global-argument"));
    const line = parseLine(versionArgv(argv, tree), tree, specs, engine.app.name);

    switch (line.kind) {
        case "help":
        case "version":
            return false;
        case "run":
            return engine.intents.get(line.command.intent)?.definition.runsWithoutConfig !== true;
        default:
            return true;
    }
}

/**
 * What a command line will run, read before the config is built: the intent of a command, no intent
 * for help or the version, each with the global arguments' values (so the build honors
 * `--skip-sous-version-checks`), and `undefined` for a line that does not parse yet (a command only a
 * later plugin adds, say), so the config build cannot hold anything back for it.
 *
 * ```ts
 * commandLinePlan(engine, ["repo", "list"]);        // { intent: <the repo.list definition>, globals: { ... }, input: {} }
 * commandLinePlan(engine, ["build", "--dry-run"]);  // { intent: <the build definition>, dryRun: true, globals: { ... }, input: { dryRun: true } }
 * commandLinePlan(engine, ["--help"]);              // { intent: undefined, globals: { ... } }
 * commandLinePlan(engine, ["acme", "deploy"]);      // undefined
 * ```
 */
export function commandLinePlan(engine: EngineHandle, argv: readonly string[]): RunPlan | undefined {
    const tree = engine.config.services.get("cli.commands") as CommandTree;
    const specs = globalSpecs(engine.config.entities.list("cli-global-argument"));
    const line = parseLine(versionArgv(argv, tree), tree, specs, engine.app.name);

    switch (line.kind) {
        case "help":
        case "version":
            return { intent: undefined, globals: line.globals };
        case "run": {
            const definition = engine.intents.get(line.command.intent)?.definition;

            return definition === undefined ? undefined : { intent: definition, ...(line.input.dryRun === true ? { dryRun: true } : {}), globals: line.globals, input: line.input };
        }
        default:
            return undefined;
    }
}

/**
 * Reports a failure through `reporter.critical`, which shows the error and the chain of causes
 * under it, and sets the exit code.
 */
function reportError(reporter: Reporter, error: unknown, options: { debug?: boolean; command?: Command }, io: CliIo): void {
    const parts = describeError(error, { ...options, debug: false });

    reporter.critical(errorForDisplay(error, options.command));

    // Stack frames are shown exactly as given: wrapping would split a frame from its location.
    if (options.debug && error instanceof Error && error.stack) {
        reporter.text(error.stack.split("\n").slice(1).join("\n"), LogLevel.Error);
    }

    io.setExitCode(parts.exitCode);
}

/**
 * True when `SOUS_DEBUG` asks for stack traces. Unset or empty is off; any other value is read with
 * `indicatesEnabled`, and a value it does not recognize means on.
 *
 * ```ts
 * debugRequested({ SOUS_DEBUG: "disabled" });  // -> false
 * debugRequested({ SOUS_DEBUG: "verbose" });   // -> true
 * ```
 */
export function debugRequested(env: Environment): boolean {
    const raw = env.SOUS_DEBUG;

    return raw !== undefined && raw.trim() !== "" && indicatesEnabled(raw, true) === true;
}

/** True for the errors the command's own help helps with: input the command could not take. */
function wantsHelp(error: unknown): boolean {
    return isSousErrorOfKind(error, "input");
}

/**
 * `sous --version --verbose`, as before the refactor, runs the `version` intent with `--verbose`,
 * so it prints the package, platform and Node build too.
 */
function versionArgv(argv: readonly string[], tree: CommandTree): readonly string[] {
    // The completion scripts pass the words typed so far, flags included, as plain arguments.
    if (argv[0] === COMPLETE_COMMAND) {
        return [COMPLETE_COMMAND, "--", ...argv.slice(1)];
    }

    if (argv[0] === "--version" && argv.length > 1 && argv.slice(1).every((token) => token === "--verbose") && tree.root.children.get("version")?.command) {
        return ["version", "--verbose"];
    }

    return argv;
}

/** The threshold `--debug` and `--log-level` ask for; `--debug` means `--log-level debug`. */
export function thresholdOf(globals: Readonly<Record<string, unknown>>): LogLevel {
    if (globals.debug === true) {
        return LogLevel.Debug;
    }

    const level = globals["log-level"];

    return isLogLevel(level) ? level : LogLevel.Info;
}

/**
 * Watch mode's keys, while it runs (as before the refactor): Q or Ctrl+C stops it, and any other key
 * submits the command again without `--watch`, a full rebuild. Resolves when watch mode has stopped.
 */
async function watchUntilStopped(
    engine: EngineHandle,
    io: CliIo,
    reporter: Reporter,
    intent: string,
    input: Readonly<Record<string, unknown>>,
    submitOptions: SubmitOptions,
    show: (outputs: IntentOutputs<object>) => Promise<void>,
    fail: (error: unknown) => void,
): Promise<void> {
    if (io.stdin.isTTY !== true) {
        await engine.whenBackgroundIntentsReturn();

        return;
    }

    reporter.note(WATCH_KEYS_HINT);

    let rebuilding: Promise<void> | undefined;
    const stop = listenForWatchKeys(io.stdin, {
        quit: () => {
            stop();
            io.interrupt?.();
        },
        rebuild: () => {
            if (rebuilding) {
                return;
            }

            reporter.notice("Manual rebuild triggered.");
            rebuilding = engine
                .submit({ intent, input: { ...input, watch: false } }, submitOptions)
                .then(show, fail)
                .finally(() => {
                    rebuilding = undefined;
                });
        },
    });

    try {
        await engine.whenBackgroundIntentsReturn();
        await rebuilding;
    } finally {
        stop();
    }
}
