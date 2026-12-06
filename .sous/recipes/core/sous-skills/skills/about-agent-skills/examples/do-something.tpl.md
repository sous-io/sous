# Example: Action Skill (Command)

```markdown
---
name: deploy
description: Deploy the application to a target environment.
disable-model-invocation: true
---

# Abstract

This "action skill" (command) performs a specific operation: deploying the application
to a target environment.

A deployment publishes the built application to a hosting environment. This project
supports three environments: `staging`, `production`, and `preview`.

## Deploying

The agent performing this work MUST load `about-deployments`. Then run the deploy
script for the target environment:

```bash
bash ${CLAUDE_SKILL_DIR}/../../deploy/scripts/deploy.sh $ARGUMENTS
```

# Related Skills

You MUST load `about-deployments` for environment config, required env vars, and
access requirements.

## Source for this Skill

This skill belongs to this project and was compiled by sous from a template, so edit the source,
never this output file.

- Source Path: {% raw %}{{ sousTemplatePath }}{% endraw %}
```
