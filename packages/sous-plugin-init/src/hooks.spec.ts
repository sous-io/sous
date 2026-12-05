import { describe, expect, it } from "vitest";
import { AFTER_INSTALL_COMMAND, composeAfterInstall, hookFile, SESSION_START_HOOK, settingsLayer } from "./hooks.js";

describe("hookFile()", () => {
    /**
     * A hook should be POSIX sh that finds Node (PATH, then nvm), runs the script with its own name
     * and git's arguments, and always exits 0.
     *
     * hookFile("post-merge")  // "#!/bin/sh ... node scripts/init-new-worktree.mjs post-merge "$@" || true ... exit 0"
     */
    it("should run the script with the hook's name, and never stop git", () => {
        const text = hookFile("post-merge");

        expect(text.startsWith("#!/bin/sh\n")).toBe(true);
        expect(text).toContain('  node scripts/init-new-worktree.mjs post-merge "$@" || true\n');
        expect(text).toContain('. "${NVM_DIR:-$HOME/.nvm}/nvm.sh"');
        expect(text).toContain("[ -f scripts/init-new-worktree.mjs ] || exit 0\n");
        expect(text.trimEnd().endsWith("exit 0")).toBe(true);
    });
});

describe("composeAfterInstall()", () => {
    /**
     * The package script should gain the after-install call after what it runs, and stay as it is
     * when it already calls the script or runs `sous build`.
     *
     * composeAfterInstall("tsc -b")   // "tsc -b && node scripts/init-new-worktree.mjs after-install"
     */
    it("should add the call after what the script runs, once", () => {
        expect(composeAfterInstall(undefined)).toBe(AFTER_INSTALL_COMMAND);
        expect(composeAfterInstall("tsc -b")).toBe(`tsc -b && ${AFTER_INSTALL_COMMAND}`);
        expect(composeAfterInstall(`tsc -b && ${AFTER_INSTALL_COMMAND}`)).toBeUndefined();
        expect(composeAfterInstall("husky && sous build || exit 0")).toBeUndefined();
    });
});

describe("settingsLayer()", () => {
    /**
     * The layer should be JSONC declaring two editor edits on .claude/settings.json: the
     * SessionStart hook and ~/worktrees. No value may hold `${`, which the config would read as a
     * variable.
     */
    it("should declare the SessionStart hook and the worktrees directory", () => {
        const text = settingsLayer();
        const data = JSON.parse(text.split("\n").filter((line) => !line.startsWith("//")).join("\n"));

        expect(data.editor.edits).toEqual([
            { file: ".claude/settings.json", ensureIncludes: { path: "hooks.SessionStart", items: [SESSION_START_HOOK] } },
            { file: ".claude/settings.json", ensureIncludes: { path: "permissions.additionalDirectories", items: ["~/worktrees"] } },
        ]);
        expect(text).not.toContain("${");
        expect(SESSION_START_HOOK.hooks[0].command).toBe('node "$CLAUDE_PROJECT_DIR/scripts/init-new-worktree.mjs" session-start');
    });
});
