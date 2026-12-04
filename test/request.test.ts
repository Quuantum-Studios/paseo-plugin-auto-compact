import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeConfig, outOfScope, requestBlocker } from "../shared/options.ts";

const cfg = normalizeConfig({ enabled: true }).cfg;
const lim = { normal: 150_000, max: 250_000 };
const now = 10 * 3_600_000;
const req = { provider: "claude", tokens: 80_000, lim, inFlow: false, compactedAt: 0, now };

test("request_compaction: allowed from agentInitiatedMinTokens, outside a flow and the cooldown", () => {
  assert.equal(requestBlocker(cfg, req), null);
  assert.match(requestBlocker(cfg, { ...req, tokens: 74_999 }) ?? "", /below the 75k minimum/);
  assert.match(requestBlocker(cfg, { ...req, inFlow: true }) ?? "", /already under way/);
  assert.match(requestBlocker(cfg, { ...req, compactedAt: now - 10 * 60_000 }) ?? "", /cooldown ends in 20 min/);
  assert.equal(requestBlocker(cfg, { ...req, compactedAt: now - 30 * 60_000 }), null);
});
test("request_compaction: floor never above normalThreshold (label override)", () => {
  assert.equal(requestBlocker(cfg, { ...req, tokens: 60_000, lim: { normal: 50_000, max: 250_000 } }), null);
});
test("scope: disabled, provider, opt-out label, onlyLabel", () => {
  assert.equal(outOfScope(cfg, "claude"), null);
  assert.match(requestBlocker(normalizeConfig({}).cfg, req) ?? "", /disabled/);
  assert.match(outOfScope(cfg, "codex") ?? "", /provider codex/);
  assert.match(outOfScope(cfg, "claude", { autocompact: "off" }) ?? "", /autocompact=off/);
  const only = normalizeConfig({ enabled: true, onlyLabel: "team=a" }).cfg;
  assert.match(outOfScope(only, "claude", { team: "b" }) ?? "", /team=a/);
  assert.equal(outOfScope(only, "claude", { team: "a" }), null);
});
