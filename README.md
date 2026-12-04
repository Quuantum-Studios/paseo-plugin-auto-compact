# Auto-compact assist

![Auto-compact settings screen](docs/settings.png)

A Paseo plugin that keeps long-running Claude agents lean without hurting their work. When an agent's context grows past a threshold, the plugin asks the agent whether now is a good point to compact. If the agent agrees, it first saves its working state, durable learnings and skill updates to files, then the plugin sends `/compact` and, afterwards, one prompt telling the agent to resume from its notes.

Plugins are trusted code: this one sends prompts to your agents and can (opt-in) edit your Claude settings.

## How it works

Two limits per agent, `normalThreshold` and `maxThreshold` (tokens of context):

| Context | What happens |
| --- | --- |
| below `normalThreshold` | nothing; below half of it the transcript is never read |
| `normalThreshold` up to `maxThreshold` | the plugin asks for one `[compact-check]` line. Compacts only if `ready=yes`, `quality_risk <= maxRisk`, `confidence >= minConfidence`. Otherwise the decline is tolerated and it re-asks after `retryAfterTokens` more tokens (and `askCooldownMinutes`) |
| at or above `maxThreshold` | the agent can no longer opt out by risk. At its next turn end the plugin sends one mandatory save prompt (pre-compact-save skill), then sends `/compact` after the agent's reply, even if the reply lacks `ready to compact`. The `autocompact=off` label and `enabled: false` still win |

Approved flow: ask, save prompt (agent runs `pre-compact-save`, replies `ready to compact`), `/compact`, wait until the compaction really finished, then one resume prompt that repeats the task the agent was on. Forcing never interrupts a running turn: the plugin waits for the turn to end, gives exactly one save turn, then compacts. Set `forceAboveMax: false` to make `maxThreshold` advisory only.

Set `pluginInitiated: false` (settings screen: **Plugin-initiated compaction**) to turn the whole table above off: the plugin then never asks, never sends a save prompt and never forces, at any token count. Agents still compact themselves whenever they judge it suitable, through `request_compaction` or their own `[compact-check]` line (below).

Agent-requested compaction (the `request_compaction` tool, or a `[compact-check]` line the plugin did not ask for) always goes straight to `/compact` at turn end, with no save prompt in between: the agent is expected to have saved what it needs before asking. Only the plugin's own ask keeps the save turn.

## The `[compact-check]` grammar

One line anywhere in the reply; the last one wins:

```
[compact-check] ctx=<estimate> ready=<yes|no> quality_risk=<0-100> confidence=<0-100> reason=<text, max 80 chars>
```

`ctx` is the agent's rough guess and is informational; the plugin uses its own measurement. A malformed line is logged and treated as "no".

## Agent-requested compaction: the `request_compaction` tool

Every interactive agent session Paseo opens gets a `request_compaction` tool (input: `reason`, a few words). Its description tells the agent what it does, so any agent, Claude or another provider, can use it without the pre-compact-save skill or the `[compact-check]` grammar. An agent calls it at a point it judges suitable, for example after finishing a sub-task; when that turn ends the plugin sends `/compact` directly (no save prompt; the tool description tells the agent to save its notes and memory before calling it), then the resume prompt if `resume` is on.

