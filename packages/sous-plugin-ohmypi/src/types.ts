/**
 * The contract of sous-plugin-ohmypi: everything sous knows about Oh My Pi, as entities: a
 * `harness` (`ohmypi`), a `memory-target` (`.agents/rules/SOUS-MEMORIES.md`, with the frontmatter
 * `alwaysApply: true`) and, only when no other skill target writes where Oh My Pi reads skills, a
 * `skill-target` (`.agents/skills`). It declares no services, intents or events.
 *
 * Oh My Pi is a `tool` entity, off by default. Every other entity, and the config defaults
 * `tools.ohmypi.command` and `launch.ohmypi`, is added only while `tools.ohmypi.enabled` is true
 * (`isToolOn` of sous-plugin-harnesses).
 */

import type {} from "@sous-io/sous-plugin-host/types";
import type { HarnessEntity, ToolSettings } from "@sous-io/sous-plugin-harnesses/types";
import type { MemoryTargetEntity } from "@sous-io/sous-plugin-memories/types";
import type { SkillTargetEntity } from "@sous-io/sous-plugin-skills/types";

/** The harness's id, the key of its settings under `tools`, and what outputs for Oh My Pi are marked with. */
export type OhMyPiHarnessId = "ohmypi";

/** The `skill-target` and `memory-target` id. */
export type OhMyPiTargetId = "ohmypi";

/** The harness, as this plugin adds it: `launch` only. */
export type OhMyPiHarness = HarnessEntity & { id: OhMyPiHarnessId };

/** The skill target: `directory` is `.agents/skills`. */
export type OhMyPiSkillTarget = SkillTargetEntity & { id: OhMyPiTargetId; harness: OhMyPiHarnessId };

/** The memory target, as this plugin adds it. */
export type OhMyPiMemoryTarget = MemoryTargetEntity & { id: OhMyPiTargetId; harness: OhMyPiHarnessId };

/** The user's settings for the harness, under `tools.ohmypi` (read when `launch` runs). */
export type OhMyPiToolSettings = ToolSettings;

/** This plugin's options (`plugins.options."@sous-io/sous-plugin-ohmypi"`), read while Oh My Pi is on. */
export interface OhMyPiPluginOptions {
    /** `false` writes no memories file for Oh My Pi. Default `true`. */
    memories?: boolean;
}
