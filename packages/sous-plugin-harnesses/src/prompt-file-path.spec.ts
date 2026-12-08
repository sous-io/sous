import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { promptFilePath } from "./settings.js";

const project = { root: "/work/app", sousDir: "/work/app/.sous", configPath: "/work/app/.sous/sous.config.jsonc", confDir: "/work/app/.sous/conf.d" } as const;

describe("promptFilePath()", () => {
    /**
     * promptFilePath should put a relative prompt file under the project root.
     *
     * promptFilePath({ promptFile: "AGENTS.md" }, { project }); // -> "/work/app/AGENTS.md"
     */
    it("should resolve a relative prompt file under the project root", () => {
        expect(promptFilePath({ promptFile: "AGENTS.md" }, { project })).toBe(path.resolve("/work/app", "AGENTS.md"));
        expect(promptFilePath({}, { project })).toBeUndefined();
    });

    /**
     * promptFilePath should expand a leading `~` to the home directory.
     *
     * promptFilePath({ promptFile: "~/prompts/start.md" }, { project }); // -> "/home/me/prompts/start.md"
     */
    it("should expand a leading tilde to the home directory", () => {
        expect(promptFilePath({ promptFile: "~/prompts/start.md" }, { project })).toBe(path.join(os.homedir(), "prompts", "start.md"));
    });
});