- The tool only queues the request; nothing happens mid-turn. If the turn ends with the agent still busy, the request waits for the next completed turn end.
- The tool refuses at once, with the reason in its reply, when the plugin is disabled or does not act on the agent (`providers`, `autocompact=off`, `onlyLabel`), when the context is below `agentInitiatedMinTokens` (or the agent's `normalThreshold`, if lower), during `compactCooldownMinutes`, or while a save or compaction is already under way. The same checks run again at turn end.
- `dryRun` and `autoCompact: false` apply as for any other flow; `savePrompt` is not used (there is no save turn). With `pluginInitiated` on, above `maxThreshold` the forced flow takes over and the request is dropped.
- A request is honoured even when the agent's reply ends with a `done:` status line (the finished-agent skip does not apply).
- Paseo attaches plugin tools when a session opens: agents already running get the tool after their next resume or refresh.

## Defaults and local data

- **Thresholds:** compaction is *advised* at 150,000 tokens (`normalThreshold`): the agent is asked and may decline. At 250,000 (`maxThreshold`) a save turn is *forced*: the agent must save its state and the plugin then compacts it, even if the agent did not confirm. Change both in the settings screen; turn forcing off with `forceAboveMax`.
- **Stored locally:** per-agent flow state is kept in `~/.paseo/plugin-data/auto-compact-assist/state.json` (mode 0600) so a reload or restart does not lose a pending resume. It holds the phase, timestamps and an excerpt of what the agent was doing: the task (first 500 characters) and its last output (last 600 characters), with common secret patterns (bearer tokens, API keys, `password=`/`token=` values, long hex or base64 strings) redacted by pattern. Pattern redaction is best effort and can miss secrets in unusual formats. The excerpts are used only to build the resume prompt sent back to the same agent, and nothing is sent to any other service. Delete the file to clear them.

## Setup

The plugin is **off by default**. Open **Auto-compact** in the sidebar top list (or Settings → Plugins → Auto-compact, or Command Center → "Auto-compact: open settings") and switch **Enabled** on.

Settings use Paseo's native plugin settings, stored per host in `~/.paseo/plugin-settings/auto-compact-assist/options.json` and kept across reloads, disables and updates. Every change saves automatically (switches at once, text fields 500 ms after the last keystroke); an invalid value is shown and not saved. Changes apply on the agent's next turn; no reload needed. Token values accept numbers or strings like `150k`, `1.5m`. Upgrading from 1.1.x copies the old `~/.paseo/plugin-data/auto-compact-assist/config.json` into the native settings once; that file is no longer read.

| Option | Default | Meaning |
| --- | --- | --- |
| `enabled` | `false` | Master switch |
| `normalThreshold` | `150000` | Compaction is advised from here; the agent may decline. Legacy key `thresholdTokens` still works |
| `maxThreshold` | `250000` | From here on the compaction is forced (never below `normalThreshold`) |
| `pluginInitiated` | `true` | `false`: the plugin never asks or forces on its own; only agent requests (`request_compaction`, unsolicited `[compact-check]`) compact |
| `forceAboveMax` | `true` | `false`: `maxThreshold` is not enforced |
| `providerLimits` | `{}` | Per provider override, e.g. `{"codex": {"normal": "100k", "max": "200k"}}` |
| `modelLimits` | `{}` | Per model override. The key is matched as a case-insensitive substring of the agent's model id (longest key wins), e.g. `{"sonnet": {"normal": "220k", "max": "280k"}}` |
| `agentInitiatedMinTokens` | `75000` | An agent's own `[compact-check]` or `request_compaction` call is honoured from here |
| `maxRisk` / `minConfidence` | `30` / `70` | Decision rule between the two limits |
| `askCooldownMinutes` | `30` | Min gap between plugin asks per agent |
| `compactCooldownMinutes` | `30` | At most one compaction per agent per this long (also holds back forcing) |
| `retryAfterTokens` | `30000` | Extra tokens before re-asking after a decline |
| `autoCompact` | `true` | `false`: stop at a timeline row, you type `/compact` |
| `resume` | `true` | Send the resume prompt after compaction |
| `dryRun` | `false` | Decide and log (`dry-run-*`), send nothing, compact nothing |
| `askPrompt` / `savePrompt` / `resumePrompt` | `null` | Custom prompt templates. Placeholders: ask `{k} {tokens} {format}`, save `{k} {tokens}`, resume `{task} {last}`. A custom ask must still request the `{format}` line; a custom save prompt must still ask for `ready to compact` |
| `providers` | `["claude"]` | Providers acted on |
| `optOutLabel` | `autocompact` | Label prefix, see below |
| `onlyLabel` | `null` | `"key=value"`: act only on agents with that label (testing) |
| `logLevel` | `info` | `debug` adds per-turn timing and skip reasons |

Per-agent overrides by label (set when creating or updating the agent): `autocompact=off` never touches the agent; `autocompact.threshold=200k` and `autocompact.max=300k` replace the limits for that agent (label key prefix follows `optOutLabel`). Precedence: label, then `modelLimits`, then `providerLimits`, then global.

## Opt-in helpers (Command Center)

- **Install my-context script and pre-compact-save skill:** writes `~/.local/bin/my-context` (prints `ctx=<n> threshold=<t> <ok|consider|compact>`) and the `pre-compact-save` skill into your Claude config directory. Existing files are backed up first. The skill is what teaches agents the protocol.
- **Install the Claude reminder hook:** adds a `PostToolUse` hook (`my-context --hook`) and allows `Bash(my-context)` in Claude `settings.json` (backup first). The hook is silent unless the plugin is enabled, the agent runs in Paseo, and context is over the threshold; then it reminds the agent, at most every 10 minutes, to emit the check line at its next safe point. Remove it with the matching Command Center item.

The hook is optional and off by default. The default trigger is the plugin's own turn-end check: it runs only when an agent stops, reads the token count from the agent snapshot, and does nothing below half the threshold. An agent may also end a reply with a `[compact-check]` line on its own; the plugin honours it at turn end.

## Safety rails

- Never acts on an agent with a running turn; only after completed turns.
- Never asks, saves or compacts a finished agent: one whose last reply ends with a `done:`, `failed:` or `resolved:` status line, or a bare `idle`. This applies above `maxThreshold` too (forcing is for agents still working). Nothing is stored: when the agent gets another prompt and its next turn ends unfinished, the normal ask/compact flow runs if it is still over the limit. A flow already under way (asked, saving, compacting) is finished regardless.
- At most one compaction per agent per `compactCooldownMinutes`.
- Above `maxThreshold` the plugin still waits for the current turn to end, and gives one save turn before compacting.
- Per-agent opt-out label; global `enabled: false`; `paseo plugin disable`.
- After a plugin ask it compacts only once the agent confirms its save step with `ready to compact`; above `maxThreshold` it compacts after the one save turn regardless. An agent's own request compacts at once (the agent saved before asking).
- Resumes only after a confirmed compaction: a completed compaction after its own `/compact`, or the context shrinking below half. A `/compact` cancelled by a message that arrived mid-compaction is re-sent once the agent is idle (at most 3 sends), then the plugin stops with a timeline row instead of claiming it is done.
- Every decision is logged as JSON: `paseo plugin logs auto-compact-assist`.

## Requirements

Paseo 0.14.0 or later; Claude agents. License: MIT.

Settings save automatically: switches at once, text fields 500 ms after the last keystroke. A line at the top of the screen shows "Saving…", "Saved" or the error. An invalid value is shown and not saved.

Every field is pre-filled with its current value; the three prompt fields show the built-in text until you change it (saving text equal to the built-in keeps it unset, so future built-in updates still apply).

## Changelog

### Unreleased
- New: `pluginInitiated` setting (**Plugin-initiated compaction** in the settings screen, on by default). Off: no threshold asks, no save prompts and no forcing above `maxThreshold`; agents compact only when they ask.
- Changed: an agent's own request (`request_compaction`, or a `[compact-check]` line the plugin did not ask for) now sends `/compact` directly at turn end, without the save prompt. The tool description and the `pre-compact-save` skill tell agents to save notes and memory before asking. Rails unchanged: never mid-turn, `agentInitiatedMinTokens`, `compactCooldownMinutes`, cancelled-`/compact` retry, opt-out label, providers; resume prompt only when `resume` is on.

### 1.8.0
- New: `request_compaction` agent tool. Any agent Paseo runs can start the save, compact and resume flow itself at a point it judges suitable; same rails as an agent's own `[compact-check]` (`agentInitiatedMinTokens` floor, cooldown, never mid-turn).

### 1.7.0
- New: finished agents (last status line done/failed/resolved, or `idle`) are no longer asked, saved or compacted; the flow runs after their next unfinished turn. Waking them only rebuilt the prompt cache (about 130k weighted tokens each).
- New: `modelLimits` setting (and a "Model limits (JSON)" field in the settings screen): per-model limits matched by substring of the model id. Precedence: label, model, provider, global.

### 1.6.1
- Fix: the plugin no longer says "Compaction done" after a `/compact` that was cancelled. It used to accept any compaction after any earlier `/compact` in the recent timeline; it now requires a completed compaction after the latest `/compact`, or the context dropping below half of its size when `/compact` was sent.
- Fix: a `/compact` cancelled by an incoming message (another agent's finish notification, a watch, a heartbeat) is retried once the agent is idle, up to 3 sends in all. If it is still cancelled, a timeline row says so and nothing is resumed.
- Known limit: a plugin cannot hold incoming messages while `/compact` runs. Paseo delivers agent notifications with `steer`; the Claude provider refuses to steer while compacting, so Paseo replaces the running turn, which cancels the compaction. Holding them needs a Paseo change (see the notes for the request).

### 1.6.0
- Docs: README and overview explain the default thresholds and the local data the plugin stores (see "Defaults and local data").
- The optional `my-context` helper now reads the current native settings (`options.json`: `normalThreshold`, `enabled`, values like `150k`); the legacy `config.json` is only a fallback. Per-provider limits are not read by the helper, which reports the global threshold.
- New setting **Install pre-compact-save skill** (on by default). The plugin bundles the skill and installs it into `~/.claude/skills/pre-compact-save/` when missing, at startup and when the setting is on. Turning it off removes the skill; a copy you edited is moved to `SKILL.md.bak-<date>` instead of being deleted. An existing skill is never overwritten.
- The skill now also tells the agent to save durable user preference patterns (reply style, decisions, workflow, tools, naming, ownership, repeated corrections) to its persistent memory while saving state.
