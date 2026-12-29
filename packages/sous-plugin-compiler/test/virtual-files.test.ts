/**
 * Virtual files through the real compile path: files `compiler.file-lookup` places at paths where
 * nothing is on disk, read from real files elsewhere, and `verbatim` sources. The lookup is a fake
 * over a map; the real files sit in the test's temporary project, under `repo/` (standing in for
 * the recipe's repository) and `recipes/acme/widget/` (the recipe's own folder).
 */

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JsonObject } from "@sous-io/sous-plugin-api";
import type { CompilerFileLookup, NamespaceResolver, VirtualFile } from "../src/types.js";
import { errorsOf, makeCompiler, makeProject, type TestCompiler, type TestProject } from "./helpers.js";
import { StaticNamespaceResolver } from "./namespace-resolver.js";

/** A lookup over a map of virtual paths to their real files; entries can be added and removed between builds. */
class FakeFileLookup implements CompilerFileLookup {
    readonly files = new Map<string, VirtualFile>();
    /** Every path the compiler asked about, in order. */
    readonly asked: string[] = [];

    place(virtualPath: string, realPath: string, verbatim = false): string {
        this.files.set(path.resolve(virtualPath), { realPath: path.resolve(realPath), verbatim });

        return path.resolve(virtualPath);
    }

    virtualFile(file: string): VirtualFile | undefined {
        this.asked.push(file);

        return this.files.get(file);
    }

    virtualFilesUnder(dir: string): string[] {
        return [...this.files.keys()].filter((file) => file.startsWith(dir + path.sep));
    }
}

let project: TestProject;
let lookup: FakeFileLookup;

beforeEach(() => {
    project = makeProject();
    lookup = new FakeFileLookup();
});

afterEach(() => {
    project.remove();
});

const write = (rel: string, content: string | Buffer) => {
    const full = project.at(rel);

    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);

    return full;
};
const at = (rel: string) => project.at(rel);
const read = (rel: string) => fs.readFileSync(at(rel), "utf8");

/** The recipe folder, and the folder the copied docs are placed at inside it. */
const RECIPE = "recipes/acme/widget";
const DOCS = `${RECIPE}/skills/w/references/docs`;

/** Places a real file of the repository at a path under the recipe's docs folder. */
function placeDoc(name: string, content: string | Buffer, verbatim = false): string {
    return lookup.place(at(`${DOCS}/${name}`), write(`repo/docs/${name}`, content), verbatim);
}

/** An engine whose compilation config can change between builds, with the lookup registered. */
async function compilerFor(compilation: () => JsonObject, options: { resolver?: NamespaceResolver; vars?: Record<string, string> } = {}): Promise<TestCompiler> {
    return makeCompiler(project, {
        config: () => ({ ...(options.vars ? { _vars: options.vars } : {}), compilation: compilation() }),
        register(sous) {
            sous.services.add("compiler.file-lookup", () => lookup);

            if (options.resolver !== undefined) {
                const resolver = options.resolver;

                sous.services.add("compiler.namespace-resolver", () => resolver);
            }
        },
    });
}

/** Compiles one target per entry, each to `out/<name>` (or `out/` mirrored for a `destinationDir`). */
async function compileTargets(targets: JsonObject[], options: { resolver?: NamespaceResolver; vars?: Record<string, string> } = {}) {
    const compiler = await compilerFor(() => ({ targets }), options);
    const result = await compiler.compile();

    return { compiler, result };
}

/** A resolver over the recipe `acme/widget` (declaring nothing) and `acme/other`. */
function recipes(): StaticNamespaceResolver {
    return new StaticNamespaceResolver({ recipes: { "acme/widget": at(RECIPE), "acme/other": at("recipes/acme/other") } });
}

