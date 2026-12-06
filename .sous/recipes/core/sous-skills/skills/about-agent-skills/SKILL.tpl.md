---
name: about-agent-skills
description: >
  YOU MUST load this skill when creating, editing, auditing, or reasoning about any
  skill. Covers skill structure, frontmatter fields, invocation, topic vs action
  patterns, naming conventions, and general principles.
user-invocable: false
---

# About Agent Skills

A skill is a directory containing a `SKILL.md` file and optional supporting files.
Skills extend what a coding agent can do; invoke them directly with `/skill-name`,
or they load automatically when the agent's decision logic matches the `description`.

## Where Skills Live

Skills for this project live at `{{ skillsRoot }}`. Create and edit skills there,
never in `.claude/skills/` or `.codex/skills/` directly. See `create-skill` for
step-by-step instructions.

## Directory Structure

```
my-skill/
├── SKILL.md        # Required. Frontmatter + instructions.
├── references/     # Optional. Deep-dive docs loaded when needed.
├── examples/       # Optional. Example outputs.
└── scripts/        # Optional. Executable scripts.
```

Supporting files must be referenced from `SKILL.md`; the agent will not know they
exist otherwise. Keep `SKILL.md` under ~500 lines; move detailed reference material
to `references/` files.

## Core Frontmatter

```yaml
---
name: my-skill
description: >
  One or two sentences describing when the agent should invoke this skill.
  Under 500 characters. Write as a trigger condition, not a title.
disable-model-invocation: true
user-invocable: false
---
```

**`name`**: becomes the `/slash-command`. Defaults to the directory name if omitted.

**`description`**: tells the agent when to invoke this skill. For a skill the agent
may load on its own, use strong trigger language: open with "YOU MUST load this skill
when...". A command the user alone can run gets a plain description instead (see
"Writing a Skill's Text"). Under 500 characters.

**`disable-model-invocation`**: set `true` to prevent the agent from invoking the
skill automatically. Use this for command skills that represent intentional,
user-initiated actions (e.g. `/commit`, `/deploy`). If it makes sense for the agent
to invoke the skill on the user's behalf, omit it.

**`user-invocable`**: set `false` to hide the skill from the `/` menu. Use this on
all topic skills (`about-*`). They are reference material the agent loads
automatically, not commands for the user to invoke.

For all frontmatter fields, see [references/frontmatter.md](references/frontmatter.md).

## Topic vs Action Skills

**Topic skills** hold reference material and background context for a concept, plus any
shared scripts the action skills draw from. They are moderately descriptive and reusable
across many workflows. Always set `user-invocable: false`. Use the `about-*` prefix when
the skill's primary purpose is background understanding.

A topic skill's body holds fundamental knowledge: what is needed in ~75%+ of use cases.
Deeper reference material (complete tables, edge cases, advanced patterns) goes in
`references/` files, loaded only when needed. When official documentation exists for the
topic, fetch it once and store distilled versions in `references/`, including the official
source URL so the agent can check anything not covered locally. This prevents repeated doc
fetches during work sessions.

**Action skills** perform a specific operation and are as thin as possible; they
contain only what is exclusive to that action. All shared knowledge belongs in the
parent topic skill. Action skills carry less cold-start context than topic skills: just
enough to not be opaque, then delegate depth upward with `YOU MUST load`. Name action
skills with a verb prefix: `create-`, `deploy-`, `run-`. If the skill operates on a
specific type, include it after the verb (e.g. `create-skill` operates on a "skill").
The verb-first pattern immediately distinguishes action skills from topic skills in any
skill listing.

Non-command action skills must NOT have `disable-model-invocation: true`; that flag
removes the skill from the agent's context entirely, making it undiscoverable. A
non-command action skill relies on its description to tell the agent when to invoke it
automatically; omitting the flag is what makes that possible.

## Template Files (`.tpl.`)

Any file in a skill directory can use `.tpl.` naming to opt into LiquidJS processing
at compile time. The `.tpl.` segment is stripped from the output filename.
For when `SKILL.md` must be `SKILL.tpl.md`, see **Template-Compiled Skills** below.

