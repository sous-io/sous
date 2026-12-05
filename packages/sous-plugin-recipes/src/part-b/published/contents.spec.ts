import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { hostGlobs } from "@sous-io/sous-plugin-host";
import { describeContents, gitObjectId, itemName } from "./contents.js";

describe("gitObjectId()", () => {
    /**
     * The id is the one git gives the same bytes, so a working tree and a tag's listing agree.
     *
     * gitObjectId(Buffer.from("hello\n")); // -> "ce013625030ba8dba906f756967f9e9ca394464a"
     */
    it("should give the id git gives the same bytes", () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sous-object-id-"));

        try {
            const file = path.join(dir, "a.txt");

            fs.writeFileSync(file, "hello\nwith ünïcode\n");

            expect(gitObjectId(fs.readFileSync(file))).toBe(execFileSync("git", ["hash-object", file], { encoding: "utf8" }).trim());
            expect(gitObjectId(Buffer.from("hello\n"))).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe("itemName()", () => {
    /**
     * A skill is its folder (or a lone file without its extensions), a memory or a prompt its path
     * without extensions, any other kind its path with `.tpl.` removed.
     */
    it("should name an item by its kind's rule", () => {
        expect(itemName("skills", "resume-task/SKILL.tpl.md")).toBe("resume-task");
        expect(itemName("skills", "quick.md")).toBe("quick");
        expect(itemName("memories", "rules/task-files.tpl.md")).toBe("rules/task-files");
        expect(itemName("prompts", "review.md")).toBe("review");
        expect(itemName("config", "layers/team.tpl.yaml")).toBe("layers/team.yaml");
    });
});

describe("describeContents()", () => {
    const files = new Map([
        ["sous.recipe.yaml", "1".repeat(40)],
        ["skills/resume-task/SKILL.md", "2".repeat(40)],
        ["skills/resume-task/references/notes.md", "3".repeat(40)],
        ["skills/start-task/SKILL.tpl.md", "4".repeat(40)],
        ["memories/task-file-rules.md", "5".repeat(40)],
        ["memories/draft.md", "6".repeat(40)],
    ]);
    const manifest = {
        contents: [
            { kind: "skills", include: ["skills/**/*"] },
            { kind: "memories", include: ["memories/*.md"], exclude: ["memories/draft.md"] },
            { $if: { expr: "vars.extra", then: { kind: "prompts", include: [{ $inline: "Hi.", path: "prompts/hello.md" }] } } },
        ],
    } as never;

    /**
     * Each item is listed once, by kind then name, every branch of an expression included, with
     * excluded files and files no group covers left out.
     *
     * describeContents(globs, manifest, files).map(({ kind, name }) => `${kind}:${name}`);
     * // -> ["memories:task-file-rules", "prompts:hello", "skills:resume-task", "skills:start-task"]
     */
    it("should list every item a version installs, by kind then name", () => {
        const items = describeContents(hostGlobs, manifest, files);

        expect(items.map((entry) => `${entry.kind}:${entry.name}`)).toEqual(["memories:task-file-rules", "prompts:hello", "skills:resume-task", "skills:start-task"]);
        expect(items.every((entry) => /^sha256-[0-9a-f]{64}$/.test(entry.hash))).toBe(true);
    });

    /**
     * An item's hash changes with any of its own files and with nothing else.
     *
     * describeContents(..., files with references/notes.md changed);
     * // -> resume-task's hash differs; start-task's is the same
     */
    it("should change an item's hash only when its own files change", () => {
        const before = describeContents(hostGlobs, manifest, files);
        const after = describeContents(hostGlobs, manifest, new Map([...files, ["skills/resume-task/references/notes.md", "9".repeat(40)]]));
        const hashOf = (items: typeof before, name: string) => items.find((entry) => entry.name === name)!.hash;

        expect(hashOf(after, "resume-task")).not.toBe(hashOf(before, "resume-task"));
        expect(hashOf(after, "start-task")).toBe(hashOf(before, "start-task"));
        expect(hashOf(after, "task-file-rules")).toBe(hashOf(before, "task-file-rules"));
    });
});
