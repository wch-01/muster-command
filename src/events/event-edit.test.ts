import test from "node:test";
import assert from "node:assert/strict";
import { normalizeActivityGroups } from "../event-groups.js";
import { normalizeExtraSlots, normalizeConfirmedRemovals, planEventRoster } from "./event-edit.js";
import type { EventWithSlots } from "./event-service.js";

const group = (id: string, scheduleMode = "AS_DIRECTED") => ({ id, eventId: "event", kind: "GROUND",
  name: id, scheduleMode, startsAt: null, timingNote: null, predecessorGroupId: null, sortOrder: 0 });
const slot = (id: string, groupId: string | null, occupants: number) => ({
  id, eventId: "event", groupId, category: "Crew", assignmentGroup: "ground", label: "Medic",
  capacity: 3, sortOrder: 0, shipDescription: null, buttonLabel: null,
  assignments: Array.from({length: occupants}, (_, i) => ({ id: id + "-" + i, eventId: "event", crewSlotId: id,
    groupId, assignmentGroup: "ground", discordUserId: "person-" + i, discordTag: "Crew " + i, createdAt: new Date(0) })),
});
const roster = (groups: ReturnType<typeof group>[], slots: ReturnType<typeof slot>[]): Pick<EventWithSlots,"groups"|"slots"> => ({ groups, slots });
const seed = (groupId: string, slotId?: string, capacity = 3, mode = "AS_DIRECTED") => ({
  clientId: groupId, existingId: groupId, kind: "GROUND", name: groupId + " renamed", scheduleMode: mode,
  roles: [{ existingId: slotId, label: "Medic renamed", capacity }]
});

test("full edit retains assigned and duplicate-role identities, removes only omitted empty rows", () => {
  const prior = roster([group("g")], [slot("a", "g", 2), slot("b", "g", 0), slot("c", "g", 0)]);
  const plan = planEventRoster(prior, normalizeActivityGroups([{ ...seed("g", "a"),
    roles: [{ existingId: "a", label: "Medic", capacity: 3 }, { existingId: "b", label: "Medic", capacity: 2 }] }]), []);
  assert.equal(plan.groups[0].id, "g");
  assert.deepEqual(plan.slots.map(row => row.id), ["a", "b"]);
  assert.deepEqual(plan.deleteSlots, ["c"]);
  assert.deepEqual(plan.assignmentGroupUpdates, []);
});

test("full edit refuses occupied removal, capacity shrink and unknown/duplicate IDs", () => {
  const old = roster([group("g")], [slot("a", "g", 2)]);
  assert.throws(() => planEventRoster(old, normalizeActivityGroups([seed("g")]), []), /affected signups/);
  assert.throws(() => planEventRoster(old, normalizeActivityGroups([seed("g","a",1)]), []), /already has 2 signups/);
  assert.throws(() => planEventRoster(old, normalizeActivityGroups([seed("g","foreign")]), []), /invalid or duplicate ID/);
  assert.throws(() => planEventRoster(old, normalizeActivityGroups([{ ...seed("g","a"), roles: [{ existingId:"a",label:"A",capacity:3 },{ existingId:"a",label:"B",capacity:3 }] }]), []), /invalid or duplicate ID/);
});

test("full edit rejects introducing double-booking among retained crew", () => {
  const old = roster([group("a"),group("b")], [slot("s1","a",1),slot("s2","b",1)]);
  assert.throws(() => planEventRoster(old, normalizeActivityGroups([seed("a","s1",3,"EVENT_START"),seed("b","s2",3,"EVENT_START")]), []), /double-book/);
});

test("legacy ungrouped role keeps slot and assignment IDs when grouped", () => {
  const old = roster([], [slot("legacy",null,1)]);
  const input = seed("new","legacy"); delete (input as { existingId?: string }).existingId;
  const plan = planEventRoster(old, normalizeActivityGroups([input]), []);
  assert.equal(plan.slots[0].id,"legacy");
  assert.deepEqual(plan.assignmentGroupUpdates,[{id:"legacy-0",groupId:plan.groups[0].id}]);
});

test("extra crew is validated and cannot be the only role", () => {
  const extras=normalizeExtraSlots([{label:"Extra Crew",category:"Extra",capacity:5}]);
  assert.throws(() => normalizeExtraSlots([{label:"Extra Crew",category:"Extra",capacity:26}]), /capacity/);
  assert.throws(() => planEventRoster(roster([],[]),[],extras), /at least one fleet or ground-team role/i);
});

test("occupied removal requires exactly confirmed assignment IDs and rejects stale or foreign IDs", () => {
  const prior = roster([group("g")], [slot("a", "g", 2), slot("b", "g", 1)]);
  const seeds = normalizeActivityGroups([seed("g", "b")]);
  assert.throws(() => planEventRoster(prior,seeds,[],["a-0"]), /affected signups/);
  assert.throws(() => planEventRoster(prior,seeds,[],["a-0","a-1","b-0"]), /affected signups/);
  assert.throws(() => planEventRoster(prior,seeds,[],["a-0","a-0"]), /affected signups/);
  const plan=planEventRoster(prior,seeds,[],["a-1","a-0"]);
  assert.deepEqual(plan.removedAssignments,["a-0","a-1"]);
  assert.deepEqual(plan.deleteSlots,["a"]);
  assert.deepEqual(plan.slots.map(row=>row.id),["b"]);
  assert.throws(() => normalizeConfirmedRemovals(true), /confirmation/);
  assert.throws(() => normalizeConfirmedRemovals(["a","a"]), /confirmation/);
});
