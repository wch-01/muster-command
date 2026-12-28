import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { type SlotPresetName, parseCustomSlots, slotPresets } from "../slot-presets.js";
import { activityGroupsFromSlots, type ActivityGroupSeed } from "../event-groups.js";

export const eventInclude = {
  groups: {
    orderBy: { sortOrder: "asc" },
  },
  slots: {
    orderBy: { sortOrder: "asc" },
    include: {
      assignments: {
        orderBy: { createdAt: "asc" },
      },
    },
  },
} satisfies Prisma.EventInclude;

export type EventWithSlots = Prisma.EventGetPayload<{ include: typeof eventInclude }>;

export const getEvent = (eventId: string) => {
  return prisma.event.findUnique({
    where: { id: eventId },
    include: eventInclude,
  });
};

export const createEvent = async (input: {
  guildId: string;
  channelId?: string;
  reportChannelId?: string;
  createdById: string;
  createdByName: string;
  name: string;
  description?: string;
  logoUrl?: string;
  startsAt?: Date;
  calendar?: import("../calendar-input.js").CalendarOptions;
  lootDurationHours: number;
  resourceLootPolicy?: string;
  resourceInstructions?: string;
  lootInstructions?: string;
  lootAwardMethod?: string;
  lootRepeatWinnerMode?: string;
  preset: SlotPresetName | "custom";
  customSlots?: string;
  groups?: ActivityGroupSeed[];
  extraCrewCapacity?: number;
}) => {
  const seeds =
    input.preset === "custom"
      ? parseCustomSlots(input.customSlots ?? "")
      : slotPresets[input.preset];

  const groups = input.groups ?? activityGroupsFromSlots(seeds, Boolean(input.startsAt));
  const extraSlots = seeds.filter((seed) => seed.assignmentGroup === "extra");
  if (!groups.length && !extraSlots.length && !input.extraCrewCapacity) {
    throw new Error("At least one crew slot is required.");
  }

  return prisma.$transaction(async (tx) => {
    const event = await tx.event.create({ data: {
      guildId: input.guildId,
      channelId: input.channelId,
      reportChannelId: input.reportChannelId,
      createdById: input.createdById,
      createdByName: input.createdByName,
      name: input.name,
      description: input.description,
      logoUrl: input.logoUrl,
      startsAt: input.startsAt,
      ...input.calendar,
      lootDurationHours: input.lootDurationHours,
      resourceLootPolicy: input.resourceLootPolicy ?? "ANY",
      resourceInstructions: input.resourceInstructions,
      lootInstructions: input.lootInstructions,
      lootAwardMethod: input.lootAwardMethod ?? "FULL_QUANTITY",
      lootRepeatWinnerMode: input.lootRepeatWinnerMode ?? "DIFFERENT_WINNERS",
      raffles: {
        create: {
          channelId: input.channelId,
          createdById: input.createdById,
          name: `Loot pool: ${input.name}`,
        },
      },
    } });

    const createdGroups = new Map<string, string>();
    let slotOrder = 0;
    for (const [groupIndex, group] of groups.entries()) {
      const createdGroup = await tx.eventGroup.create({
        data: {
          eventId: event.id,
          kind: group.kind,
          name: group.name,
          scheduleMode: group.scheduleMode,
          startsAt: group.startsAt,
          timingNote: group.timingNote,
          sortOrder: groupIndex,
        },
      });
      createdGroups.set(group.key, createdGroup.id);

      const roles = group.kind === "FLEET"
        ? group.ships.flatMap((ship) => ship.roles.map((role) => ({ ...role, category: ship.name, shipDescription: ship.shipDescription })))
        : group.roles.map((role) => ({ ...role, category: group.name, shipDescription: undefined }));
      for (const role of roles) {
        await tx.crewSlot.create({
          data: {
            eventId: event.id,
            groupId: createdGroup.id,
            category: role.category,
            shipDescription: role.shipDescription,
            buttonLabel: role.buttonLabel,
            assignmentGroup: group.kind === "FLEET" ? "ship" : "ground",
            label: role.label,
            capacity: role.capacity,
            sortOrder: slotOrder++,
          },
        });
      }
    }

    for (const group of groups) {
      if (!group.predecessorKey) continue;
      await tx.eventGroup.update({
        where: { id: createdGroups.get(group.key)! },
        data: { predecessorGroupId: createdGroups.get(group.predecessorKey) },
      });
    }

    const finalExtraCapacity = input.extraCrewCapacity
      ? Math.min(Math.max(Math.trunc(input.extraCrewCapacity), 1), 25)
      : undefined;
    const extras = finalExtraCapacity
      ? [{ category: "Extra Crew", assignmentGroup: "extra" as const, label: "Extra Crew", capacity: finalExtraCapacity }]
      : extraSlots;
    for (const extra of extras) {
      await tx.crewSlot.create({
        data: { eventId: event.id, ...extra, sortOrder: slotOrder++ },
      });
    }

    return tx.event.findUniqueOrThrow({ where: { id: event.id }, include: eventInclude });
  });
};

export const endEvent = async (eventId: string) => {
  const endedAt = new Date();

  return prisma.$transaction(async (tx) => {
    // Claim the OPEN event exactly once. Repeating End must not reset or
    // shorten a previously extended loot deadline.
    const changed = await tx.event.updateMany({
      where: { id: eventId, status: "OPEN", archived: false },
      data: { status: "CLOSED", endedAt },
    });
    if (!changed.count) return null;
    const event = await tx.event.findUniqueOrThrow({ where: { id: eventId }, include: eventInclude });

    await tx.lootRaffle.updateMany({
      where: { eventId, status: "OPEN" },
      data: {
        endsAt: new Date(endedAt.getTime() + event.lootDurationHours * 60 * 60 * 1000),
      },
    });

    return event;
  });
};