describe("a virtual file compiled as a target", () => {
    /**
     * A target whose entry point is a virtual path reads the real file's bytes, and the compile
     * lists the real file among the files it read.
     *
     * entryPoint: <recipe>/skills/w/references/docs/install.md -> repo/docs/install.md
     * // -> out/install.md holds "# Install"
     */
    it("should compile a plain virtual file from its real file", async () => {
        const source = placeDoc("install.md", "# Install\n");
        const { result } = await compileTargets([{ entryPoint: source, outputs: [{ destinationFile: at("out/install.md") }] }]);

        expect(errorsOf(result)).toBe("");
        expect(read("out/install.md")).toBe("# Install\n");
        expect(fs.existsSync(source)).toBe(false);
        expect(result.included).toContain(fs.realpathSync(at("repo/docs/install.md")));
        expect(result.included).not.toContain(source);
    });

    /**
     * A virtual `.tpl.` file renders, and its output name loses `.tpl.` as a real one's does.
     * `sousTemplatePath` is the virtual path.
     *
     * entryPoint: docs/guide.tpl.md ("{{ name }} at {{ sousTemplatePath }}"), destinationDir: out
     * // -> out/guide.md holds "Widget at <virtual path>"
     */
    it("should render a virtual template and take .tpl. out of its output name", async () => {
        const source = placeDoc("guide.tpl.md", "{{ name }} at {{ sousTemplatePath }}\n");
        const { result } = await compileTargets([{ entryPoint: source, globBase: at(DOCS), outputs: [{ destinationDir: at("out") }] }], { vars: { name: "Widget" } });

        expect(errorsOf(result)).toBe("");
        expect(read("out/guide.md")).toBe(`Widget at ${source}\n`);
    });

    /**
     * A binary virtual file is copied byte for byte.
     *
     * entryPoint: docs/logo.png (bytes 0x89 0x50 0xff 0x00 ...) -> out/logo.png, the same bytes
     */
    it("should copy a binary virtual file byte for byte", async () => {
        const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0x00, 0x01, 0xc3]);
        const source = placeDoc("logo.png", bytes);
        const { result } = await compileTargets([{ entryPoint: source, outputs: [{ destinationFile: at("out/logo.png") }] }]);

        expect(errorsOf(result)).toBe("");
        expect(fs.readFileSync(at("out/logo.png")).equals(bytes)).toBe(true);
    });

    /**
     * A virtual file whose real file is missing fails with an error naming both paths.
     *
     * // -> "File not found: <virtual path> (copied from <real path>)"
     */
    it("should name the virtual path and its real file when the real file is missing", async () => {
        const source = lookup.place(at(`${DOCS}/gone.md`), at("repo/docs/gone.md"));
        const { result } = await compileTargets([{ entryPoint: source, outputs: [{ destinationFile: at("out/gone.md") }] }]);

        expect(result.ok).toBe(false);
        expect(errorsOf(result)).toContain(`File not found: ${source} (copied from ${at("repo/docs/gone.md")})`);
    });

    /**
     * Watch mode's partial rebuild picks the target of a virtual file when its real file changed.
     *
     * compile({ changedFiles: ["repo/docs/install.md"] }) // -> compiles the target reading it
     */
    it("should select the target of a virtual file by a change to its real file", async () => {
        const source = placeDoc("install.md", "# Install\n");
        write("other.md", "other\n");
        const compiler = await compilerFor(() => ({
            targets: [
                { id: "copied", entryPoint: source, outputs: [{ destinationFile: at("out/install.md") }] },
                { id: "own", entryPoint: at("other.md"), outputs: [{ destinationFile: at("out/other.md") }] },
            ],
        }));
        const result = await compiler.compile({ changedFiles: [at("repo/docs/install.md")] });

        expect(result.outputs.map((output) => output.file)).toEqual([at("out/install.md")]);
    });
});

