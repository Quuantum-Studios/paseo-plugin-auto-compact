Keeps long-running Claude agents lean. Once an agent's context passes a threshold (150k tokens by default), the plugin asks the agent whether now is a good point to compact. If the agent says yes, it first saves its notes, learnings and skill updates to files, then the plugin compacts it and tells it to resume from those notes.

It is off until you switch **Enabled** on in its settings (sidebar top list **Auto-compact**, or Settings → Plugins). Settings cover the threshold, the risk and confidence the agent must report, cooldowns, and an `autocompact=off` label that excludes an agent. Two optional Command Center actions install a helper script, a skill and a Claude reminder hook; each backs up the files it changes.

The plugin reads each agent's context size and last reply and sends prompts to those agents, including `/compact`. It sends nothing elsewhere. It needs Paseo 0.14.0 or later and Claude agents.

The plugin also keeps its `pre-compact-save` skill installed in `~/.claude/skills` (setting **Install pre-compact-save skill**, on by default). Switching it off removes the skill, and a copy you edited is backed up first.

Limits can also be set per provider or per model (substring of the model id, e.g. sonnet). Agents whose last status line is done, failed or resolved are left alone until their next turn.

Defaults: compaction is advised at 150k tokens and a save turn is forced at 250k. To resume an agent after compaction, the plugin keeps a short excerpt of its current task (500 characters) and last output (600 characters), pattern-redacted for secrets, in its plugin data folder on this machine; nothing leaves it.
