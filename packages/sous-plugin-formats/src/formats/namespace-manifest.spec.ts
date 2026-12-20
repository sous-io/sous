import { describe, it, expect } from "vitest";
import { NeedsNewerSousError } from "@sous-io/sous-plugin-api";
import { parseNamespaceManifest } from "./namespace-manifest.js";

/**
 * Unit tests for the namespace manifest (`sous.namespace.yaml`).
 */

const SOURCE = "/repo/recipes/tooling/sous.namespace.yaml";

describe("parseNamespaceManifest()", () => {
  /**
   * A namespace manifest holds a name and a description, both optional.
   *
   * parseNamespaceManifest({ name: "tooling", description: "Team tools." }, SOURCE);
   * // -> the same object
   */
  it("should accept a name and a description, each optional", () => {
    expect(parseNamespaceManifest({ name: "tooling", description: "Team tools." }, SOURCE)).toEqual({
      name: "tooling",
      description: "Team tools.",
    });
    expect(parseNamespaceManifest({}, SOURCE)).toEqual({});
  });

  /**
   * The name is a namespace name, so it must be kebab-case.
   */
  it("should reject a name that is not kebab-case", () => {
    expect(() => parseNamespaceManifest({ name: "Team Tools" }, SOURCE)).toThrow(
      "namespace name must be lowercase kebab-case"
    );
  });

  /**
   * Any other key is dropped and reported; an `x-` key is dropped and never
   * reported.
   *
   * parseNamespaceManifest({ settings: {}, "x-owner": "platform" }, SOURCE, onIgnored);
   * // -> {}, and onIgnored receives only { path: "settings", kind: "key" }
   */
  it("should drop an unknown key and report it, and drop x- keys silently", () => {
    const ignored: unknown[] = [];
    expect(parseNamespaceManifest({ settings: {}, "x-owner": "platform" }, SOURCE, (item) => ignored.push(item))).toEqual({});
    expect(ignored).toEqual([{ path: "settings", kind: "key", reason: "this version of Sous does not know the key 'settings'" }]);
  });

  /**
   * A namespace manifest may say which format version it is written in; one
   * newer than this Sous reads is refused.
   */
  it("should read its own format version and refuse a newer one", () => {
    expect(parseNamespaceManifest({ formatVersion: 1, name: "tooling" }, SOURCE)).toEqual({ formatVersion: 1, name: "tooling" });
    expect(() => parseNamespaceManifest({ formatVersion: 2 }, SOURCE)).toThrow(NeedsNewerSousError);
  });
});