describe("a real template including a virtual file", () => {
    /**
     * An include line naming a virtual path by a relative path resolves to the virtual file.
     *
     * <recipe>/skills/w/SKILL.md: "@references/docs/install.md" // -> the real file's text
     */
    it("should include a virtual file by a relative path", async () => {
        placeDoc("install.md", "Install steps.");
        const entry = write(`${RECIPE}/skills/w/SKILL.md`, "# W\n\n@references/docs/install.md\n");
        const { result } = await compileTargets([{ entryPoint: entry, outputs: [{ destinationFile: at("out/SKILL.md") }] }]);

        expect(errorsOf(result)).toBe("");
        expect(read("out/SKILL.md")).toBe("# W\n\nInstall steps.\n");
        expect(result.included).toContain(fs.realpathSync(at("repo/docs/install.md")));
    });

    /**
     * A recipe reference reaches a virtual file inside the recipe, although its real file is outside
     * the recipe folder.
     *
     * project template: "@~acme/widget/skills/w/references/docs/install.md" // -> included
     */
    it("should include a virtual file by a recipe reference", async () => {
        placeDoc("install.md", "Install steps.");
        const entry = write("project.md", "@~acme/widget/skills/w/references/docs/install.md\n");
        const { result } = await compileTargets([{ entryPoint: entry, outputs: [{ destinationFile: at("out/project.md") }] }], { resolver: recipes() });

        expect(errorsOf(result)).toBe("");
        expect(read("out/project.md")).toBe("Install steps.\n");
    });

    /**
     * `{% render %}` of a virtual path renders the real file's text as a template.
     *
     * SKILL.tpl.md: '{% render "references/docs/part.tpl.md" %}' with part "Hi {{ who }}" -> "Hi you"
     */
    it("should render a virtual file through a Liquid render", async () => {
        placeDoc("part.tpl.md", "Hi {{ who }}");
        const entry = write(`${RECIPE}/skills/w/SKILL.tpl.md`, '{% render "references/docs/part.tpl.md", who: "you" %}\n');
        const { result } = await compileTargets([{ entryPoint: entry, outputs: [{ destinationFile: at("out/SKILL.md") }] }]);

        expect(errorsOf(result)).toBe("");
        expect(read("out/SKILL.md")).toBe("Hi you\n");
    });

    /**
     * A glob include matches the real and the virtual files of a folder together, in the include
     * order (a folder's own files first, `_` first, case ignored).
     *
     * references/docs/ holds real b.md and _intro.md, virtual a.md, C.md and deep/z.md
     * "@references/docs/**\/*.md" // -> _intro, a, b, C, deep/z
     */
    it("should merge real and virtual files in a glob include, in include order", async () => {
        write(`${DOCS}/b.md`, "B");
        write(`${DOCS}/_intro.md`, "INTRO");
        placeDoc("a.md", "A");
        placeDoc("C.md", "C");
        placeDoc("deep/z.md", "Z");
        const entry = write(`${RECIPE}/skills/w/SKILL.md`, "@references/docs/**/*.md\n");
        const { result } = await compileTargets([{ entryPoint: entry, outputs: [{ destinationFile: at("out/SKILL.md") }] }]);

        expect(errorsOf(result)).toBe("");
        expect(read("out/SKILL.md")).toBe("INTRO\nA\nB\nC\nZ\n");
    });

    /**
     * The `getFiles` and `listFiles` tags list virtual files beside real ones.
     *
     * {% listFiles root="<docs>" relative="true" %} // -> "- a.md\n- b.md"
     */
    it("should list virtual files in the listFiles and getFiles tags", async () => {
        write(`${DOCS}/b.md`, "B");
        placeDoc("a.md", "A");
        const entry = write(
            "list.tpl.md",
            `{% listFiles root="${at(DOCS)}" relative="true" %}\n{% getFiles found root="${at(DOCS)}" include="a.md" %}{% for f in found %}{{ f.path }}{% endfor %}\n`,
        );
        const { result } = await compileTargets([{ entryPoint: entry, outputs: [{ destinationFile: at("out/list.md") }] }]);

        expect(errorsOf(result)).toBe("");
        expect(read("out/list.md")).toBe(`- a.md\n- b.md\n${at(`${DOCS}/a.md`)}\n`);
    });
});

