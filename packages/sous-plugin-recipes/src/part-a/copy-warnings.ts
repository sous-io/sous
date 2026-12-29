/**
 * The `recipes.copy-warnings` contributor: a build warns, through the reporter the command layer
 * supplies (`config.warn`), about two of the problems `recipes.copies` reports as data: two files
 * at one landing path (with both sources), and an installed recipe built without its copied
 * files because an older Sous released it. It adds nothing to the config, and lists nothing when
 * no recipe has copies.
 *
 * ```text
 * warning: recipes.copy-warnings: In the recipe acme/widget, the copied file 'docs/x.md' (copies[0]) replaces the recipe's own file 'references/x.md'.
 * ```
 */

import type { ContributorDefinition, ServiceReader } from "@sous-io/sous-plugin-api";
import { MANIFESTS_CONTRIBUTOR } from "./manifests.js";

/** The contributor's id. */
export const COPY_WARNINGS_CONTRIBUTOR = "recipes.copy-warnings";

/** The `recipes.copy-warnings` contributor. */
export function copyWarningsContributor(services: Pick<ServiceReader, "get">): ContributorDefinition {
    return {
        id: COPY_WARNINGS_CONTRIBUTOR,
        after: [MANIFESTS_CONTRIBUTOR],

        contribute(config) {
            // Copies hold plain values, the same in every harness's build, so the build with no
            // harness warns for all of them.
            if (config.harness.id !== "") {
                return;
            }

            const copies = services.get("recipes.copies");

            for (const problem of copies.problems(config)) {
                if (problem.kind !== "unmatched") {
                    config.warn(problem.message);
                }
            }
        },
    };
}
