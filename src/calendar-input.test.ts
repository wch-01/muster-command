import assert from "node:assert/strict";
import test from "node:test";
import { calendarOptions } from "./calendar-input.js";
import { normalizeActivityGroups } from "./event-groups.js";

const start = new Date(Date.now() + 3600000);
const input = { publishScheduledEvent: true, scheduledEventLocation: " Pyro " };

void test("calendar requires server and event opt-in, a future time, location and valid duration", () => {
  assert.equal(calendarOptions({}, undefined, false).publishScheduledEvent, false);
  assert.throws(() => calendarOptions(input, start, false));
  assert.throws(() => calendarOptions(input, undefined, true));
  assert.throws(() => calendarOptions(input, new Date(0), true));
  assert.throws(() => calendarOptions({ publishScheduledEvent: true }, start, true));
  for (const durationMinutes of [0, -12, 1.1, 10081]) {
    assert.throws(() => calendarOptions({ ...input, durationMinutes }, start, true));
  }
  assert.equal(calendarOptions(input, start, true).durationMinutes, 120);
});

void test("an opt-out retains the original ID for cancellation and rejects substitution", () => {
  const scheduledEventId = "123456789012345678";
  const prior = calendarOptions({ ...input, scheduledEventId }, start, true);
  assert.equal(calendarOptions({ publishScheduledEvent: false }, start, true, prior).scheduledEventId, scheduledEventId);
  assert.throws(() => calendarOptions({ scheduledEventId: "123456789012345679" }, start, true, prior));
  assert.equal(calendarOptions({ scheduledEventId }, start, true).scheduledEventId, null);
});

void test("template and event parsing preserve ship descriptions and role buttons", () => {
  const roles = [{ label: "Captain", capacity: 1, buttonLabel: " Command " }];
  const [fleet, ground] = normalizeActivityGroups([
    { ships: [{ name: "Polaris", shipDescription: " Transport ", roles }] },
    { kind: "GROUND", roles },
  ]);
  assert.equal(fleet.ships[0].shipDescription, "Transport");
  assert.equal(fleet.ships[0].roles[0].buttonLabel, "Command");
  assert.equal(ground.roles[0].buttonLabel, "Command");
});
