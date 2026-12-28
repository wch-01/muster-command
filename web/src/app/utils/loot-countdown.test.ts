import assert from "node:assert/strict";
import test from "node:test";
import { lootCountdown, type LootRaffleTiming } from "./loot-countdown";

const deadline = Date.parse("2026-12-29T12:00:00Z");
const open: LootRaffleTiming = {
  status: "OPEN",
  endsAt: new Date(deadline).toISOString(),
  automaticDrawEnabled: true,
};

void test("loot countdown handles pre-end, due, and drawn pools distinctly", () => {
  assert.equal(lootCountdown({ ...open, endsAt: null }, deadline), "Loot timer not started");
  assert.equal(lootCountdown(open, deadline - 1000), "Loot open — scheduled draw in 00:00:01");
  assert.equal(lootCountdown(open, deadline - 1), "Loot open — scheduled draw in 00:00:01");
  assert.equal(lootCountdown(open, deadline), "Scheduled draw due (awaiting draw)");
  assert.equal(lootCountdown(open, deadline + 60_000), "Scheduled draw due (awaiting draw)");
  assert.equal(lootCountdown({ ...open, endsAt: null, status: "DRAWN" }, deadline), "Loot drawn");
});

void test("uses current time rather than decremented state and supports forty-eight hours", () => {
  assert.equal(lootCountdown(open, deadline - 172_800_000), "Loot open — scheduled draw in 48:00:00");
  assert.equal(lootCountdown(open, deadline - 3723_000), "Loot open — scheduled draw in 01:02:03");
  const extended = { ...open, endsAt: new Date(deadline + 3600_000).toISOString() };
  assert.equal(lootCountdown(extended, deadline), "Loot open — scheduled draw in 01:00:00");
});

void test("manual pool does not imply scheduled automatic draw or a hard cutoff", () => {
  const manual = { ...open, automaticDrawEnabled: false };
  assert.equal(lootCountdown(manual, deadline - 30_000), "Loot open — deadline in 00:00:30");
  assert.equal(lootCountdown(manual, deadline), "Loot deadline reached (awaiting manual draw)");
  assert.equal(lootCountdown(undefined, deadline), "Loot pool unavailable");
  assert.equal(lootCountdown({ ...open, endsAt: "invalid" }, deadline), "Loot deadline unavailable");
});