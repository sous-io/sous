import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { formatOf } from "@sous-io/sous-plugin-config-files";
import { makeTmpDir, type TmpDir } from "../test/helpers.js";
import { confdApplyOrder, listConfdFiles, orderLayerFiles } from "./files.js";

const loader = { formatOf };
const bytewise = (left: string, right: string): number => Buffer.compare(Buffer.from(left), Buffer.from(right));

let tmp: TmpDir;

beforeEach(() => {
    tmp = makeTmpDir("sous-layer-files-");
});

afterEach(() => {
    tmp.cleanup();
});

/** Writes an empty file (or a folder, for a name ending in `/`) under the temporary folder. */
function make(...relatives: string[]): void {
    for (const relative of relatives) {
        const full = path.join(tmp.path, relative);

        if (relative.endsWith("/")) {
            fs.mkdirSync(full, { recursive: true });
        } else {
            fs.mkdirSync(path.dirname(full), { recursive: true });
            fs.writeFileSync(full, "{}");
        }
    }
}

describe("confdApplyOrder()", () => {
    /**
     * confdApplyOrder should add the leading number to 90000, hold it at 9999, and give 90500 to a
     * name with none.
     *
     * confdApplyOrder("610-mac.jsonc"); // -> 90610
     */
    it("should order by the number a name starts with", () => {
        expect(confdApplyOrder("610-mac.jsonc")).toBe(90610);
        expect(confdApplyOrder("local.jsonc")).toBe(90500);
        expect(confdApplyOrder("12345-big.jsonc")).toBe(99999);
    });
});

describe("orderLayerFiles()", () => {
    /**
     * orderLayerFiles should expand a folder to the files directly inside it, skip unknown formats,
     * dot files and sub-folders, keep patch files, and order by number, then bytewise by name.
     *
     * orderLayerFiles(["conf.d"]) // conf.d: 10-early.json, 2-late.json, notes.md, sub/, z.jsonc
     * // -> 2-late.json, 10-early.json, z.jsonc
     */
    it("should list, filter and order a folder's files the way conf.d does", () => {
        make("d/10-early.json", "d/2-late.json", "d/notes.md", "d/.hidden.json", "d/sub/", "d/sub/30-deep.json", "d/z.jsonc", "d/720-x.patch.json", "d/b.yaml");

        const files = orderLayerFiles([path.join(tmp.path, "d")], loader, bytewise);

        expect(files.map((file) => file.name)).toEqual(["2-late.json", "10-early.json", "b.yaml", "z.jsonc", "720-x.patch.json"]);
        expect(files[0]).toEqual({ name: "2-late.json", path: path.join(tmp.path, "d", "2-late.json"), format: "json", applyOrder: 90002 });
        expect(files.at(-1)!.format).toBe("patch-json");
    });

    /**
     * orderLayerFiles should take single files and folders together, list a file named twice once,
     * order same-named files from different folders by path, and ignore a missing path.
     *
     * orderLayerFiles(["a/", "b/50-x.json", "a/50-x.json", "missing"]) // -> a/50-x.json, b/50-x.json
     */
    it("should merge files and folders, dropping repeats and missing paths", () => {
        make("a/50-x.json", "b/50-x.json", "b/README.md");

        const files = orderLayerFiles([path.join(tmp.path, "b", "50-x.json"), path.join(tmp.path, "a"), path.join(tmp.path, "a", "50-x.json"), path.join(tmp.path, "missing")], loader, bytewise);

        expect(files.map((file) => file.path)).toEqual([path.join(tmp.path, "a", "50-x.json"), path.join(tmp.path, "b", "50-x.json")]);
    });
});

describe("listConfdFiles()", () => {
    /**
     * listConfdFiles should give conf.d's files in apply order, each with its contributor id and
     * whether sous manages it.
     *
     * listConfdFiles(confDir) // -> [{ name: "20-a.json", contributor: "confd/20-a.json", managed: false, ... }, ...]
     */
    it("should give conf.d's files in apply order with contributor ids", () => {
        make("conf.d/510-subscriptions.jsonc", "conf.d/20-a.json");

        expect(listConfdFiles(path.join(tmp.path, "conf.d"), loader, bytewise).map((file) => [file.name, file.contributor, file.managed])).toEqual([
            ["20-a.json", "confd/20-a.json", false],
            ["510-subscriptions.jsonc", "confd/510-subscriptions.jsonc", true],
        ]);
        expect(listConfdFiles(undefined, loader, bytewise)).toEqual([]);
    });
});
