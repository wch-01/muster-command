import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import type { ActivityGroupSeed } from "../event-groups.js";
import { eventInclude, type EventWithSlots } from "./event-service.js";
import { groupsConflict } from "./schedule-conflicts.js";

export class EventEditConflict extends Error {}
type ExtraSlot = { existingId?: string; category: string; label: string; buttonLabel?: string; capacity: number };
type EditGroup = { id: string; kind: string; name: string; scheduleMode: string; startsAt: Date | null; timingNote: string | null; predecessorGroupId: string | null; sortOrder: number };
type EditSlot = { id: string; groupId: string | null; category: string; assignmentGroup: string; label: string; capacity: number; buttonLabel: string | null; shipDescription: string | null; sortOrder: number };

export function normalizeExtraSlots(value: unknown): ExtraSlot[] {
  if (!Array.isArray(value) || value.length > 30) throw new Error("Invalid extra crew slots.");
  return value.map(value => {
    const row = value as Partial<ExtraSlot> | null;
    if (!row || typeof row !== "object" || typeof row.label !== "string" || !row.label.trim() ||
        typeof row.category !== "string" || !row.category.trim() ||
        !Number.isInteger(row.capacity) || row.capacity! < 1 || row.capacity! > 25 ||
        (row.buttonLabel !== undefined && typeof row.buttonLabel !== "string") ||
        (row.existingId !== undefined && (typeof row.existingId !== "string" || !row.existingId))) {
      throw new Error("Extra crew needs a valid label, category and whole-number capacity from 1 through 25.");
    }
    return { existingId: row.existingId, label: row.label.trim().slice(0, 80), category: row.category.trim().slice(0, 100),
      buttonLabel: row.buttonLabel?.trim().slice(0, 80) || undefined, capacity: row.capacity! };
  });
}

// Only exact assignment identities, not a blanket flag, may authorize a removal.
export function normalizeConfirmedRemovals(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some(id => typeof id !== "string" || !id || id.length > 100) || new Set(value).size !== value.length) {
    throw new Error("Invalid signup removal confirmation.");
  }
  return value;
}

