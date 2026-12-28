import assert from "node:assert/strict";
import test from "node:test";
import { parseEventStart, parseLootDurationUpdate } from "./event-input.js";

void test("parseEventStart accepts an explicit UTC timestamp", () => {
  assert.equal(parseEventStart("2026-08-11T14:30:00.000Z")?.toISOString(), "2026-08-11T14:30:00.000Z");
});

void test("parseEventStart preserves an explicit numeric offset", () => {
  assert.equal(parseEventStart("2026-08-11T14:30:00+02:00")?.toISOString(), "2026-08-11T12:30:00.000Z");
});

void test("parseEventStart rejects timezone-less browser input", () => {
  assert.throws(() => parseEventStart("2026-08-11T14:30"), /must include a timezone/);
});

void test("parseEventStart allows an omitted start time", () => {
  assert.equal(parseEventStart(""), undefined);
});

void test("loot duration patch accepts only supported numeric choices and preserves omission", () => {
  assert.equal(parseLootDurationUpdate(24), 24);
  assert.equal(parseLootDurationUpdate(48), 48);
  assert.equal(parseLootDurationUpdate(undefined), undefined);
  for (const invalid of [null, 0, 25, 72, -24, 24.5, "24", "48", true, {}, [48], NaN]) {
    assert.throws(() => parseLootDurationUpdate(invalid), /24 or 48 hours/);
  }
});