YOU MUST load `about-liquid-templates` when deciding whether any file in a skill
directory needs `.tpl.` naming or when writing LiquidJS syntax.

## General Principles

**Knowledge lives at the highest common ancestor.** If two skills need the same
knowledge, it belongs in the most general topic skill covering both, never
duplicated across skills. Before adding content anywhere, ask whether it belongs
higher up.

**Every skill provides minimal cold-start context.** Assume the agent knows nothing
about the concept until the skill is loaded, and will not load any other skill unless
explicitly told to. Include the briefest possible orientation, then point to deeper
resources.

**Never duplicate information that changes over time.** Do not create lists or tables
that inventory things which will evolve (e.g. available skills, current files in a
directory). Teach the agent where to look rather than providing a snapshot that will go
stale. Only document things stable by nature.

**Use strong trigger language where the agent decides.** A skill the agent may load on
its own MUST open its description with `YOU MUST load this skill when...`; a command the
user alone can run gets a plain description. Cross-references to other skills must use `YOU MUST load`; weak
language like "consult" or "see" is not sufficient. In a skill body, write the
requirement so it binds whichever agent executes ("The agent performing this work MUST
load `x`"), not just the main session: delegated sub-agents start with fresh context and
must load the skills themselves.

**Write steps for whoever executes them.** Do not assume the main session performs
a skill's steps inline. Say which steps are delegated to a sub-agent and which are
orchestrator-only (anything needing the user, or the chat conversation's own
contents). Never rely on "skip this if it is already in context" heuristics: a
sub-agent's context is always fresh. Steps that produce a link or question for the
user must return it to the orchestrator, which relays it.

**If no action skill exists for a task, ask the user.** Do not improvise an action
that warrants its own skill.

## Spending Tokens Well

Every token an agent loads costs time and money, so instructions are written to load as little as
the work allows. These are rulings by the sous maintainers:

1. **Keep always-loaded text small.** Expose information as a trail the agent follows: a short
   pointer in a memory, a skill it loads on demand, a reference file the skill names. Each step
   costs a load, and an agent may not follow it, so put what nearly every use needs at the first
   step. A command beats a skill, because the user has already declared the action. A partial
   raises the chance an agent sees a piece of text without every session loading it.
2. **Be brief in text only agents read.** This is the largest saving: cut filler, preamble and
   repetition, but NEVER a fact or a word the meaning needs.
3. **Move depth into reference files**, inside the skill's folder. This is the second-largest
   saving; a reference file MAY point at further reference files, as deep as the topic needs.
4. **Script repeated actions.** When agents keep doing the same steps by hand, ship a script
   (ideally `.mjs`, which runs anywhere Node does) in the skill's `scripts/` folder, so later
   sessions run it instead of spending tokens on it.
5. **Weigh tokens by who spends them.** A token on a more capable model is worth more than one on
   a lower tier, and a token in the main session is worth more than one in a sub-agent. Put
   bulky, mechanical work where tokens are cheapest.

## Writing a Skill's Text

These rules apply to every new skill, memory, partial and reference file. A skill is read by an
agent that has read nothing else, so it has to be unambiguous on its own.

MUST, MUST NOT, SHOULD, SHOULD NOT and MAY carry the meaning RFC 2119 gives them when, and only
when, they appear in capitals (RFC 8174). Write them in capitals wherever a sentence states a rule;
a lowercase "must" is ordinary English. NEVER means exactly MUST NOT, and ALWAYS exactly MUST, as
more emphatic forms.

- https://www.rfc-editor.org/rfc/rfc2119
- https://www.rfc-editor.org/rfc/rfc8174

The rules:

- **The user and the agent.** Instruction text says "the user" and "the agent", never "me", "I" or
  "you" for either. An imperative ("Load `x` first.") needs no subject. Example output, meaning what
  the agent will say to the user, speaks naturally, "I" and "you" included.
- **Brief.** A skill SHOULD be brief; move depth into `references/`.
- **Explain before listing.** Say what a list is before it starts, and define every term it depends
  on. Assume the reader has read nothing else.
- **Show it applied.** Follow a list of rules with an example of them applied; several when each
  adds real value. A skill that produces something for the user (a report, a list, a question) MUST
  include an example of that output, in a `text` fence.
- **Description tone follows invocation.** A skill the agent may load on its own opens its
  description with "YOU MUST load this skill when...". A command only the user can run
  (`disable-model-invocation: true`) gets a plain description of what it does; the agent never sees
  it, and the user reads it in the `/` menu.
- **Arguments are optional.** A command that takes arguments places `$ARGUMENTS` under a label
  saying what they are, and treats them as refining the goal. With none, it takes the broadest
  reasonable reading of roughly the last 10 turns, NEVER asks which of several targets was meant,
  and names what it took in the first line of its reply.
- **Decide in the template.** When a step depends on a setting the project answers, branch on it
  in the `.tpl.` file, so the compiled skill gives one instruction instead of asking the agent to
  look the setting up. YOU MUST load `about-liquid-templates` for how.
- **Tiers, with an example model.** Name a sub-agent's model by its tier (top, mid, fast or light)
  AND give an example model, because a tier name alone does not tell an agent which model to pick:
  "a mid-tier agent{% if midTierModel != blank %} (such as {{ midTierModel }}){% endif %}". In a
  `.tpl.` file, take the example from the variable the `workflow/sub-agent-delegation` recipe
  declares, as in `a mid-tier agent (such as {% raw %}{{ midTierModel }}{% endraw %})`, and list that
  recipe under `depends`.
- **Public by default.** A skill published in a recipe repository is public: its examples use
  fictional people and projects, and it names no real colleague, private project or private URL.
- **Plain text.** No em-dashes (use semicolons, commas or parentheses), no emojis, and complete
  sentences with no compressed notation.

Example of a command's opening under these rules:

```markdown
---
name: walk
description: Go through what still needs the user's input, or a named topic, one item at a time.
argument-hint: "[what to walk through]"
disable-model-invocation: true
---

# Walk Through It, One Item at a Time

What to walk through: $ARGUMENTS

If nothing is named above, walk through everything in roughly the last 10 turns that still needs
the user's input, and name what was gathered in the first line of the reply. The agent MUST NOT
present the next item until the user says "Next".
```

## Template-Compiled Skills

Every skill MUST be named `SKILL.tpl.md`, not `SKILL.md`, because every skill ends with a
`## Source for this Skill` footer, and the footer's source path is a template variable that only a
LiquidJS render fills in. No exceptions, even for a skill with no other variables.

A skill published in a recipe names its recipe:

```
## Source for this Skill

This skill comes from the `<namespace>/<recipe>` recipe, installed by sous from a recipe
repository. It was compiled from a template, so edit the source, never this output file. To
change it, run `sous repo contribute <namespace>/<recipe>`.

- Source Path: <resolved source path>
```

A project's own skill says it belongs to the project:

```
## Source for this Skill

This skill belongs to this project and was compiled by sous from a template, so edit the source,
never this output file.

- Source Path: <resolved source path>
```

The footer tells an agent reading the compiled copy where the skill came from and how to change
it. The Source Path of a recipe's skill points into sous's machine-wide store, which is read-only
build input; a change to a recipe goes upstream through `sous repo contribute`.

## Examples

- [examples/about-something.md](examples/about-something.md): a complete example of a topic (`about-*`) skill
- [examples/do-something.md](examples/do-something.md): a complete example of an action skill (command)

## Reference Files

- [frontmatter.md](references/frontmatter.md): complete frontmatter field table and invocation matrix
- [substitutions.md](references/substitutions.md): `$ARGUMENTS`, `$ARGUMENTS[N]`, `$CLAUDE_SESSION_ID`, `$CLAUDE_SKILL_DIR`
- [commands.md](references/commands.md): command-specific conventions: descriptions, headings, arguments, `argument-hint`
- [advanced-patterns.md](references/advanced-patterns.md): dynamic context injection, subagent execution (`context: fork`), `allowed-tools`

## Source for this Skill

This skill comes from the `core/sous-skills` recipe, installed by sous from a recipe
repository. It was compiled from a template, so edit the source, never this output file. To
change it, propose the change to `sous-io/sous`, under `.sous/recipes/core/sous-skills/`.

- Source Path: {{ sousTemplatePath }}
