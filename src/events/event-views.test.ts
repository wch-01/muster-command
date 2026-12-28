import assert from "node:assert/strict";
import test from "node:test";
import { eventComponents, eventEmbed, eventReportEmbed, signupPage } from "./event-views.js";

const baseEvent = {
  id: "event-1",
  guildId: "guild-1",
  channelId: null,
  reportChannelId: null,
  messageId: null,
  createdById: "owner-1",
  createdByName: "Owner",
  name: "Operation Test",
  description: null,
  logoUrl: null,
  startsAt: new Date("2026-08-11T14:00:00.000Z"),
  endedAt: null,
  status: "OPEN" as const,
  lootDurationHours: 24,
  resourceLootPolicy: "ANY",
  resourceInstructions: null,
  lootInstructions: null,
  lootAwardMethod: "FULL_QUANTITY",
  lootRepeatWinnerMode: "DIFFERENT_WINNERS",
  createdAt: new Date("2026-08-11T12:00:00.000Z"),
  updatedAt: new Date("2026-08-11T12:00:00.000Z"),
};


type Panel = Parameters<typeof eventEmbed>[0];
const fleet = {
  id: "fleet", eventId: baseEvent.id, kind: "FLEET", name: "Expedition Fleet",
  scheduleMode: "EVENT_START", startsAt: null, timingNote: "Rally at station", predecessorGroupId: null, sortOrder: 0,
};
const ground = {
  ...fleet, id: "ground", kind: "GROUND", name: "Recovery", scheduleMode: "AFTER_GROUP",
  timingNote: "Deploy when clear", predecessorGroupId: fleet.id, sortOrder: 1,
};
const role = (id: string, category: string, label: string, assignmentGroup = "ship") => ({
  id, category, label, assignmentGroup, groupId: assignmentGroup === "ground" ? ground.id : fleet.id,
  eventId: baseEvent.id, sortOrder: 0, capacity: 1, assignments: [], buttonLabel: null, shipDescription: null,
});
const fixture = (): Panel => ({
  ...baseEvent, groups: [fleet, ground],
  slots: [
    { ...role("captain", "Polaris", "Captain"), shipDescription: "Flagship" },
    { ...role("gunner", "Polaris", "Gunner"), shipDescription: "Flagship" },
    { ...role("escort", "Escorts", "Pilot"), capacity: 3, buttonLabel: "Fly escort" },
    role("medic", "Recovery", "Medic", "ground"),
    { ...role("extra", "Extra Crew", "Extra Crew", "extra"), groupId: null },
  ],
});

void test("fleet timing, ship descriptions and Extra Crew appear once in both rosters", () => {
  for (const render of [eventEmbed, eventReportEmbed]) {
    const fields = render(fixture()).toJSON().fields!;
    assert.deepEqual(fields.map(field => field.name), ["Expedition Fleet", "Polaris", "Escorts", "Recovery", "Extra Crew"]);
    const text = JSON.stringify(fields);
    for (const term of ["At event start", "Rally at station", "Flagship", "Extra Crew"]) {
      assert.equal(text.split(term).length, 2);
    }
    assert.match(fields[1].value, /Captain.*\n.*Gunner/);
    assert.match(fields[2].value, /0\/3/);
    assert.match(fields[3].value, /After Expedition Fleet.*\nDeploy when clear/);
  }
});

void test("direct signup groups ships and teams, honors overrides and keeps long roles intact", () => {
  const event = fixture();
  const rows = eventComponents(event);
  assert.deepEqual(rows.slice(0, 4).map(r => r.components.map(b => ("label" in b.data ? b.data.label : ""))), [
    ["Polaris: Captain", "Polaris: Gunner"], ["Fly escort"], ["Recovery: Medic"], ["Extra Crew"],
  ]);
  assert.equal(rows[3].components[0].data.disabled, true);
  event.slots[0].category = "🚀".repeat(90);
  event.slots[1].label = "x".repeat(80);
  const labels = eventComponents(event).flatMap(r => r.components.map(b => "label" in b.data ? b.data.label! : ""));
  assert.match(labels[0], /…: Captain$/);
  assert.equal(labels[1], event.slots[1].label);
  assert.ok(labels.every(label => label.length <= 80));
});

void test("direct controls fit through 23 slots, guided pages cover every larger slot exactly once", () => {
  for (let size = 0; size <= 65; size++) {
    const event = fixture();
    event.slots = Array.from({ length: size }, (_, i) => role(String(i), "Ship " + i, "Pilot"));
    const ids = (rows: ReturnType<typeof eventComponents>) => {
      assert.ok(rows.length <= 5);
      return rows.flatMap(r => {
        assert.ok(r.components.length > 0 && r.components.length <= 5);
        return r.toJSON().components.map(button => "custom_id" in button ? button.custom_id : "");
      });
    };
    const panel = ids(eventComponents(event));
    assert.ok(panel.includes("event:copy:event-1") && panel.includes("event:leave:event-1"));
    if (size <= 23) {
      assert.deepEqual(panel.slice(0, -2), event.slots.map(slot => "event:join:" + slot.id));
      continue;
    }
    assert.equal(panel[0], "event:page:event-1:0");
    const choices = [];
    for (let page = 0; page < Math.ceil(size / 20); page++) {
      const view = signupPage(event, page);
      const nav = view.components.at(-1)!.components;
      assert.equal(nav[0].data.disabled, page === 0);
      assert.equal(nav[1].data.disabled, (page + 1) * 20 >= size);
      choices.push(...ids(view.components).filter(id => id.startsWith("event:pick:")));
    }
    assert.deepEqual(choices, event.slots.map(slot => "event:pick:event-1:" + slot.id));
  }
});

void test("guided buttons respect capacity, Extra Crew lock and closed events", () => {
  const event = fixture();
  const disabled = () => signupPage(event, 0).components.flatMap(r => r.components.map(b => b.data.disabled));
  assert.deepEqual(disabled(), [false, false, false, false, true]);
  for (const slot of event.slots.slice(0, -1)) slot.assignments = Array(slot.capacity).fill({ discordTag: "Member" });
  assert.deepEqual(disabled(), [true, true, true, true, false]);
  event.status = "CLOSED";
  assert.ok(disabled().every(Boolean));
});

void test("large rosters stay within Discord embed limits", () => {
  const event = fixture();
  event.description = "x".repeat(5000);
  event.slots = Array.from({ length: 40 }, (_, i) => ({
    ...role(String(i), "Ship " + i, "Pilot"), shipDescription: "x".repeat(1100),
  }));
  for (const embed of [eventEmbed(event), eventReportEmbed(event)]) {
    assert.ok(embed.length <= 6000);
    const fields = embed.toJSON().fields!;
    assert.ok(fields.length <= 25);
    assert.equal(fields.at(-1)?.name, "Additional assignments");
  }
});