describe("a virtual file's own includes", () => {
    /**
     * A virtual file's relative includes resolve from its virtual folder: a virtual neighbor and a
     * real file beside its virtual path, never the files beside its real file.
     *
     * docs/guide.md: "@next.md\n@local.md"; next.md virtual, local.md real in the docs folder;
     * repo/docs/local.md also exists // -> the docs folder's local.md
     */
    it("should resolve relative includes from the virtual folder", async () => {
        const source = placeDoc("guide.md", "@next.md\n@local.md\n");
        placeDoc("next.md", "NEXT");
        write(`${DOCS}/local.md`, "LOCAL BESIDE THE VIRTUAL PATH");
        write("repo/docs/local.md", "LOCAL BESIDE THE REAL FILE");
        const { result } = await compileTargets([{ entryPoint: source, outputs: [{ destinationFile: at("out/guide.md") }] }]);

        expect(errorsOf(result)).toBe("");
        expect(read("out/guide.md")).toBe("NEXT\nLOCAL BESIDE THE VIRTUAL PATH\n");
    });

    /**
     * A virtual template's `{% render %}` resolves relative paths from its virtual folder too.
     *
     * docs/page.tpl.md: '{% render "next.md" %}' // -> the virtual next.md
     */
    it("should render relative paths from the virtual folder", async () => {
        const source = placeDoc("page.tpl.md", '{% render "next.md" %}\n');
        write("repo/docs/next.md", "BESIDE THE REAL FILE");
        lookup.place(at(`${DOCS}/next.md`), write("repo/elsewhere/next.md", "NEXT"));
        const { result } = await compileTargets([{ entryPoint: source, outputs: [{ destinationFile: at("out/page.md") }] }]);

        expect(errorsOf(result)).toBe("");
        expect(read("out/page.md")).toBe("NEXT\n");
    });

    /**
     * The namespace resolver is asked about a virtual file by its virtual path, so the file counts
     * as part of its recipe: a recipe that does not declare `acme/other` may not reach it, although
     * the real file, outside every recipe, would be a project file that may.
     *
     * docs/guide.md: "@~acme/other/x.md" // -> not-a-dependency error
     */
    it("should ask the namespace resolver with the virtual path", async () => {
        write("recipes/acme/other/x.md", "OTHER");
        const source = placeDoc("guide.md", "@~acme/other/x.md\n");
        const { result } = await compileTargets([{ entryPoint: source, outputs: [{ destinationFile: at("out/guide.md") }] }], { resolver: recipes() });

        expect(result.ok).toBe(false);
        expect(errorsOf(result)).toContain(`The recipe "acme/widget" does not declare "acme/other" as a dependency.`);
        expect(lookup.asked).toContain(source);
    });
});

describe("a virtual file at the path of a real file", () => {
    /**
     * A virtual file wins over a real file at the same path, as a target and as an include, and a
     * glob lists the path once.
     *
     * docs/same.md real ("RECIPE'S OWN") and virtual ("COPIED") // -> "COPIED" everywhere
     */
    it("should shadow the real file", async () => {
        write(`${DOCS}/same.md`, "RECIPE'S OWN");
        const source = placeDoc("same.md", "COPIED");
        const entry = write(`${RECIPE}/skills/w/SKILL.md`, "@references/docs/same.md\n@references/docs/*.md\n");
        const { result } = await compileTargets([
            { entryPoint: source, outputs: [{ destinationFile: at("out/same.md") }] },
            { entryPoint: entry, outputs: [{ destinationFile: at("out/SKILL.md") }] },
        ]);

        expect(errorsOf(result)).toBe("");
        expect(read("out/same.md")).toBe("COPIED");
        expect(read("out/SKILL.md")).toBe("COPIED\nCOPIED\n");
    });
});

describe("the escapes-recipe check", () => {
    /**
     * A recipe reference to a virtual file inside the recipe is accepted although its real file is
     * outside the recipe, and a real link inside the recipe that leaves it is still refused.
     *
     * "@~acme/widget/skills/w/references/docs/*.md" // -> the virtual file
     * "@~acme/widget/leak.md" (a link to repo/secret.md) // -> escapes-recipe
     */
    it("should accept a virtual file and still refuse a real escape", async () => {
        placeDoc("install.md", "INSTALL");
        fs.mkdirSync(at(RECIPE), { recursive: true });
        fs.symlinkSync(write("repo/secret.md", "SECRET"), at(`${RECIPE}/leak.md`));
        const good = write("good.md", "@~acme/widget/skills/w/references/docs/*.md\n");
        const bad = write("bad.md", "@~acme/widget/leak.md\n");
        const { result } = await compileTargets(
            [
                { entryPoint: good, outputs: [{ destinationFile: at("out/good.md") }] },
                { entryPoint: bad, outputs: [{ destinationFile: at("out/bad.md") }] },
            ],
            { resolver: recipes() },
        );

        expect(read("out/good.md")).toBe("INSTALL\n");
        expect(fs.existsSync(at("out/bad.md"))).toBe(false);
        expect(errorsOf(result)).toContain(`The reference "~acme/widget/leak.md" points outside the recipe "acme/widget".`);
    });
});

