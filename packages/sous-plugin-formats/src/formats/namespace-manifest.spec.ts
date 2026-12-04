import { describe, it, expect } from "vitest";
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
   * Any other key is a typo and is rejected, naming the file; `x-` keys are
   * accepted and dropped.
   */
  it("should reject an unknown key and drop x- keys", () => {
    expect(() => parseNamespaceManifest({ settings: {} }, SOURCE)).toThrow(
      `Invalid namespace manifest at ${SOURCE}`
    );
    expect(parseNamespaceManifest({ "x-owner": "platform" }, SOURCE)).toEqual({});
  });
});
