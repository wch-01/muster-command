import assert from "node:assert/strict";
import test from "node:test";
import { calendarInput, signupLabel, signupPages } from "./event-publishing";

void test("automatic buttons shorten context first, custom labels override it", () => {
  const role = { category: "Fleet".repeat(30), label: "Fighter pilot" };
  assert.equal(signupLabel(role).length, 80);
  assert.ok(signupLabel(role).endsWith("…: Fighter pilot"));
  assert.equal(signupLabel({ ...role, buttonLabel: "  Escort " }), "Escort");
  assert.equal(signupLabel({ ...role, label: "x".repeat(79) }), "x".repeat(79));
});

void test("guided signup includes every role after the direct button limit", () => {
  const slots = Array.from({ length: 41 }, (_, i) => i);
  assert.equal(signupPages(slots.slice(0, 23)).length, 1);
  assert.deepEqual(signupPages(slots.slice(0, 24)).map(p => p.length), [20, 4]);
  assert.deepEqual(signupPages(slots).flat(), slots);
});

void test("calendar opt-in requires start, location and valid whole minutes", () => {
  const start = "2030-01-01T00:00:00Z";
  const fields = { publishScheduledEvent: true, scheduledEventLocation: "  Hangar A ", scheduledEventId: "123456789012345678" };
  assert.throws(() => calendarInput(fields));
  assert.throws(() => calendarInput({ ...fields, scheduledEventLocation: " " }, start));
  for (const durationMinutes of [0, 1.5, 10081]) {
    assert.throws(() => calendarInput({ ...fields, durationMinutes }, start));
  }
  assert.deepEqual(calendarInput(fields, start), { ...fields, scheduledEventLocation: "Hangar A", durationMinutes: 120 });
  assert.deepEqual(calendarInput({ ...fields, publishScheduledEvent: false }), { publishScheduledEvent: false });
});
