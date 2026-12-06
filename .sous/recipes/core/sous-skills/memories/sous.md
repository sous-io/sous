# Sous

This project uses Sous (https://sous.io/markdown/#/for-agents), a tool that builds the agent's
instruction files (memories like this one, skills, commands and other agent settings) from
source templates in the project and from shared recipes published in recipe repositories. The
skills whose names start with `about-sous` explain how it works; load the matching one before
changing ANY of the agent's own instructions (skills, memories, etc.) or settings.

Never edit a file Sous built: the next build overwrites the change, and nobody else receives
it. Change the source instead (a built skill names its source path at its end), then run
`sous build`. For a file that came from a recipe, `sous repo contribute <namespace>/<recipe>`
is always the default way to change it and is strongly preferred.
