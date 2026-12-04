// Generated from the tested helper script and skill. Installed only by the opt-in Command Center actions.
export const MY_CONTEXT_SCRIPT = `#!/usr/bin/env python3
"""Print this agent's current context size: ctx=<tokens> threshold=<t> <ok|consider|compact>.
Uses $PASEO_AGENT_ID -> ~/.paseo/agents/*/<id>.json (persistence.sessionId) -> <sessionId>.jsonl last usage.
Without PASEO_AGENT_ID: newest transcript for the current directory. Reads only the file tail."""
import glob, json, os, re, sys

HOME = os.path.expanduser("~")
DEFAULT_THRESHOLD = 150000

def settings():
    """Current native plugin settings (options.json values); legacy config.json only as a fallback for pre-1.2 installs."""
    for path in (f"{HOME}/.paseo/plugin-settings/auto-compact-assist/options.json", f"{HOME}/.paseo/plugin-data/auto-compact-assist/config.json"):
        try:
            data = json.load(open(path))
        except Exception:
            continue
        return data.get("values", data) if isinstance(data, dict) else {}
    return {}

def tokens(v):
    """Token value as a number or a string like 150k / 1.5m."""
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return int(v)
    m = isinstance(v, str) and re.fullmatch(r"\\s*([0-9.]+)\\s*([km]?)\\s*", v.lower())
    try:
        return int(float(m.group(1)) * {"": 1, "k": 1000, "m": 1000000}[m.group(2)]) if m else None
    except ValueError:
        return None

def threshold(cfg=None):
    cfg = settings() if cfg is None else cfg
    return tokens(cfg.get("normalThreshold")) or tokens(cfg.get("thresholdTokens")) or DEFAULT_THRESHOLD

def roots():
    return [f"{HOME}/.claude/projects"] + glob.glob(f"{HOME}/.paseo/zerosub/homes/*/projects")

def transcript():
    aid = os.environ.get("PASEO_AGENT_ID", "")
    if aid:
        for rec in glob.glob(f"{HOME}/.paseo/agents/*/{aid}.json"):
            try:
                sid = (json.load(open(rec)).get("persistence") or {}).get("sessionId")
            except Exception:
                continue
            files = [f for r in roots() for f in glob.glob(f"{r}/*/{sid}.jsonl")] if sid else []
            if files:
                return max(files, key=os.path.getmtime)
    # fallback: newest transcript for this directory
    enc = os.getcwd().replace("/", "-").replace(".", "-").replace("_", "-")
    files = [f for r in roots() for f in glob.glob(f"{r}/{enc}/*.jsonl")]
    return max(files, key=os.path.getmtime) if files else None

def tail_lines(path, nbytes=400_000):
    with open(path, "rb") as f:
        f.seek(0, 2)
        f.seek(max(0, f.tell() - nbytes))
        return f.read().decode("utf-8", "ignore").splitlines()

def context_tokens(path):
    for line in reversed(tail_lines(path)):
        if "compact_boundary" in line:  # compaction after the last usage: use its post size
            try:
                return json.loads(line)["compactMetadata"]["postTokens"]
            except Exception:
                continue
        if '"usage"' not in line:
            continue
        try:
            u = json.loads(line).get("message", {}).get("usage")
        except Exception:
            continue
        if u:
            return u.get("input_tokens", 0) + u.get("cache_read_input_tokens", 0) + u.get("cache_creation_input_tokens", 0)
    return None

def hook_mode():
    """PostToolUse hook: silent unless the plugin is enabled, this is a Paseo agent, ctx >= threshold, and not reminded in the last 10 min."""
    import time
    try:
        data = json.load(sys.stdin)
    except Exception:
        return
    cfg = settings()
    if not cfg.get("enabled") or not os.environ.get("PASEO_AGENT_ID"):
        return
    path = data.get("transcript_path")
    n = context_tokens(path) if path and os.path.exists(path) else None
    t = threshold(cfg)
    if n is None or n < t:
        return
    stamp = f"/tmp/my-context-remind-{data.get('session_id', 'x')}"
    try:
        if time.time() - os.path.getmtime(stamp) < 600:
            return
    except OSError:
        pass
    open(stamp, "w").close()
    msg = (f"Context is ~{n // 1000}k tokens (threshold {t // 1000}k). At your next safe point (nothing mid-edit, no unsaved reasoning) "
           "end your reply with: [compact-check] ctx=<n> ready=<yes|no> quality_risk=<0-100> confidence=<0-100> reason=<few words>. See the pre-compact-save skill.")
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": msg}}))

if "--hook" in sys.argv:
    hook_mode()
    sys.exit(0)

t = threshold()
path = transcript()
n = context_tokens(path) if path else None
if n is None:
    print(f"ctx=unknown threshold={t} ok")
    sys.exit(0)
hint = "compact" if n >= t else "consider" if n >= t * 0.5 else "ok"
print(f"ctx={n} threshold={t} {hint}")
`;

