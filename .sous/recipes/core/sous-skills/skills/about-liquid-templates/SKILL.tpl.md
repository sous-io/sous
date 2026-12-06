---
name: about-liquid-templates
description: >
  YOU MUST load this skill when working with .tpl. files, deciding whether a file
  needs .tpl. naming, writing LiquidJS syntax in templates, or using custom tags or
  filters. Covers the .tpl. convention, LiquidJS syntax, custom tags, custom filters,
  and a live dump of all variables available in this project.
user-invocable: false
---

# About Liquid Templates

Files in this project with `.tpl.` in their filename are processed through LiquidJS
at compile time. The `.tpl.` segment is stripped from the output filename.

## The `.tpl.` Convention

| Source file          | Processed? | Output file       |
|----------------------|------------|-------------------|
| `SKILL.md`           | No         | `SKILL.md`        |
| `SKILL.tpl.md`       | Yes        | `SKILL.md`        |
| `config.tpl.sh`      | Yes        | `config.sh`       |
| `README.md`          | No         | `README.md`       |

**`SKILL.md` for any skill compiled by sous must always be `SKILL.tpl.md`**; the
required `## Source for this Skill` footer cannot be rendered without LiquidJS
processing. See `about-agent-skills` for the full rule.

For all other files, use `.tpl.` only when the file genuinely needs variable
substitution, partials, or conditionals. Static files are copied verbatim (faster
and safer).

## Two Syntaxes: Do Not Mix

Sous uses two different variable syntaxes at two different stages. Using the wrong one in
the wrong place silently produces the literal text instead of a value.

| Syntax | Where it belongs | Resolved by |
|--------|------------------|-------------|
| {% raw %}`${varName}`{% endraw %} | `_vars` blocks and target paths in a sous **config** file | sous, during config load |
| {% raw %}`{{ varName }}`{% endraw %} | the body of a `.tpl.` **template** file | LiquidJS, at render time |

The one crossover is `@`-include paths, which accept {% raw %}`${var}`{% endraw %}
substitution because the include processor runs before LiquidJS (see below).

## Syntax

Output a variable:

{% raw %}
```
{{ varName }}
```
{% endraw %}

Conditionals:

{% raw %}
```
{% if tool == "claude" %}
  ...
{% elsif tool == "codex" %}
  ...
{% else %}
  ...
{% endif %}
```
{% endraw %}

Loops:

{% raw %}
```
{% for item in items %}{{ item }}{% endfor %}
```
{% endraw %}

Assign a variable:

{% raw %}
```
{% assign name = "value" %}
```
{% endraw %}

