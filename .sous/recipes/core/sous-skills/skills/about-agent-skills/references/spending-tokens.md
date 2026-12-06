# Spending Tokens Well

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