describe("verbatim", () => {
    /**
     * A `verbatim` target keeps `.tpl.` in its output name, does not render, leaves include lines
     * alone, and writes the source's bytes exactly.
     *
     * entryPoint: docs/raw.tpl.md ("{{ name }}\r\n@other.md\r\n"), verbatim: true // -> out/raw.tpl.md, the same bytes
     */
    it("should write a verbatim target byte for byte under its own name", async () => {
        const text = "---\ntitle: x\n---\n{{ name }}\r\n@other.md\r\n{% if x %}\n";
        const source = placeDoc("raw.tpl.md", text, true);
        placeDoc("other.md", "OTHER");
        const { result } = await compileTargets([{ entryPoint: source, verbatim: true, globBase: at(DOCS), outputs: [{ destinationDir: at("out") }] }], { vars: { name: "Widget" } });

        expect(errorsOf(result)).toBe("");
        expect(fs.existsSync(at("out/raw.md"))).toBe(false);
        expect(fs.readFileSync(at("out/raw.tpl.md")).equals(Buffer.from(text))).toBe(true);
    });

    /**
     * A real file in a `verbatim` target is treated the same way: verbatim belongs to the target, not
     * only to the lookup.
     *
     * entryPoint: notes.tpl.md (real), verbatim: true // -> out/notes.tpl.md, unrendered
     */
    it("should treat a real file of a verbatim target as verbatim", async () => {
        const source = write("notes.tpl.md", "{{ name }} @x.md\n@x.md\n");
        write("x.md", "X");
        const { result } = await compileTargets([{ entryPoint: source, verbatim: true, outputs: [{ destinationDir: at("out") }] }], { vars: { name: "Widget" } });

        expect(errorsOf(result)).toBe("");
        expect(read("out/notes.tpl.md")).toBe("{{ name }} @x.md\n@x.md\n");
    });

    /**
     * A template that includes a file the lookup reports as verbatim gets its text as written (its
     * frontmatter, its Liquid and its include lines kept), by an include line and by `{% render %}`.
     *
     * SKILL.tpl.md: "@references/docs/v.md\n{% render 'references/docs/v.md' %}" // -> v.md's text, twice (the include line keeps its own line break)
     */
    it("should include a verbatim file's text as written", async () => {
        const text = "---\nkind: doc\n---\n{{ name }} {% raw %}\n@other.md\n";
        placeDoc("v.md", text, true);
        placeDoc("other.md", "OTHER");
        const entry = write(`${RECIPE}/skills/w/SKILL.tpl.md`, `[{{ name }}]\n@references/docs/v.md\n{% render "references/docs/v.md" %}`);
        const { result } = await compileTargets([{ entryPoint: entry, outputs: [{ destinationFile: at("out/SKILL.md") }] }], { vars: { name: "Widget" } });

        expect(errorsOf(result)).toBe("");
        expect(read("out/SKILL.md")).toBe(`[Widget]\n${text}\n${text}`);
    });

    /**
     * Turning `verbatim` on for an unchanged source writes the output again: the source hash
     * records it.
     *
     * build 1: page.md "@x.md" -> "X"; build 2, verbatim: true -> "@x.md"
     */
    it("should write the output again when verbatim is turned on", async () => {
        const source = write("page.md", "@x.md\n");
        write("x.md", "X");
        let verbatim = false;
        const compiler = await compilerFor(() => ({ targets: [{ entryPoint: source, ...(verbatim ? { verbatim: true } : {}), outputs: [{ destinationFile: at("out/page.md") }] }] }));

        await compiler.compile();
        expect(read("out/page.md")).toBe("X\n");

        verbatim = true;
        await compiler.rebuild();
        await compiler.compile();
        expect(read("out/page.md")).toBe("@x.md\n");
    });
});

describe("a virtual file that disappears", () => {
    /**
     * When a virtual file is gone and the plugin that made its target no longer makes it, the
     * output written for it is pruned, as for any target nobody produces.
     *
     * build 1: virtual install.md -> out/install.md; build 2: gone // -> prune removes out/install.md
     */
    it("should prune the output of a virtual file that is gone", async () => {
        const source = placeDoc("install.md", "# Install\n");
        const compiler = await compilerFor(() => ({
            targets: [...lookup.files.keys()].map((file) => ({ entryPoint: file, outputs: [{ destinationFile: at(`out/${path.basename(file)}`) }] })),
        }));

        await compiler.compile();
        expect(fs.existsSync(at("out/install.md"))).toBe(true);

        lookup.files.delete(source);
        await compiler.rebuild();
        await compiler.compile();

        const pruned = await compiler.prune();

        expect(pruned.removed).toEqual([at("out/install.md")]);
        expect(fs.existsSync(at("out/install.md"))).toBe(false);
    });
});