Include another file at render time (path **relative to the template file's directory**):

{% raw %}
```
{% render "path/to/partial.md" %}
```
{% endraw %}

`render` resolves paths relative to the template file. For files outside that tree, use
a recipe reference (`@~<namespace>/<recipe>/...`), a path **alias** (`@#project/...`, or a
user-defined alias), a home-relative path (`@~/...`) or a `@`-prefixed `${var}` path; the
same resolution as `@include` (see below) works in `render` too.

To prevent template sequences from being processed in a code example, wrap the block in
`raw` / `endraw` tag blocks. These blocks cannot be nested: the first `endraw`
encountered closes the block, so a nested pair leaks its remainder into the output. Use
one pair per code example rather than one large wrapper.

## `@include` for Cross-Directory Files

The `@path` syntax is processed by the build system before LiquidJS runs. It includes
a file's content inline. Write `@` immediately followed by a `.md` path on its own line
with nothing else on that line.

`@include` works in both `.tpl.` and plain `.md` files. A file's own name decides whether it
renders, every time: a `.tpl.` file always renders as Liquid and any other file never does, wherever
it is included from. Each included file renders on its own, by its own name, with the including
output's variables, and its text is then placed where the line was. A plain `.md` file that holds
{% raw %}`{{ tags }}`{% endraw %} therefore keeps them verbatim; rename it `.tpl.md` when it needs rendering.

The engine sets both `strictVariables: false` and `strictFilters: false`. An undefined
variable renders as an empty string, and an **unknown filter silently no-ops**, passing
its input through unchanged. Neither mistake raises an error, so a typo in a variable or
filter name shows up only as missing or unfiltered output.

### Fenced code blocks, repeats and malformed lines

A line inside a fenced code block (``` or ~~~) is never an include, so an `@path.md` example
inside a fence shows as written. The same file may be included in more than one place; a circular
include is an error. A line that looks like an include (one word starting with `@`, holding a `/` or
`.md`, or starting with `~`, `#`, `.` or `$`) but cannot be resolved fails the build, naming the file
and the line; a line like `@alice thanks` is plain text.

Paths may be relative, `${var}`-substituted, aliased (`@#project/...`), recipe references
(`@~<namespace>/<recipe>/<path>`), home-relative (`@~/...`) or globs; the first candidate that exists
wins. [references/include-paths.md](references/include-paths.md) holds every form, the built-in `#`
names, `_aliases` and the resolution order.

## Custom Tags

The tags below are built into sous. A Sous plugin (a package that extends sous itself, which a
subscribed recipe may also ship) can add more tags and filters, and config expressions (`$if`,
`$expr`) can use the filters too. Run `sous plugins show` to list the tags and filters each loaded
plugin added before using one that is not documented here.

**`showVars`**: dumps all variables currently in scope as a fenced JSON block.
Useful during development to see exactly what variables are available at a given point
in a template. Remove before finalizing. A secret prints as `(hidden)`: a variable a
recipe declares `secret: true`, or one that very probably is a secret by its name
(`githubToken`, `OPENAI_API_KEY`) or its format (a GitHub token, a private key block). A
template that names a secret explicitly, as in `{% raw %}{{ apiToken }}{% endraw %}`, still renders it.

**`getFiles`**: globs files under `root` (`include` and `exclude` take comma-separated globs) and
assigns the array to a template variable without rendering anything; each entry has `path`, `dir`,
`relPath` and `name`. **`listFiles`** globs the same way and renders a bullet list of file names.
**`exportScalarVarsJs`** emits every non-secret scalar variable in scope as an ES module default
export. Attributes and examples: [references/custom-tags.md](references/custom-tags.md).


## Custom Filters

**`bulletList`**: converts an array variable to a markdown bullet list:

{% raw %}
```
{{ tags | bulletList }}
```
{% endraw %}

Output (if `tags` is `["a", "b", "c"]`):
```
- a
- b
- c
```

Given a non-array value, `bulletList` returns it as a plain string with no bullet.

## Authoring Guidelines

Templates (`.tpl.*` files) must be **maximally reusable**. A well-written template
can be copied between projects or shared across teams without edits; only the
project's variables change.

**Rules:**

1. **Never hard-code values that could differ between projects.** If a value comes
   from project configuration (board IDs, project keys, sprint IDs, URLs, user info),
   use a variable. When no suitable variable exists, add one to the project's sous
   config file (the file that defines the project's `_vars`).
2. **Guard project-specific blocks with conditionals.** If a section only applies when
   a variable is set, wrap it in {% raw %}`{% if varName != blank %} ... {% endif %}`{% endraw %} so the
   block disappears cleanly for projects that don't define it. Test with `!= blank`, not a bare
   {% raw %}`{% if varName %}`{% endraw %}, which an empty answer `""` passes. For a recipe
   variable with no default, the block's absence must also tell the agent what is missing and how
   to fill it in; `about-sous-recipes` ("Variables") holds that rule and its examples.
3. **Prefer derived variables over raw values.** Example: `ticketPrefix` is derived
   from `jiraProjectKey`; templates use `ticketPrefix` so they stay correct if the
   key changes.
4. **Test portability mentally.** Before finalizing a template, ask: "If I compiled
   this for a different project with different settings, would the output still make
   sense?" If not, parameterize the varying part.
5. **Decide in the template, not in the agent.** When what a file tells the agent depends
   on a project's answer, branch on the answer so the compiled file states one
   instruction. An agent that reads a setting and then decides can get it wrong; a
   rendered instruction cannot. Every recipe the project holds contributes its answers,
   so a recipe may read another recipe's variable once it lists that recipe under
   `depends`. Make the `else` branch the conservative behavior, because it is what renders
   when nothing answered the variable:

   {% raw %}
   ```markdown
   {% if createIssues == "always" -%}
   File the issue without asking, and show the draft in the report.
   {%- else -%}
   Present the draft and wait for the user's approval.
   {%- endif %}
   ```
   {% endraw %}

## Reference Files

- [include-paths.md](references/include-paths.md): every `@` path form, aliases, recipe references, resolution order
- [custom-tags.md](references/custom-tags.md): `getFiles`, `listFiles` and `exportScalarVarsJs` in detail
- [liquid-filters.md](references/liquid-filters.md): complete standard LiquidJS filter catalogue (string, array, number, date, default)

## Available Variables

The following variables are in scope at compile time in this project (secrets show as
`(hidden)`):

{% showVars %}

## Source for this Skill

This skill comes from the `core/sous-skills` recipe, installed by sous from a recipe
repository. It was compiled from a template, so edit the source, never this output file. To
change it, run `sous repo contribute core/sous-skills`.

- Source Path: {{ sousTemplatePath }}
