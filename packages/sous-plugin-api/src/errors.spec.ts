import { describe, expect, it } from "vitest";
import {
    CancelledError,
    ConfigError,
    ConflictError,
    InputError,
    isSousError,
    isSousErrorOfKind,
    LoopError,
    needsNewerSous,
    NeedsNewerSousError,
    NonInteractiveError,
    NotFoundError,
    PluginError,
    SousError,
    SousRequirementError,
    sousRequirementChoices,
    toleratesConfigError,
} from "./errors.js";

describe("SousError", () => {
    /**
     * Every sous error carries details, an exit code and a kind; subclasses set their own kind and name.
     */
    it("should carry details, exit codes and kinds", () => {
        const cause = new Error("root");
        const base = new SousError("plain", { cause, details: ["fix it"], exitCode: 3 });

        expect(base).toMatchObject({ message: "plain", name: "SousError", details: ["fix it"], exitCode: 3, sousErrorKind: "sous", cause });
        expect(new SousError("x")).toMatchObject({ details: [], exitCode: 1 });
        expect(new SousError("x").cause).toBeUndefined();
        expect(new ConfigError("c")).toMatchObject({ name: "ConfigError", sousErrorKind: "config" });
        expect(new LoopError("runDepth", "deep")).toMatchObject({ limit: "runDepth", sousErrorKind: "loop" });
        expect(new PluginError("p", "bad")).toMatchObject({ plugin: "p", sousErrorKind: "plugin" });
        expect(new ConflictError("git.runner", ["a", "b"], "two")).toMatchObject({ subject: "git.runner", plugins: ["a", "b"], sousErrorKind: "conflict" });
        expect(new NotFoundError("intent", "nope")).toMatchObject({ message: 'No plugin provides the intent "nope".', thing: "intent", id: "nope" });
        expect(new NotFoundError("intent", "nope", "custom").message).toBe("custom");
    });

    /**
     * InputError lists each issue as a detail line and exits with 2.
     */
    it("should describe input problems", () => {
        const error = new InputError("namespace.list", [{ path: "repository", message: "Expected string." }, { path: "", message: "Bad." }]);

        expect(error).toMatchObject({ intent: "namespace.list", exitCode: 2, details: ["repository: Expected string.", "Bad."] });
        expect(new InputError("x", [], { details: ["own"] }).details).toEqual(["own"]);
    });

    /**
     * NonInteractiveError names the question and the flag; CancelledError the reason and the plugin.
     */
    it("should describe unaskable questions and cancellations", () => {
        expect(new NonInteractiveError("Sure?", undefined).message).toBe('sous needed to ask "Sure?" but cannot ask questions in this run.');
        expect(new NonInteractiveError("Sure?", "--yes")).toMatchObject({ question: "Sure?", answeredBy: "--yes", exitCode: 1 });
        expect(new CancelledError("build", "no").message).toBe('"build" was cancelled: no');
        expect(new CancelledError("build", "no", "guard")).toMatchObject({ target: "build", reason: "no", cancelledBy: "guard" });
    });
});

describe("NeedsNewerSousError", () => {
    /**
     * NeedsNewerSousError is a config error that names the file, the format and both versions, says
     * Sous left the file alone, and ends by naming "sous upgrade".
     *
     * new NeedsNewerSousError({ file: "/p/sous.lock.json", format: "Lockfile", found: 2, newest: 1, running: "1.7.0" }).message;
     * // -> 'The file /p/sous.lock.json is written in Lockfile Format Version 2, ... Run "sous upgrade" to install a newer Sous.'
     */
    it("should name the file and both versions, and end by naming sous upgrade", () => {
        const error = new NeedsNewerSousError({ file: "/p/sous.lock.json", format: "Lockfile", found: 2, newest: 1, running: "1.7.0" });

        expect(error).toBeInstanceOf(ConfigError);
        expect(error).toMatchObject({ name: "NeedsNewerSousError", sousErrorKind: "config", file: "/p/sous.lock.json", format: "Lockfile", found: 2, newest: 1, running: "1.7.0" });
        expect(error.message).toBe(
            'The file /p/sous.lock.json is written in Lockfile Format Version 2, and this Sous (version 1.7.0) reads Lockfile Format Version 1 at the newest. Sous did not change the file. Run "sous upgrade" to install a newer Sous.',
        );
    });
});