export const PRE_COMPACT_SKILL = `---
name: pre-compact-save
description: Run before ANY context compaction (/compact, auto-compact, new session handoff), and use its [compact-check] protocol to ask for a compaction yourself. Saves working state to project files, durable learnings, and skill improvements, then says "ready to compact". Use when told to compact, when \`my-context\` says \`compact\` at a natural stopping point, or when asked "save before compacting".
---

# Pre-compact save

Compaction keeps a lossy summary; anything not on disk may be lost. Never write secrets anywhere.

## When to check your context (all agents, on your own initiative)
Agents cannot see their token count, so run \`my-context\` (in \`~/.local/bin\`, instant). It prints \`ctx=<tokens> threshold=<t> <ok|consider|compact>\`.
- Run it at natural stopping points: after finishing a sub-task, before starting a big new one, before a long read/search. Not every turn.
- \`ok\`: carry on. \`consider\`: fine to wait for the next stopping point. \`compact\`: emit the \`[compact-check]\` line (below) at the end of this turn, if safe.
- Safe means nothing mid-edit, no unsaved reasoning, no open thread you would lose. If unsafe, emit \`ready=no\` or just carry on and re-check at the next stopping point.
- Put the real number from \`my-context\` in \`ctx=\`. If it prints \`ctx=unknown\`, skip the check.

## Protocol with the auto-compact plugin (all agents)
One line, anywhere in your reply (it need not be last; a status line may follow):

    [compact-check] ctx=<estimate> ready=<yes|no> quality_risk=<0-100> confidence=<0-100> reason=<few words, max 80 chars>

- \`ctx\` is the number from \`my-context\`; the plugin uses its own measurement anyway.
- \`ready=yes\` only if compacting now would not hurt your work: nothing mid-edit, no unsaved reasoning, no open thread you would forget.
- \`quality_risk\`: your estimate that compaction degrades the task (0 safe, 100 certain). \`confidence\`: how sure you are of that estimate.
- The plugin compacts only when \`ready=yes\`, risk <= 30 and confidence >= 70 (defaults). Otherwise it re-asks later. \`ready=no\` is always fine.
- Plugin ask: when context is large the plugin asks you; answer with exactly one such line.
- Your own initiative: at a natural stopping point, run \`my-context\`; if it says \`compact\`, do steps 1-3 below first, then end your turn with the line. The plugin honours it from 75k tokens up and sends \`/compact\` straight away: no save prompt follows, so save before you emit the line.
- Or call the \`request_compaction\` tool (reason: a few words) at that point instead of writing the line: same rule (save first, the plugin then sends \`/compact\` at turn end), same 75k floor, and its reply says if the request was refused.
- After a plugin ask: if the plugin then says "Compaction approved", do steps 1-3 below and reply with the exact line \`ready to compact\`; the plugin then sends \`/compact\`.
- After any compaction the plugin may send "resume from your saved notes": reread your notes and continue.
- Opt out: an agent labelled \`autocompact=off\` is never touched. Do not emit the line while a user is actively mid-conversation with you about live work.

## 1. Working state -> files
Write to the project's own notes: \`TODO.md\`, \`NOTES.md\`, or \`memory/\` (else create \`TODO.md\` at the repo/worktree root, or the task's data dir if given). Include: goal, done, next, branch/PR/worktree paths, commands to re-run, failing tests or open questions, decisions and why. A cold reader must resume from it alone.

## 2. Durable learnings
Facts true beyond this task (tool quirks, paths, recipes, failure modes + fixes): append one dated line each to the project's learnings/memory file. Skip what the repo or an existing note already records.

## 2b. User preference patterns
Note how the user wants things done, seen this session: reply style, decision handling, workflow, tools, naming, who owns what, repeated corrections. Save only durable patterns (not one-off asks) to your persistent memory (user/feedback memories, one fact per file, update an existing one rather than duplicate), or the project's notes if that is where you keep memory. Never secrets.

## 3. Skills
For each skill used or missed this session: if a step was wrong, missing, or needed a workaround, fix it (minimal edit, back up first: \`cp SKILL.md SKILL.md.bak-<date>\`). If a repeatable procedure was done by hand, add or draft a skill. Global skills (\`~/.claude/skills\`): edit only if the user already allowed it; otherwise list the proposed change in the notes file.

## 4. Confirm
Reply with: files written (paths), skills changed, then the line \`ready to compact\`. If a step has nothing to save, say "nothing" and move on.
`;