// Build a complete roster replacement without ever replacing the identities of retained rows.
export function planEventRoster(event: Pick<EventWithSlots, "groups" | "slots">, seeds: ActivityGroupSeed[], extras: ExtraSlot[], confirmedRemovalIds: string[] = []) {
  const priorGroups = new Map(event.groups.map(g => [g.id, g]));
  const priorSlots = new Map(event.slots.map(s => [s.id, s]));
  const seenGroups = new Set<string>();
  const seenSlots = new Set<string>();
  const groupIds = new Map<string, string>();
  const groups: EditGroup[] = seeds.map((g, sortOrder) => {
    const prior = g.existingId ? priorGroups.get(g.existingId) : undefined;
    if (g.existingId && (!prior || seenGroups.has(prior.id) || prior.kind !== g.kind)) {
      throw new EventEditConflict("A retained fleet or team has an invalid or duplicate ID.");
    }
    const id = prior?.id ?? randomUUID();
    seenGroups.add(id);
    groupIds.set(g.key, id);
    return { id, kind: g.kind, name: g.name, scheduleMode: g.scheduleMode, startsAt: g.startsAt ?? null,
      timingNote: g.timingNote ?? null, predecessorGroupId: null, sortOrder };
  });
  const slots: EditSlot[] = [];
  const assignmentGroupUpdates: { id: string; groupId: string | null }[] = [];
  const memberGroups = new Map<string, Set<string>>();
  const groupsById = new Map(groups.map(g => [g.id, g]));
  function addSlot(input: Omit<EditSlot, "id" | "sortOrder"> & { existingId?: string }) {
    const { existingId, ...data } = input;
    const prior = existingId ? priorSlots.get(existingId) : undefined;
    if (existingId && (!prior || seenSlots.has(prior.id) || prior.assignmentGroup !== data.assignmentGroup)) {
      throw new EventEditConflict("A retained crew role has an invalid or duplicate ID.");
    }
    if (prior?.assignments.length) {
      if (prior.groupId !== null && prior.groupId !== data.groupId) {
        throw new EventEditConflict(`Move the signed-up crew out of "${prior.label}" before moving it to another group.`);
      }
      if (prior.assignments.length > data.capacity) {
        throw new EventEditConflict(`"${prior.label}" already has ${prior.assignments.length} signups. Increase the capacity or move the crew first.`);
      }
      for (const assignment of prior.assignments) {
        if (assignment.groupId && assignment.groupId !== data.groupId) {
          throw new EventEditConflict("An existing assignment belongs to another group. Resolve the signup first.");
        }
        // Older backfills assigned slots to groups without updating the assignment's group.
        if (assignment.groupId !== data.groupId) assignmentGroupUpdates.push({ id: assignment.id, groupId: data.groupId });
        if (data.groupId) {
          const assigned = memberGroups.get(assignment.discordUserId) ?? new Set();
          if (assigned.has(data.groupId)) throw new EventEditConflict("A crew member would have two roles in the same group. Resolve the signup first.");
          assigned.add(data.groupId);
          memberGroups.set(assignment.discordUserId, assigned);
        }
      }
    }
    const id = prior?.id ?? randomUUID();
    seenSlots.add(id);
    slots.push({ ...data, id, sortOrder: slots.length });
  }
  for (const [i, g] of seeds.entries()) {
    const group = groups[i];
    group.predecessorGroupId = g.predecessorKey ? groupIds.get(g.predecessorKey)! : null;
    const roles = g.kind === "FLEET"
      ? g.ships.flatMap(ship => ship.roles.map(role => ({ ...role, category: ship.name, shipDescription: ship.shipDescription })))
      : g.roles.map(role => ({ ...role, category: g.name, shipDescription: undefined }));
    for (const role of roles) addSlot({ existingId: role.existingId, groupId: group.id,
      category: role.category, label: role.label, capacity: role.capacity, assignmentGroup: g.kind === "FLEET" ? "ship" : "ground",
      buttonLabel: role.buttonLabel ?? null, shipDescription: role.shipDescription ?? null });
  }
  for (const extra of extras) addSlot({ ...extra, groupId: null, assignmentGroup: "extra", buttonLabel: extra.buttonLabel ?? null, shipDescription: null });
  if (!slots.some(slot => slot.assignmentGroup !== "extra")) throw new EventEditConflict("Keep at least one fleet or ground-team role. Extra crew opens only after the regular roles are full.");
  const deleteSlots = event.slots.filter(s => !seenSlots.has(s.id));
  const removedAssignments = deleteSlots.flatMap(slot => slot.assignments.map(assignment => assignment.id));
  const confirmed = new Set(confirmedRemovalIds);
  if (confirmed.size !== confirmedRemovalIds.length || confirmed.size !== removedAssignments.length ||
      removedAssignments.some(id => !confirmed.has(id))) {
    throw new EventEditConflict("The affected signups were not confirmed or have changed. Reload the editor and review all affected crew before saving.");
  }
  const deleteGroups = event.groups.filter(g => !seenGroups.has(g.id));
  for (const member of memberGroups.values()) {
    const assigned = [...member].map(id => groupsById.get(id)!);
    for (let i = 0; i < assigned.length; i++) for (let j = i + 1; j < assigned.length; j++) {
      const a = assigned[i], b = assigned[j];
      if (!groupsConflict(a, b)) continue;
      const originalA = priorGroups.get(a.id), originalB = priorGroups.get(b.id);
      if (!originalA || !originalB || !groupsConflict(originalA, originalB)) {
        throw new EventEditConflict(`The edited schedule would double-book signed-up crew in "${a.name}" and "${b.name}". Change the timing or move the crew first.`);
      }
    }
  }
  return { groups, slots, deleteSlots: deleteSlots.map(s => s.id), deleteGroups: deleteGroups.map(g => g.id), assignmentGroupUpdates, removedAssignments };
}

