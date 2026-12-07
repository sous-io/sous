import { describe, expect, it } from "vitest";
import { projectDirectory, readsSkillsFrom } from "./targets.js";

describe("projectDirectory()", () => {
    /**
     * projectDirectory should give a skill directory as a `/`-separated path under the project
     * root, whether written relative, under `${projectRoot}` or absolute inside the project.
     *
     * projectDirectory("./.claude/skills/", "/work/app");              // -> ".claude/skills"
     * projectDirectory("${projectRoot}/.agents/skills", "/work/app");  // -> ".agents/skills"
     * projectDirectory("/work/app/.omp/skills", "/work/app");          // -> ".omp/skills"
     */
    it("should give the path under the project root", () => {
        expect(projectDirectory("./.claude/skills/", "/work/app")).toBe(".claude/skills");
        expect(projectDirectory("${projectRoot}/.agents/skills", "/work/app")).toBe(".agents/skills");
        expect(projectDirectory("/work/app/.omp/skills", "/work/app")).toBe(".omp/skills");
    });

    /**
     * projectDirectory should give `undefined` for a directory outside the project, an absolute one
     * with no project, or one under another variable.
     *
     * projectDirectory("/elsewhere/skills", "/work/app");   // -> undefined
     * projectDirectory("${sousDir}/skills", "/work/app");   // -> undefined
     */
    it("should give undefined for a directory outside the project or under another variable", () => {
        expect(projectDirectory("/elsewhere/skills", "/work/app")).toBeUndefined();
        expect(projectDirectory("/work/app/.claude/skills", undefined)).toBeUndefined();
        expect(projectDirectory("${sousDir}/skills", "/work/app")).toBeUndefined();
    });
});

describe("readsSkillsFrom()", () => {
    /**
     * readsSkillsFrom should say whether any directory is one Oh My Pi reads skills from:
     * `.claude/skills`, `.agents/skills`, `.agent/skills` or `.omp/skills`.
     *
     * readsSkillsFrom([".claude/skills"], "/work/app");               // -> true
     * readsSkillsFrom(["tools/skills", "/elsewhere"], "/work/app");   // -> false
     */
    it("should say whether a directory is one Oh My Pi reads skills from", () => {
        expect(readsSkillsFrom([".claude/skills"], "/work/app")).toBe(true);
        expect(readsSkillsFrom(["tools/skills", ".agent/skills"], "/work/app")).toBe(true);
        expect(readsSkillsFrom(["${projectRoot}/.omp/skills/"], "/work/app")).toBe(true);
        expect(readsSkillsFrom(["tools/skills", "/elsewhere"], "/work/app")).toBe(false);
        expect(readsSkillsFrom([], "/work/app")).toBe(false);
    });
});
