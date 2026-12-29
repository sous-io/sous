/**
 * A recipe copies a docs folder from elsewhere in its repository into a skill's `references/`
 * folder, and a subscriber's `sous build` writes those files: with `verbatim: true` byte for byte,
 * names unchanged; without it, processed like the recipe's own files (a `.tpl.` file rendered and
 * renamed, an include line followed). Proven for every way a project uses a recipe (see
 * `test/utils/copies-ways.ts`).
 */

import { afterAll, describe, expect, it } from "vitest";
import { CopiesWorld, WAYS, describeWay, readTree, skillDir, type RepoSpec } from "../utils/copies-ways.js";

/** Per-test budget: each one boots the real CLI up to six times. */
const CLI_TIMEOUT = 180_000;

const world = new CopiesWorld("sous-copies-verbatim-");

afterAll(() => {
  world.cleanup();
});

/** Bytes that are not text: a NUL, a byte UTF-8 cannot start with, a carriage return. */
const BINARY = Uint8Array.from([0x00, 0x01, 0xff, 0xfe, 0x0d, 0x0a, 0x80, 0x7f]);

/** The docs folder every case copies, at its repository paths. */
const DOCS = {
  "docs/x.tpl.md": "Two is {{ 1 | plus: 1 }}.\n",
  "docs/includes.md": "Before.\n@README.md\nAfter.\n",
  "docs/README.md": "The readme.\n",
  "docs/images/logo.bin": BINARY,
};

/** A repository whose recipe copies `docs/` into its skill's references, `verbatim` as given. */
function spec(verbatim: boolean | undefined): RepoSpec {
  return {
    files: DOCS,
    recipes: [
      {
        name: "example",
        manifest: {
          copies: [{ include: ["docs/**/*"], destination: "skills/example/references", ...(verbatim === undefined ? {} : { verbatim }) }],
        },
        files: { "skills/example/SKILL.md": "# Example\n" },
      },
    ],
  };
}

describe("copying a docs folder into a skill's references", () => {
  /**
   * With `verbatim: true` every copied file is written byte for byte under its own name: the
   * `.tpl.` file is not rendered, the include line is left as written, the binary file is
   * unchanged.
   *
   * copies: [{ include: [docs/**\/*], destination: skills/example/references, verbatim: true }]
   * // -> .claude/skills/example/references/x.tpl.md === docs/x.tpl.md, byte for byte
   */
  it.each(WAYS)(
    "should write every copied file byte for byte with verbatim: true (%s)",
    (way) => {
      const setup = world.setUp(way, spec(true));

      expect(readTree(skillDir(setup.project, "example")), describeWay(way)).toEqual({
        "SKILL.md": Buffer.from("# Example\n"),
        "references/x.tpl.md": Buffer.from(DOCS["docs/x.tpl.md"]),
        "references/includes.md": Buffer.from(DOCS["docs/includes.md"]),
        "references/README.md": Buffer.from(DOCS["docs/README.md"]),
        "references/images/logo.bin": Buffer.from(BINARY),
      });
    },
    CLI_TIMEOUT
  );

  /**
   * Without `verbatim`, the copied files are processed like the recipe's own: the `.tpl.` file is
   * rendered and loses `.tpl.`, the include line is replaced by the file it names (found beside
   * the including file at its destination), and the binary file is still copied unchanged.
   *
   * copies: [{ include: [docs/**\/*], destination: skills/example/references }]
   * // -> references/x.md: "Two is 2."; references/includes.md holds "The readme."
   */
  it.each(WAYS)(
    "should render and follow includes in copied files without verbatim (%s)",
    (way) => {
      const setup = world.setUp(way, spec(undefined));
      const tree = readTree(skillDir(setup.project, "example"));

      expect(Object.keys(tree).sort(), describeWay(way)).toEqual(
        ["SKILL.md", "references/README.md", "references/images/logo.bin", "references/includes.md", "references/x.md"]
      );
      expect(tree["references/x.md"]!.toString("utf8")).toBe("Two is 2.\n");
      expect(tree["references/includes.md"]!.toString("utf8")).toMatch(/^Before\.\nThe readme\.\n+After\.\n$/);
      expect(tree["references/images/logo.bin"]).toEqual(Buffer.from(BINARY));
    },
    CLI_TIMEOUT
  );
});
