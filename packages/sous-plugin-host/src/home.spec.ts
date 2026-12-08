import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { expandHome, homeDirectory } from "./home.js";

describe("homeDirectory()", () => {
    /**
     * homeDirectory reads HOME, then USERPROFILE, and treats a blank value as unset.
     *
     * homeDirectory({ HOME: "", USERPROFILE: "C:\\Users\\me" }); // -> "C:\\Users\\me"
     */
    it("should read HOME, then USERPROFILE, skipping blank values", () => {
        expect(homeDirectory({ HOME: "/home/me", USERPROFILE: "/other" })).toBe("/home/me");
        expect(homeDirectory({ HOME: " ", USERPROFILE: "/profile" })).toBe("/profile");
    });

    /**
     * Without either variable, the operating system's home directory is used.
     *
     * homeDirectory({}); // -> os.homedir()
     */
    it("should fall back to the operating system's home directory", () => {
        expect(homeDirectory({})).toBe(os.homedir());
        expect(homeDirectory()).toBe(os.homedir());
    });
});

describe("expandHome()", () => {
    /**
     * A lone `~` and a leading `~/` or `~\` are expanded.
     *
     * expandHome("~/notes", "/home/me"); // -> "/home/me/notes"
     */
    it("should expand a lone tilde and a leading tilde segment", () => {
        expect(expandHome("~", "/home/me")).toBe("/home/me");
        expect(expandHome("~/notes/tasks", "/home/me")).toBe(path.join("/home/me", "notes/tasks"));
        expect(expandHome("~\\notes", "/home/me")).toBe(path.join("/home/me", "notes"));
    });

    /**
     * Anything else is returned exactly as written.
     *
     * expandHome("~other/x", "/home/me"); // -> "~other/x"
     */
    it("should leave every other path unchanged", () => {
        for (const value of ["~other/x", "notes/~", "./~/x", "/abs/~/x", "", "${projectRoot}/x"]) {
            expect(expandHome(value, "/home/me")).toBe(value);
        }
    });

    /**
     * Without a home directory, the operating system's is used.
     *
     * expandHome("~/x"); // -> path.join(os.homedir(), "x")
     */
    it("should default to the operating system's home directory", () => {
        expect(expandHome("~/x")).toBe(path.join(os.homedir(), "x"));
    });
});