describe("SousRequirementError", () => {
    /**
     * SousRequirementError is a config error with the caller's message, and keeps what states the
     * requirement, the range and the running version.
     *
     * new SousRequirementError("This project requires Sous >=1.8.0 ...", { subject: ".sous/sous.config.yaml", range: ">=1.8.0", running: "1.7.0" });
     */
    it("should keep the caller's message and the facts", () => {
        const error = new SousRequirementError("This project requires Sous >=1.8.0.", { subject: ".sous/sous.config.yaml", range: ">=1.8.0", running: "1.7.0" }, { details: ["one"] });

        expect(error).toBeInstanceOf(ConfigError);
        expect(error).toMatchObject({ name: "SousRequirementError", subject: ".sous/sous.config.yaml", range: ">=1.8.0", running: "1.7.0", details: ["one"] });
        expect(error.message).toBe("This project requires Sous >=1.8.0.");
    });
});

describe("sousRequirementChoices()", () => {
    const otherwise = "Change or remove `requires.sous` in .sous/sous.config.yaml";

    /**
     * The lines say what Sous cannot do, then number the choices: update (recommended), the skip
     * flag, then the caller's last choice.
     */
    it("should list the three choices, updating first", () => {
        expect(sousRequirementChoices({ range: ">=1.9.0", blocked: "run commands for this project", otherwise })).toEqual([
            "Before Sous can run commands for this project, you must do one of the following:",
            "",
            "  1. Update Sous to >=1.9.0 using the `sous upgrade` command (recommended)",
            "  2. Disable Sous version dependency checks by adding `--skip-sous-version-checks`",
            "  3. Change or remove `requires.sous` in .sous/sous.config.yaml",
        ]);
    });

    /**
     * When the running Sous is newer than the range, the first choice installs a version in it; when
     * no flag gets past the requirement, the skip choice is left out and the rest renumbered.
     */
    it("should name a version to install, and leave the flag out when it cannot help", () => {
        expect(sousRequirementChoices({ range: "1.7.x", runningIsNewer: true, blocked: "build configs for this project", otherwise: "Remove it.", skippable: false })).toEqual([
            "Before Sous can build configs for this project, you must do one of the following:",
            "",
            '  1. Install Sous 1.7.x using the `sous upgrade --version "1.7.x"` command (recommended)',
            "  2. Remove it.",
        ]);
    });
});

describe("toleratesConfigError()", () => {
    const requirement = new SousRequirementError("x", { subject: "s", range: ">=2.0.0", running: "1.0.0" });
    const newerFile = new NeedsNewerSousError({ file: "f", format: "Lockfile", found: 2, newest: 1, running: "1.0.0" });
    const other = new ConfigError("The config is not valid.");

    /**
     * `true` tolerates every error; `"unless-newer-sous-needed"` every error but one saying the
     * project needs a newer Sous; nothing tolerates none.
     */
    it("should follow the intent's declaration", () => {
        expect([requirement, newerFile, other].map((error) => toleratesConfigError({ toleratesConfigErrors: true }, error))).toEqual([true, true, true]);
        expect([requirement, newerFile, other].map((error) => toleratesConfigError({ toleratesConfigErrors: "unless-newer-sous-needed" }, error))).toEqual([false, false, true]);
        expect(toleratesConfigError({}, other)).toBe(false);
    });

    /** An error from another copy of the package is recognized by its name. */
    it("should recognize a newer-Sous error from another copy by name", () => {
        const foreign = Object.assign(new Error("other copy"), { sousErrorKind: "config", name: "SousRequirementError" });

        expect(needsNewerSous(foreign)).toBe(true);
        expect(needsNewerSous(other)).toBe(false);
    });
});

describe("isSousError()", () => {
    /**
     * Sous errors are recognized by class, or by their kind when they come from another copy of the
     * package.
     */
    it("should recognize sous errors by class or kind", () => {
        const foreign = Object.assign(new Error("other copy"), { sousErrorKind: "config" });

        expect(isSousError(new ConfigError("x"))).toBe(true);
        expect(isSousError(foreign)).toBe(true);
        expect(isSousError(new Error("x"))).toBe(false);
        expect(isSousError("x")).toBe(false);
        expect(isSousErrorOfKind(foreign, "config")).toBe(true);
        expect(isSousErrorOfKind(new ConfigError("x"), "loop")).toBe(false);
    });
});
