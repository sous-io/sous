# Variables Without a Default

A variable with no `default` is unanswered until the project answers it, so every use of it has to
handle the missing value. This file shows how, for templates and for everything else that reads an
answer. The rule itself is in the "Variables" section of the `about-sous-recipes` skill.

Handling a missing value means the result tells the agent what is missing and how to make it whole,
in this order of preference:

1. The agent works the value out itself, and says so.
2. The agent offers to find the value and fill the answer in for the user:
   `sous vars ask <name> --answer <name>=<value>`, then `sous build`.
3. Only when the user alone can supply it (a secret, a personal choice), the agent asks the user and
   points at `sous vars ask <name>`.

A missing value MUST NEVER produce a broken command, a wrong path, an invalid file, or text that
reads as if the value were known.

## In Templates

Test a variable with `== blank` or `!= blank`, never with a bare `{% if v %}`:

| The answer | `v == blank` | `{% if v %}` |
|------------|--------------|--------------|
| Unanswered, no default (`v` is undefined) | true | false |
| Empty, `""` (only with `allowEmpty: true`) | true | **true** |
| Only spaces | true | true |
| `docs/tasks` | false | true |

An empty answer reaches a template only for a variable that sets `allowEmpty: true`, but a bare `if`
treats it as known, and `== blank` covers both cases at no cost. A variable that allows an empty
answer and needs to tell the two apart compares with `== nil` (unanswered) and `== ""` (answered
empty).

### 1. A value in a skill's text

Without the branch, the sentence names an empty repository and reads as complete.

```liquid
{% if githubRepo != blank -%}
Open new issues in `{{ githubRepo }}`.
{%- else -%}
Open new issues in this project's repository. Its name is not recorded yet: find it with
`gh repo view --json nameWithOwner -q .nameWithOwner`, tell the user which repository you found,
and offer to record it with `sous vars ask githubRepo --answer githubRepo=<owner/name>` followed by
`sous build`.
{%- endif %}
```

### 2. A value already in an `if`

Add the branch for the missing value first. Without it, an unanswered `issueTracker` falls through
to the last branch, which then tells the agent to open an empty address.

```liquid
{% if issueTracker == blank -%}
This project has not recorded where its issues live. Look for a tracker link in the README and the
git remote, tell the user what you found, and offer to record it with
`sous vars ask issueTracker --answer issueTracker=<url>` followed by `sous build`.
{%- elsif issueTracker contains "github.com" -%}
Issues live on GitHub: use `gh issue`.
{%- else -%}
Issues live at {{ issueTracker }}: open it in the browser.
{%- endif %}
```

### 3. A shell command

The missing branch gives a command that still runs, working the value out when it runs. A command
with an empty argument (`gh issue list --repo ""`) fails, or worse, does something else.

````liquid
```bash
{% if githubRepo != blank -%}
gh issue list --repo "{{ githubRepo }}"
{%- else -%}
gh issue list --repo "$(gh repo view --json nameWithOwner -q .nameWithOwner)"
{%- endif %}
```
````

### 4. A path, or a custom tag given a folder

Never join onto a missing value: `{{ archiveDir }}/done` renders `/done`, a folder at the root of the
disk. The same holds for a custom tag given a folder: call it only inside the `!= blank` branch.

```liquid
{% if archiveDir != blank -%}
Move finished task files to `{{ archiveDir }}/done`.
{%- else -%}
Leave finished task files where they are: no archive folder is set. Offer to set one with
`sous vars ask archiveDir --answer archiveDir=<folder>` followed by `sous build`.
{%- endif %}
```

### 5. A generated config file

Leave the entry out, so the file stays valid, and say in the skill that uses it that the feature is
off until the answer exists. An entry with an empty value is an invalid file, or a server that fails
at start.

```liquid
{
  "mcpServers": {
    "files": { "command": "files-mcp", "args": ["."] }{% if jiraSite != blank %},
    "jira": { "command": "jira-mcp", "args": ["--site", "{{ jiraSite }}"] }{% endif %}
  }
}
```

And in the skill:

```liquid
{% if jiraSite == blank -%}
The Jira tools are off: `jiraSite` is not answered. Ask the user for their Jira address, then offer
to record it with `sous vars ask jiraSite --answer jiraSite=<url>` followed by `sous build`.
{%- endif %}
```

For a secret, the agent never asks the user to paste it into the chat: it asks the user to run
`sous vars ask <name>` themselves, which keeps the value out of the conversation.

## Outside Templates

- **A hook or a script** reading an answer from the environment treats unset and empty alike. It
  prints one line naming the missing variable and how to set it (`sous vars ask <name>`), and skips
  the step. It never runs `rm`, `cd` or a write under an unchecked value: `rm -rf "$ARCHIVE_DIR/"`
  with an empty `ARCHIVE_DIR` removes `/`.

  ```bash
  if [ -z "${SOUS_VAR_ARCHIVE_DIR:-}" ]; then
      echo "Skipping the archive step: archiveDir is not set. Run 'sous vars ask archiveDir' to set it."
      exit 0
  fi
  ```

- **Plugin code** treats `undefined` and `""` alike, and never falls back silently to a guessed
  value: when it cannot go on without the value, it reports what is missing and how to answer it.
- **A recipe passing a value on** to another recipe (into its answers or its templates) treats an
  empty value as missing, and passes nothing rather than `""`.