export async function editOpenEvent(input: {
  eventId: string; guildId: string; ownerId: string; expectedUpdatedAt: Date;
  data: Prisma.EventUpdateManyMutationInput;
  roster?: { seeds: ActivityGroupSeed[]; extras: ExtraSlot[]; confirmedRemovalIds?: string[] };
}) {
  return prisma.$transaction(async tx => {
    // All signup writes and this edit acquire the event row first. End Event also updates it.
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "Event" WHERE id = ${input.eventId} FOR NO KEY UPDATE`);
    const current = await tx.event.findUnique({ where: { id: input.eventId }, include: eventInclude });
    if (!current || current.guildId !== input.guildId || current.createdById !== input.ownerId || current.archived || current.status !== "OPEN") {
      throw new EventEditConflict("The event is no longer open and editable.");
    }
    if (current.updatedAt.getTime() !== input.expectedUpdatedAt.getTime()) {
      throw new EventEditConflict("This event was changed. Reload the editor and try again.");
    }
    const plan = input.roster ? planEventRoster(current, input.roster.seeds, input.roster.extras, input.roster.confirmedRemovalIds) : undefined;
    if (plan) {
      const oldGroups = new Set(current.groups.map(g => g.id));
      const oldSlots = new Set(current.slots.map(s => s.id));
      // First create/update groups without dependencies; references resolved once all groups exist.
      for (const group of plan.groups) {
        const { id, ...data } = group;
        if (oldGroups.has(id)) await tx.eventGroup.update({ where: { id }, data: { ...data, predecessorGroupId: null } });
        else await tx.eventGroup.create({ data: { id, eventId: current.id, ...data, predecessorGroupId: null } });
      }
      for (const group of plan.groups) {
        if (group.predecessorGroupId) await tx.eventGroup.update({ where: { id: group.id }, data: { predecessorGroupId: group.predecessorGroupId } });
      }
      for (const slot of plan.slots) {
        const { id, ...data } = slot;
        if (oldSlots.has(id)) await tx.crewSlot.update({ where: { id }, data });
        else await tx.crewSlot.create({ data: { id, eventId: current.id, ...data } });
      }
      for (const assignment of plan.assignmentGroupUpdates) {
        await tx.crewAssignment.updateMany({ where: { id: assignment.id, eventId: current.id }, data: { groupId: assignment.groupId } });
      }
      if (plan.removedAssignments.length) {
        const removed = await tx.crewAssignment.deleteMany({ where: { eventId: current.id, id: { in: plan.removedAssignments }, crewSlotId: { in: plan.deleteSlots } } });
        if (removed.count !== plan.removedAssignments.length) throw new EventEditConflict("The affected signups changed. Reload the editor and review all affected crew before saving.");
      }
      if (plan.deleteSlots.length) {
        // Do not rely on cascade to remove any newly added or unexpected assignment.
        if (await tx.crewAssignment.count({ where: { eventId: current.id, crewSlotId: { in: plan.deleteSlots } } })) {
          throw new EventEditConflict("The affected signups changed. Reload the editor and review all affected crew before saving.");
        }
        await tx.crewSlot.deleteMany({ where: { eventId: current.id, id: { in: plan.deleteSlots } } });
      }
      if (plan.deleteGroups.length) {
        // Fail closed on anomalous historic assignments that reference a removed group.
        const remaining = await tx.crewAssignment.count({ where: { eventId: current.id, groupId: { in: plan.deleteGroups } } });
        if (remaining) throw new EventEditConflict("A group still has signed-up crew. Move their signups before deleting it.");
        await tx.eventGroup.deleteMany({ where: { eventId: current.id, id: { in: plan.deleteGroups } } });
      }
    }
    await tx.event.update({ where: { id: current.id }, data: input.data });
    const newName = input.data.name;
    if (typeof newName === "string" && newName !== current.name) {
      // Only rename the generated title, leaving custom and already-drawn loot pools alone.
      await tx.lootRaffle.updateMany({ where: { eventId: current.id, status: "OPEN", name: `Loot pool: ${current.name}` },
        data: { name: `Loot pool: ${newName}` } });
    }
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 15000 });
}
