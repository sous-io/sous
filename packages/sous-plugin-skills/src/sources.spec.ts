import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ActiveRecipeEntity } from "@sous-io/sous-plugin-recipes/types";
import { activeRecipe, contentsConfig, makeTmpDir, standInContents, projectIn, type TmpDir, write } from "../test/helpers.js";
import { findSkills as findSkillsIn, type FindSkillsInput, resolveProjectDir } from "./sources.js";

/**
 * findSkills over active recipes: their manifests' `contents` become `recipes.contents` entries,
 * as sous-plugin-recipes' `recipes.manifests` contributor adds them, and the `skills` ones are listed.
 */
function findSkills(input: Omit<FindSkillsInput, "contents" | "recipes"> & { recipes: ActiveRecipeEntity[]; contents: typeof standInContents }) {
    return findSkillsIn({ ...input, contents: input.contents.of(contentsConfig(input.recipes), "skills") });
}

let tmp: TmpDir;
let recipeDir: string;
let projectRoot: string;

beforeEach(() => {
    tmp = makeTmpDir();
    recipeDir = path.join(tmp.path, "store", "fixtures", "workflow", "task-files", "1.0.0");
    projectRoot = path.join(tmp.path, "project");
    write(path.join(projectRoot, ".sous", "sous.config.json"), "{}");
});

afterEach(() => {
    tmp.cleanup();
});

