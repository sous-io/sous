/**
 * Where the ladder's inputs come from: the names service, the env files, the engine's environment
 * and the `varMappings` config key. One place builds a ladder, so the services, the
 * `variable-source` entity and the intents read answers the same way.
 */

import type { Environment, ServiceReader } from "@sous-io/sous-plugin-api";
import type { VariableDefinition } from "@sous-io/sous-plugin-formats/types";
import type {} from "@sous-io/sous-plugin-overrides/types";
import type { ConfigLookup } from "@sous-io/sous-plugin-variables/types";
import { Ladder, layersFrom } from "./ladder.js";
import type { AnswerFile } from "./types.js";

/** What building a ladder reads. */
export interface LadderInputs {
    readonly services: Pick<ServiceReader, "get" | "has">;
    readonly env: Environment;
    readonly config: ConfigLookup;
    /**
     * The env override values, when the caller has them; otherwise the `overrides` service is
     * asked. Pass `{}` while the config is being built, when that service cannot be used: the
     * values are in `env` already, so only the source a report names for them changes.
     */
    readonly overrides?: Readonly<Record<string, string>>;
}

/** A new ladder over the env files as they are now, the env overrides and the mapping records in the config. */
export function buildLadder(inputs: LadderInputs): Ladder {
    const files = inputs.services.has("config-files.env") ? inputs.services.get("config-files.env").readSync() : undefined;
    const overrides = inputs.overrides ?? (inputs.services.has("overrides") ? inputs.services.get("overrides").envValues().values : {});

    return new Ladder(inputs.services.get("variables.names"), layersFrom(files, inputs.env, overrides), inputs.config.get<Record<string, string>>("varMappings") ?? {});
}

/**
 * Where a definition's answer goes when the run names no place: a shared answer in the committed
 * `.sous/.env` (`--for-everyone`), and a secret or local one in the override for this project
 * (`--for-me`), which stays on this machine and follows the project into every checkout.
 */
export function answerFileFor(definition: Pick<VariableDefinition, "secret" | "scope">): AnswerFile {
    return definition.secret || definition.scope === "local" ? "override" : "shared";
}

/** What is shown for a variable nothing has answered. */
export const UNANSWERED_VALUE = "(unanswered)";

/** A value as it may be shown: a secret never is, so no recording or scrollback leaks one. */
export function displayValue(value: string | undefined, secret: boolean, hidden: string): string {
    if (value === undefined) {
        return UNANSWERED_VALUE;
    }

    return secret ? hidden : value;
}

/** What a hidden value prints as, from `variables.secrets`. */
export function hiddenValue(services: Pick<ServiceReader, "get" | "has">): string {
    return services.has("variables.secrets") ? services.get("variables.secrets").hiddenValue : "(hidden)";
}
