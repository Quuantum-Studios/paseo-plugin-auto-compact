// Turn-end handler, driven through fakes of the plugin server and the agent API.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Plugin sources import siblings without the .ts extension (the bundler resolves them); do the same here.
registerHooks({
  resolve(spec, ctx, next) {
    try { return next(spec, ctx); } catch (e) {
      if (spec.startsWith(".") && !spec.endsWith(".ts")) return next(spec + ".ts", ctx);
      throw e;
    }
  },
});
process.env.HOME = mkdtempSync(join(tmpdir(), "ac-flow-")); // state.json goes here, never into the real home

const { registerCompactAssist } = await import("../server/compact.ts");
const { useSettingsReader } = await import("../server/config.ts");

let settings: Record<string, unknown> = {};
useSettingsReader({ read: async () => ({ status: "ready", values: settings }) });

interface World { tokens: number; running: boolean; labels: Record<string, string>; items: unknown[]; sent: string[]; rows: string[] }
// Flow state persists in state.json across setups, so each test uses its own agent id unless it shares one on purpose.
let n = 0;
const stops: (() => void)[] = []; // stopped after each test even when an assertion fails, so no watch timer keeps node alive
function setup(id = `agent-${++n}`) {
  const w: World = { tokens: 0, running: false, labels: {}, items: [], sent: [], rows: [] };
  const ref = {
    refresh: async () => {},
    current: () => ({ labels: w.labels, status: w.running ? "running" : "idle", activeTurn: w.running ? {} : null, model: "claude-opus", lastUsage: { contextWindowUsedTokens: w.tokens } }),
    timeline: {
      refetch: async () => ({ entries: w.items.map((item) => ({ item })) }),
      append: async (r: { data: { note: string } }) => { w.rows.push(r.data.note); },
    },
    send: async (msg: string) => { w.sent.push(msg); },
  };
  const paseo = { agents: { ref: () => ref } };
  let onTurnEnded: (e: unknown, c: unknown) => Promise<void> = async () => {};
  let tool: { execute: (i: { reason: string }, c: unknown) => Promise<{ text: string; isError?: boolean }> } | undefined;
  const server = {
    before: (_: string, fn: (a: { request: { purpose: string; tools: unknown[] } }) => unknown) => {
      const request = { purpose: "interactive", tools: [] as unknown[] };
      fn({ request });
      tool = request.tools[0] as typeof tool;
    },
    on: (_: string, fn: typeof onTurnEnded) => { onTurnEnded = fn; },
  };
  const stop = registerCompactAssist(server as never);
  stops.push(stop);
  const turnEnd = (reply: string) => {
    w.items.push({ type: "user_message", text: "work on the task" }, { type: "assistant_message", text: reply });
    return onTurnEnded({ outcome: { kind: "completed" }, agent: { id, provider: "claude" } }, { paseo });
  };
  const request = (reason: string) => tool!.execute({ reason }, { agent: { id, provider: "claude" }, paseo });
  return { w, turnEnd, request, stop, id };
}

beforeEach(() => { settings = { enabled: true, resume: false }; });
afterEach(() => { for (const stop of stops.splice(0)) stop(); });
const check = (ready = "yes") => `[compact-check] ctx=100k ready=${ready} quality_risk=5 confidence=90 reason=sub-task done`;

test("pluginInitiated=false: no ask and no forcing at any token count", async () => {
  settings.pluginInitiated = false;
  const { w, turnEnd, stop } = setup();
  for (const t of [150_000, 249_999, 250_000, 900_000]) { w.tokens = t; await turnEnd("still working"); }
  assert.deepEqual(w.sent, []);
  assert.deepEqual(w.rows, []);
  stop();
});

test("pluginInitiated=true (default): ask, save turn and forcing unchanged", async () => {
  const a = setup();
  a.w.tokens = 160_000; await a.turnEnd("still working");
  assert.match(a.w.sent[0] ?? "", /\[compact-check\]/);
  // Our ask's reply still goes through the save turn before /compact.
  await a.turnEnd(check());
  assert.match(a.w.sent[1] ?? "", /pre-compact-save/);
  await a.turnEnd("ready to compact");
  assert.equal(a.w.sent[2], "/compact");

  const f = setup();
  f.w.tokens = 260_000; await f.turnEnd("still working");
  assert.match(f.w.sent[0] ?? "", /mandatory/);
});

test("request_compaction: /compact at turn end, no save turn (plugin-initiated off)", async () => {
  settings.pluginInitiated = false;
  const { w, turnEnd, request, stop } = setup();
  w.tokens = 100_000;
  const r = await request("sub-task done");
  assert.equal(r.isError, undefined);
  await turnEnd("notes saved, ending turn");
  assert.deepEqual(w.sent, ["/compact"]);
  stop();
});

test("unsolicited [compact-check] ready=yes: /compact directly, no save turn", async () => {
  settings.pluginInitiated = false;
  const { w, turnEnd, stop } = setup();
  w.tokens = 100_000;
  await turnEnd(`saved notes\n${check()}`);
  assert.deepEqual(w.sent, ["/compact"]);
  stop();
});

test("rails: floor, never mid-turn, cooldown, autoCompact off", async () => {
  settings.pluginInitiated = false;
  const { w, turnEnd, request, stop } = setup();
  w.tokens = 50_000;
  assert.match((await request("x")).text, /below the 75k minimum/);
  await turnEnd(check());
  assert.deepEqual(w.sent, [], "below the floor");

  w.tokens = 100_000;
  await request("x");
  w.running = true; await turnEnd("busy");
  assert.deepEqual(w.sent, [], "running turn: request kept");
  w.running = false; await turnEnd("idle now");
  assert.deepEqual(w.sent, ["/compact"]);
  assert.match((await request("again")).text, /already under way/);

  // Compaction lands: the flow ends (resume off), and the cooldown now refuses further requests.
  w.items.push({ type: "user_message", text: "/compact" }, { type: "compaction", status: "completed" });
  w.tokens = 20_000;
  await turnEnd("compacted");
  w.tokens = 100_000;
  assert.match((await request("again")).text, /cooldown/);
  await turnEnd(check());
  assert.deepEqual(w.sent, ["/compact"]);
  stop();
});

test("autoCompact=false: agent request leaves a row instead of sending /compact", async () => {
  settings = { enabled: true, autoCompact: false, compactCooldownMinutes: 0 };
  const { w, turnEnd, stop } = setup();
  w.tokens = 100_000;
  await turnEnd(check());
  assert.deepEqual(w.sent, []);
  assert.match(w.rows.at(-1) ?? "", /Type \/compact/);
  stop();
});

test("autocompact=off label: request refused, nothing sent", async () => {
  const { w, turnEnd, request, stop } = setup();
  w.labels = { autocompact: "off" };
  w.tokens = 300_000;
  assert.match((await request("x")).text, /autocompact=off/);
  await turnEnd(check());
  assert.deepEqual(w.sent, []);
  stop();
});
