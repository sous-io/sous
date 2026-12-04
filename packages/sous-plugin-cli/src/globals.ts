import { type JsonSchema, toJsonSchema } from "@sous-io/sous-plugin-api";
import { extraShorts, type FlagSpec, type ValueKind } from "./flags.js";
import type { CliGlobalArgumentEntity } from "./types.js";

/** A global argument, ready to parse. */
export interface GlobalSpec extends FlagSpec {
    readonly valueName: string;
}

/** The flags every command accepts, from the `cli-global-argument` entities. */
export function globalSpecs(entities: readonly CliGlobalArgumentEntity[]): GlobalSpec[] {
    return entities.map((entity) => {
        const schema: JsonSchema = toJsonSchema(entity.schema) ?? {};
        const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
        const kind: ValueKind = type === "boolean" || type === "number" || type === "integer" ? type : schema.enum || type === "string" ? "string" : "string";

        const aliases = (entity.aliases ?? []).filter((alias) => alias.length > 1);
        const shorts = extraShorts(kind, [entity.id, ...aliases], entity).filter((letter) => letter !== entity.short);

        return {
            field: entity.id,
            name: entity.id,
            aliases,
            short: entity.short ?? shorts[0],
            shorts: entity.short ? shorts : shorts.slice(1),
            kind,
            multiple: type === "array",
            description: entity.description,
            defaultValue: schema.default,
            choices: schema.enum,
            required: false,
            hidden: entity.hidden ?? false,
            valueName: entity.valueName ?? "value",
        };
    });
}