describe("findSkills()", () => {
    /**
     * findSkills should list every file a recipe's skills content matches, grouped by the first
     * directory under the include's static base, so `skills/greeting/SKILL.md` belongs to the skill
     * `greeting` and mirrors under `skills/`. (Ported from buildRecipeTargets' "one target per file".)
     *
     * findSkills({ recipes: [recipe], contents: standInContents, include: [], project });
     * // -> [{ name: "greeting", dir: ".../skills/greeting", base: ".../skills", files: ["SKILL.md"] }]
     */
    it("should group a recipe's files into skills under the include's base", () => {
        write(path.join(recipeDir, "skills", "greeting", "SKILL.md"), "# hello");
        write(path.join(recipeDir, "skills", "greeting", "refs", "b.md"));

        const { skills, problems } = findSkills({ recipes: [activeRecipe(recipeDir)], contents: standInContents, include: [], project: projectIn(projectRoot) });

        expect(problems).toEqual([]);
        expect(skills).toEqual([
            {
                name: "greeting",
                origin: "recipe",
                recipe: "workflow/task-files",
                repository: "fixtures",
                dir: path.join(recipeDir, "skills", "greeting"),
                base: path.join(recipeDir, "skills"),
                files: ["SKILL.md", "refs/b.md"],
            },
        ]);
    });

    /**
     * findSkills should honour a content block's exclude patterns, so a recipe can publish a
     * directory without publishing everything in it.
     *
     * // include skills/**\/*.md, exclude skills/private/**
     * findSkills(...).skills.map((s) => s.name); // -> ["greeting"]
     */
    it("should honour exclude patterns", () => {
        write(path.join(recipeDir, "skills", "greeting", "SKILL.md"), "# hello");
        write(path.join(recipeDir, "skills", "private", "SKILL.md"), "# secret");

        const recipe = activeRecipe(recipeDir);

        recipe.manifest.contents = [{ kind: "skills", include: ["skills/**/*.md"], exclude: ["skills/private/**"] }];

        const { skills } = findSkills({ recipes: [recipe], contents: standInContents, include: [], project: undefined });

        expect(skills.map((skill) => skill.name)).toEqual(["greeting"]);
    });

    /**
     * Inline content (`{ $inline, path }`) is a skill file with no file behind it: the skill lists
     * it, and carries its content by absolute path.
     *
     * include: [{ $inline: "# Hi", path: "skills/hi/SKILL.md" }]
     * // -> { name: "hi", files: ["SKILL.md"], inline: Map { "<recipe>/skills/hi/SKILL.md" => "# Hi" } }
     */
    it("should find a skill written inline", () => {
        const recipe = activeRecipe(recipeDir);

        recipe.manifest.contents = [{ kind: "skills", include: [{ $inline: "# Hi", path: "skills/hi/SKILL.md" }] }];

        const [skill] = findSkills({ recipes: [recipe], contents: standInContents, include: [], project: undefined }).skills;

        expect(skill?.name).toBe("hi");
        expect(skill?.files).toEqual(["SKILL.md"]);
        expect([...(skill?.inline ?? [])]).toEqual([[path.join(recipeDir, "skills", "hi", "SKILL.md"), "# Hi"]]);
    });

    /**
     * A file a verbatim copy brought in (`verbatim: true` on its `recipes.contents` file) is listed
     * like any other, and the skill carries it by absolute path, so its target keeps its name.
     *
     * files: [{ path: "skills/w/references/x.tpl.md", source: "/r/docs/x.tpl.md", verbatim: true }]
     * // -> { name: "w", files: ["references/x.tpl.md"], verbatim: Set { "<recipe>/skills/w/references/x.tpl.md" } }
     */
    it("should carry the files of a verbatim copy", () => {
        const base = path.join(recipeDir, "skills");
        const copied = path.join(base, "w", "references", "x.tpl.md");
        const own = path.join(base, "w", "SKILL.md");
        const entry = { recipe: "workflow/task-files", dir: recipeDir, kind: "skills", include: ["skills/**"] };
        const { skills } = findSkillsIn({
            contents: [
                {
                    recipe: "workflow/task-files",
                    kind: "skills",
                    entry,
                    files: [
                        { path: "skills/w/SKILL.md", file: own, base },
                        { path: "skills/w/references/x.tpl.md", file: copied, base, source: "/r/docs/x.tpl.md", verbatim: true },
                    ],
                },
            ],
            recipes: [{ id: "workflow/task-files", repo: "fixtures" }],
            include: [],
            project: undefined,
        });

        expect(skills[0]?.files).toEqual(["SKILL.md", "references/x.tpl.md"]);
        expect([...(skills[0]?.verbatim ?? [])]).toEqual([copied]);
        expect(skills[0]?.inline).toBeUndefined();
    });

    /**
     * findSkills should find nothing in a recipe held only as a build dependency: it is fetched and
     * addressable, but its files never enter the project's output.
     *
     * findSkills({ recipes: [{ kind: "depends", ... }] }).skills; // -> []
     */
    it("should find nothing in a build dependency", () => {
        write(path.join(recipeDir, "skills", "greeting", "SKILL.md"), "# hello");

        const { skills } = findSkills({ recipes: [activeRecipe(recipeDir, { kind: "depends" })], contents: standInContents, include: [], project: undefined });

        expect(skills).toEqual([]);
    });

    /**
     * findSkills should ignore content of other kinds: memories and prompts are not copied as skills.
     *
     * // contents: skills, memories, prompts
     * findSkills(...).skills.length; // -> 1
     */
    it("should ignore memories and prompts", () => {
        write(path.join(recipeDir, "skills", "greeting", "SKILL.md"));
        write(path.join(recipeDir, "memories", "notes.md"));
        write(path.join(recipeDir, "prompts", "p.md"));

        const recipe = activeRecipe(recipeDir);

        recipe.manifest.contents = [
            { kind: "skills", include: ["skills/**/*.md"] },
            { kind: "memories", include: ["memories/**/*.md"] },
            { kind: "prompts", include: ["prompts/**/*.md"] },
        ];

        expect(findSkills({ recipes: [recipe], contents: standInContents, include: [], project: undefined }).skills).toHaveLength(1);
    });

    /**
     * findSkills should return nothing when no recipe is active and no directory is included, so a
     * project using no repositories pays nothing.
     *
     * findSkills({ recipes: [], contents: standInContents, include: [], project }); // -> { skills: [], problems: [] }
     */
    it("should return nothing when nothing is active", () => {
        expect(findSkills({ recipes: [], contents: standInContents, include: [], project: projectIn(projectRoot) })).toEqual({ skills: [], problems: [] });
    });

    /**
     * findSkills should list the user's own skill directories after the recipes' skills, resolving
     * relative directories and `${projectRoot}` against the project.
     *
     * findSkills({ include: ["skills", "${projectRoot}/more"], project });
     * // -> [{ name: "mine", origin: "project", ... }, { name: "other", ... }]
     */
    it("should list the user's own skills, relative to the project root", () => {
        write(path.join(projectRoot, "skills", "mine", "SKILL.md"));
        write(path.join(projectRoot, "more", "other", "SKILL.md"));

        const { skills, problems } = findSkills({
            contents: standInContents,
            recipes: [],
            include: ["skills", "${projectRoot}/more"],
            project: projectIn(projectRoot),
        });

        expect(problems).toEqual([]);
        expect(skills.map((skill) => [skill.name, skill.origin, skill.base, skill.files])).toEqual([
            ["mine", "project", path.join(projectRoot, "skills"), ["SKILL.md"]],
            ["other", "project", path.join(projectRoot, "more"), ["SKILL.md"]],
        ]);
        expect(skills[0]!.recipe).toBeUndefined();
    });

    /**
     * findSkills should report, and skip, an included directory that does not exist or uses a
     * variable it cannot know while the config is built.
     *
     * findSkills({ include: ["missing", "${home}/x"], project }).problems;
     * // -> [{ setting: "recipes.skills.include[0]", ... }, { setting: "recipes.skills.include[1]", ... }]
     */
    it("should report included directories it cannot use", () => {
        const { skills, problems } = findSkills({ recipes: [], contents: standInContents, include: ["missing", "${home}/x"], project: projectIn(projectRoot) });

        expect(skills).toEqual([]);
        expect(problems.map((problem) => problem.setting)).toEqual(["recipes.skills.include[0]", "recipes.skills.include[1]"]);
        expect(problems[0]!.message).toContain("not a directory");
        expect(problems[1]!.message).toContain("${projectRoot}");
    });

    /**
     * findSkills should treat a file directly under the base as a skill named after the file, with
     * its extensions removed.
     *
     * // skills/notes.tpl.md
     * findSkills(...).skills[0].name; // -> "notes"
     */
    it("should name a file directly under the base after the file", () => {
        write(path.join(recipeDir, "skills", "notes.tpl.md"));

        const [skill] = findSkills({ recipes: [activeRecipe(recipeDir)], contents: standInContents, include: [], project: undefined }).skills;

        expect(skill).toMatchObject({ name: "notes", dir: path.join(recipeDir, "skills"), files: ["notes.tpl.md"] });
    });
});

describe("resolveProjectDir()", () => {
    /**
     * resolveProjectDir should expand a leading `~` to the home directory, with or without a project.
     *
     * resolveProjectDir("~/skills", project); // -> "/home/me/skills"
     */
    it("should expand a leading tilde to the home directory", () => {
        expect(resolveProjectDir("~/skills", projectIn(projectRoot))).toBe(path.join(os.homedir(), "skills"));
        expect(resolveProjectDir("~/skills", undefined)).toBe(path.join(os.homedir(), "skills"));
    });
});
