/**
 * The contract of sous-plugin-bun: one `package-manager` entity, `bun`, that detects Bun, lists
 * installed packages and plans installs. It declares no services, intents or events of its own.
 */

import type {} from "@sous-io/sous-plugin-host/types";
import type { PackageManagerEntity } from "@sous-io/sous-plugin-update/types";

/** The id of the `package-manager` entity this plugin adds. */
export type BunManagerId = "bun";

/** The entity, as this plugin adds it. */
export type BunPackageManager = PackageManagerEntity & { id: BunManagerId };
