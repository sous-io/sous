# The Core Recipe

`.sous/recipes/core/sous-skills/` is the core recipe, shipped to every sous user. Law L9 in
`docs/markdown/architecture/laws.md` says the core recipes and the documentation "describe every
feature sous has, as it is now", and that "Every release of sous ships both in step with what it
does". The `/audit-core` skill checks these rules.

## Who It Is For

Agents in other projects that operate sous. It teaches how to use sous effectively and
efficiently: which command to run, which flag to pass, what a file is and who owns it. It does not
teach how sous is built; that belongs in this repository's own memories and architecture documents.

## Same Change as the Feature

A change that adds, changes or removes a feature updates the recipe in the same change. Run
`pnpm features:list` to see every command, flag and config key, and confirm each is described.

## Size

- **Memories: very light.** They load in every session; a pointer and a rule, nothing more.
- **Skills: light.** A skill holds what nearly every use needs, and points at reference files.
- **Reference files: any amount, at any depth.** A reference file may point at further reference
  files. Depth goes here.

## Layout

Run `ls .sous/recipes/core/sous-skills/` and read `sous.recipe.yaml`: it declares the memories and
skills the recipe publishes, and the skills hold their own `references/` folders. Do not copy a
list of those files into any document.

## Version

The recipe's version equals the sous package's version, and the recipe declares no dependencies
(it seeds the offline store). `pnpm version:sync` puts them back in step.

## Skill Rules

Load `about-agent-skills` and `about-sous-recipes` before changing a skill or the recipe file.
