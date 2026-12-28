import type { IncomingMessage, ServerResponse } from "node:http";
import type { Prisma } from "@prisma/client";
import { prisma } from "./db.js";
import { editOpenEvent, EventEditConflict, normalizeExtraSlots, normalizeConfirmedRemovals } from "./events/event-edit.js";
import { createEvent, endEvent, eventInclude } from "./events/event-service.js";
import { addLootItems, drawRaffleByEventId, extendLootWindow, LOOT_EXTENSION_HOURS, lootInclude, updateLootItem } from "./loot/loot-service.js";
import { type SlotPresetName, slotPresets, type SlotSeed } from "./slot-presets.js";
import { isAdminUser, type AuthenticatedUser } from "./auth.js";
import { notifyEventsChanged } from "./event-stream.js";
import { calendarOptions, type CalendarInput } from "./calendar-input.js";
import { loadSettings } from "./settings-store.js";
import { canAdministerGuild, canPublishCalendar, publishEventAndCalendar, botGuildTextChannels, publishEventPanel, publishLootPanel, refreshLootDeadline } from "./bot-runtime.js";
import { archiveBlockedReason, archiveEnabled, canArchiveEvent, archiveCutoff, archiveExpiry, archiveExpired } from "./events/event-archive.js";
import { parseEventStart, parseLootDurationUpdate } from "./event-input.js";
import { lootEligibility } from "./loot/loot-eligibility.js";
import { normalizeLootItem } from "./loot/loot-rules.js";
import {
  activityGroupsFromSlots,
  normalizeActivityGroups,
  type ActivityGroupSeed,
} from "./event-groups.js";
import { assignUserToSlot } from "./events/assignment-service.js";
import { findScheduleConflict, scheduleConflictMessage } from "./events/schedule-conflicts.js";

const json = (response: ServerResponse, statusCode: number, data: unknown) => {
  response.writeHead(statusCode, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(data));
};

const jsonAndNotifyEventsChanged = (response: ServerResponse, statusCode: number, data: unknown) => {
  json(response, statusCode, data);
  setImmediate(notifyEventsChanged);
};

const readJsonBody = async <T>(request: IncomingMessage): Promise<T> => {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 250_000) {
      throw new Error("Request body is too large.");
    }
    chunks.push(buffer);
  }

  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as T;
};

const parseItems = (value: unknown) => {
  if (Array.isArray(value)) {
    return value.map((item) => typeof item === "string" ? normalizeLootItem({ name: item }) : normalizeLootItem(item));
  }

  if (typeof value === "string") {
    return value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
      .map((name) => normalizeLootItem({ name }));
  }

  return [];
};

const defaultCombatOpTemplate: SlotSeed[] = [
  { category: "Capital ship 1", assignmentGroup: "ship", label: "Big ship captain", capacity: 1 },
  { category: "Capital ship 1", assignmentGroup: "ship", label: "Gunner", capacity: 2 },
  { category: "Capital ship 1", assignmentGroup: "ship", label: "Fighter pilot", capacity: 2 },
  { category: "Ground team 1", assignmentGroup: "ground", label: "Combat heavy", capacity: 1 },
  { category: "Ground team 1", assignmentGroup: "ground", label: "Combat", capacity: 3 },
  { category: "Ground team 1", assignmentGroup: "ground", label: "Medic", capacity: 1 },
  { category: "Ground team 1", assignmentGroup: "ground", label: "Industrialist", capacity: 1 },
];

const templateInclude = {
  groups: { orderBy: { sortOrder: "asc" } },
  slots: { orderBy: { sortOrder: "asc" } },
} satisfies Prisma.EventTemplateInclude;

type LootSettingsBody = {
  lootDurationHours?: number;
  resourceLootPolicy?: string;
  resourceInstructions?: string;
  lootInstructions?: string;
  lootAwardMethod?: string;
  lootRepeatWinnerMode?: string;
};

const lootSettingsData = (body: LootSettingsBody) => ({
  lootDurationHours: body.lootDurationHours === 48 ? 48 : 24,
  resourceLootPolicy: ["ANY", "REFINED_ONLY", "RAW_ONLY", "NONE", "CUSTOM"].includes(body.resourceLootPolicy ?? "") ? body.resourceLootPolicy! : "ANY",
  resourceInstructions: body.resourceInstructions?.trim() || null,
  lootInstructions: body.lootInstructions?.trim() || null,
  lootAwardMethod: body.lootAwardMethod === "INDIVIDUAL_UNITS" ? "INDIVIDUAL_UNITS" : "FULL_QUANTITY",
  lootRepeatWinnerMode: body.lootRepeatWinnerMode === "ALLOW_REPEATS" ? "ALLOW_REPEATS" : "DIFFERENT_WINNERS",
});

const writeTemplateGroups = async (
  tx: Prisma.TransactionClient,
  templateId: string,
  groups: ActivityGroupSeed[],
) => {
  const createdGroups = new Map<string, string>();
  let slotOrder = 0;
  for (const [groupIndex, group] of groups.entries()) {
    const createdGroup = await tx.eventTemplateGroup.create({
      data: {
        templateId,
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
      await tx.eventTemplateSlot.create({
        data: {
          templateId,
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
    await tx.eventTemplateGroup.update({
      where: { id: createdGroups.get(group.key)! },
      data: { predecessorGroupId: createdGroups.get(group.predecessorKey) },
    });
  }
};

const normalizeTemplateSlots = (value: unknown): SlotSeed[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((slot) => {
      const record = slot as Record<string, unknown>;
      const category = typeof record.category === "string" ? record.category.trim() : "";
      const label = typeof record.label === "string" ? record.label.trim() : "";
      const assignmentGroup = record.assignmentGroup === "ground" ? "ground" : record.assignmentGroup === "ship" ? "ship" : undefined;
      const capacity = Number(record.capacity);

      if (!category || !label || !assignmentGroup || !Number.isInteger(capacity) || capacity < 1) {
        return undefined;
      }

      return {
        category,
        assignmentGroup,
        label,
        capacity: Math.min(capacity, 25),
      };
    })
    .filter((slot): slot is SlotSeed => Boolean(slot));
};

const ensureDefaultTemplate = async (guildId: string) => {
  const templateCount = await prisma.eventTemplate.count({ where: { guildId } });
  if (templateCount > 0) {
    return;
  }

  await prisma.$transaction(async (tx) => {
    const template = await tx.eventTemplate.create({ data: {
      guildId,
      createdById: "system",
      createdByName: "Muster Command",
      name: "Combat Op",
      isDefault: true,
    } });
    await writeTemplateGroups(tx, template.id, activityGroupsFromSlots(defaultCombatOpTemplate, true));
  });
};

const eventDetails = async (
  eventId: string,
  context: { userId?: string; hasActiveGuildProfile?: boolean } = {},
) => {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    include: {
      ...eventInclude,
      raffles: {
        orderBy: { createdAt: "asc" },
        include: lootInclude,
      },
    },
  });

  if (!event) {
    return null;
  }

  const members = (event.slots || []).flatMap((slot) =>
    (slot.assignments || []).map((assignment) => ({
      id: assignment.discordUserId,
      name: assignment.discordTag,
      slot: slot.label,
      group: slot.assignmentGroup,
      hasBid: (event.raffles || []).some((raffle) =>
        (raffle.items || []).some((item) =>
          (item.bids || []).some((bid) => bid.discordUserId === assignment.discordUserId),
        ),
      ),
    })),
  );

  const isOwner = Boolean(!event.archived && context.userId && event.createdById === context.userId);
  const participantIds = new Set(members.map((member) => member.id));
  const myAssignmentGroups = context.userId
    ? [...new Set(members.filter((member) => member.id === context.userId).map((member) => member.group))]
    : [];
  const myAssignmentGroupIds = context.userId
    ? [...new Set(event.slots
      .filter((slot) => slot.groupId && slot.assignments.some((assignment) => assignment.discordUserId === context.userId))
      .map((slot) => slot.groupId!))]
    : [];
  const myAssignedGroups = event.groups.filter((group) => myAssignmentGroupIds.includes(group.id));
  const signupConflicts = Object.fromEntries(event.groups.flatMap((group) => {
    const conflict = findScheduleConflict(group, myAssignedGroups.filter((assigned) => assigned.id !== group.id));
    return conflict ? [[group.id, scheduleConflictMessage(conflict)]] : [];
  }));
  const participantsWithBid = new Set(members.filter((member) => member.hasBid).map((member) => member.id));
  const eligibility = lootEligibility({
    isLoggedIn: Boolean(context.userId),
    hasActiveGuildProfile: Boolean(context.hasActiveGuildProfile),
    isParticipant: Boolean(context.userId && participantIds.has(context.userId)),
    isPoolDrawn: event.raffles[0]?.status === "DRAWN",
  });
  const raffles = event.raffles.map((raffle) => ({
    ...raffle,
    items: raffle.items.map((item) => ({
      ...item,
      bidCount: item.bids.length,
      hasMyBid: context.userId
        ? item.bids.some((bid) => bid.discordUserId === context.userId)
        : false,
      canDelete: Boolean(!event.archived && context.userId && (isOwner || item.addedById === context.userId)),
      canEdit: Boolean(!event.archived && context.userId && (isOwner || item.addedById === context.userId)),
      bids: isOwner ? item.bids : [],
    })),
  }));

  return {
    ...event,
    scheduledEventError: isOwner ? event.scheduledEventError : undefined,
    raffles,
    isOwner,
    members,
    myAssignmentGroups,
    myAssignmentGroupIds,
    signupConflicts,
    participantCount: participantIds.size,
    participantsWithBidCount: participantsWithBid.size,
    canAddLoot: eligibility === "ALLOWED",
    lootEligibility: eligibility,
  };
};

const updateLootSortOrders = async (eventId: string, lootRaffleId: string) => {
  const remainingItems = await prisma.lootItem.findMany({
    where: { eventId, lootRaffleId },
    orderBy: { sortOrder: "asc" },
  });

  await Promise.all(
    remainingItems.map((item, index) =>
      prisma.lootItem.update({
        where: { id: item.id },
        data: { sortOrder: index },
      }),
    ),
  );
};

export const handleApiRequest = async (
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  user?: AuthenticatedUser,
  activeGuildId?: string,
  activeGuildProfileName?: string,
  sharedServers: Array<{ id: string; name: string; iconUrl?: string }> = [],
) => {
  try {
    const eventContext = {
      userId: user?.id,
      hasActiveGuildProfile: Boolean(activeGuildProfileName),
    };
    if (request.method === "GET" && url.pathname === "/api/guild/channels") {
      if (!activeGuildId) {
        json(response, 200, { channels: [] });
        return true;
      }

      json(response, 200, { channels: await botGuildTextChannels(activeGuildId) });
      return true;
    }

    if (request.method === "GET" && url.pathname === "/api/dashboard") {
      const guildIds = sharedServers.map((server) => server.id);
      const events = guildIds.length
        ? await prisma.event.findMany({
            where: {
              guildId: { in: guildIds },
              status: "OPEN",
            },
            orderBy: [{ startsAt: "asc" }, { createdAt: "desc" }],
            select: {
              id: true,
              guildId: true,
              name: true,
              startsAt: true,
              status: true,
              createdByName: true,
            },
          })
        : [];

      json(response, 200, {
        servers: sharedServers.map((server) => {
          const activeEvents = events.filter((event) => event.guildId === server.id);
          return {
            id: server.id,
            name: server.name,
            iconUrl: server.iconUrl,
            activeEventCount: activeEvents.length,
            activeEvents: activeEvents.slice(0, 5).map((event) => ({
              id: event.id,
              name: event.name,
              startsAt: event.startsAt,
              status: event.status,
              createdByName: event.createdByName,
            })),
          };
        }),
      });
      return true;
    }

    if (request.method === "GET" && url.pathname === "/api/templates") {
      if (!activeGuildId) {
        json(response, 200, { templates: [] });
        return true;
      }

      await ensureDefaultTemplate(activeGuildId);
      const templates = await prisma.eventTemplate.findMany({
        where: { guildId: activeGuildId },
        orderBy: [{ isDefault: "desc" }, { name: "asc" }],
        include: templateInclude,
      });

      json(response, 200, { templates, scheduledEventsEnabled: (await loadSettings()).scheduledEventsByGuild?.[activeGuildId] === true });
      return true;
    }

    if (request.method === "POST" && url.pathname === "/api/templates") {
      if (!activeGuildId || !user || !activeGuildProfileName) {
        json(response, 400, { error: "Select a server before creating templates." });
        return true;
      }

      const body = await readJsonBody<{ name?: string; slots?: unknown; groups?: unknown } & LootSettingsBody>(request).catch(() => ({} as { name?: string; slots?: unknown; groups?: unknown } & LootSettingsBody));
      const name = body.name?.trim();
      const slots = normalizeTemplateSlots(body.slots);
      let groups: ActivityGroupSeed[];
      try {
        groups = body.groups ? normalizeActivityGroups(body.groups) : activityGroupsFromSlots(slots, true);
      } catch (error) {
        json(response, 400, { error: error instanceof Error ? error.message : "Invalid template groups." });
        return true;
      }

      if (!name) {
        json(response, 400, { error: "Template name is required." });
        return true;
      }

      if (!groups.length) {
        json(response, 400, { error: "Add at least one fleet or ground role." });
        return true;
      }

      const duplicate = await prisma.eventTemplate.findFirst({
        where: { guildId: activeGuildId, name },
      });
      if (duplicate) {
        json(response, 409, { error: "A template with that name already exists on this server." });
        return true;
      }

      const template = await prisma.$transaction(async (tx) => {
        const created = await tx.eventTemplate.create({ data: {
          guildId: activeGuildId,
          createdById: user.id,
          createdByName: activeGuildProfileName,
          name,
          ...lootSettingsData(body),
        } });
        await writeTemplateGroups(tx, created.id, groups);
        return tx.eventTemplate.findUniqueOrThrow({ where: { id: created.id }, include: templateInclude });
      });

      json(response, 201, { template });
      return true;
    }

    const templateMatch = url.pathname.match(/^\/api\/templates\/([^/]+)$/);
    if (request.method === "PUT" && templateMatch) {
      if (!activeGuildId) {
        json(response, 400, { error: "Select a server before editing templates." });
        return true;
      }

      const existing = await prisma.eventTemplate.findFirst({
        where: { id: templateMatch[1], guildId: activeGuildId },
      });
      if (!existing) {
        json(response, 404, { error: "Template not found." });
        return true;
      }

      const body = await readJsonBody<{ name?: string; slots?: unknown; groups?: unknown } & LootSettingsBody>(request).catch(() => ({} as { name?: string; slots?: unknown; groups?: unknown } & LootSettingsBody));
      const name = body.name?.trim();
      const slots = normalizeTemplateSlots(body.slots);
      let groups: ActivityGroupSeed[];
      try {
        groups = body.groups ? normalizeActivityGroups(body.groups) : activityGroupsFromSlots(slots, true);
      } catch (error) {
        json(response, 400, { error: error instanceof Error ? error.message : "Invalid template groups." });
        return true;
      }

      if (!name) {
        json(response, 400, { error: "Template name is required." });
        return true;
      }

      if (!groups.length) {
        json(response, 400, { error: "Add at least one fleet or ground role." });
        return true;
      }

      const duplicate = await prisma.eventTemplate.findFirst({
        where: { guildId: activeGuildId, name, id: { not: existing.id } },
      });
      if (duplicate) {
        json(response, 409, { error: "A template with that name already exists on this server." });
        return true;
      }

      const template = await prisma.$transaction(async (tx) => {
        await tx.eventTemplateSlot.deleteMany({ where: { templateId: existing.id } });
        await tx.eventTemplateGroup.deleteMany({ where: { templateId: existing.id } });
        await tx.eventTemplate.update({
          where: { id: existing.id },
          data: { name, ...lootSettingsData(body) },
        });
        await writeTemplateGroups(tx, existing.id, groups);
        return tx.eventTemplate.findUniqueOrThrow({ where: { id: existing.id }, include: templateInclude });
      });

      json(response, 200, { template });
      return true;
    }

    if (request.method === "DELETE" && templateMatch) {
      if (!activeGuildId) {
        json(response, 400, { error: "Select a server before deleting templates." });
        return true;
      }

      const existing = await prisma.eventTemplate.findFirst({
        where: { id: templateMatch[1], guildId: activeGuildId },
      });
      if (!existing) {
        json(response, 404, { error: "Template not found." });
        return true;
      }

      await prisma.eventTemplate.delete({ where: { id: existing.id } });
      json(response, 200, { ok: true });
      return true;
    }

    if (request.method === "GET" && url.pathname === "/api/events") {
      if (!activeGuildId) {
        json(response, 200, []);
        return true;
      }

      const status = url.searchParams.get("status");
      const scope = status === "CLOSED" ? url.searchParams.get("scope") : null;
      const archivedScope = scope === "archived";
      const administrator = status === "CLOSED" && !!user && await canAdministerGuild(activeGuildId, user.id);
      const systemAdmin = status === "CLOSED" && !!user && isAdminUser(await loadSettings(), user);
      if (archivedScope && !systemAdmin) {
        json(response, 403, { error: "Only System Admin may access deleted events." });
        return true;
      }
      const enabled = status === "CLOSED" && archiveEnabled((await loadSettings()).eventArchiveEnabledByGuild, activeGuildId);
      const personal = scope === "mine" || scope === "organized";
      const history = personal || scope === "all" || archivedScope;
      if (personal && !user) {
        json(response, 200, []);
        return true;
      }

      const participant = user ? { some: { discordUserId: user.id } } : undefined;
      const legacyMine = !history && url.searchParams.get("mine") === "yes";
      const events = await prisma.event.findMany({
        where: {
          guildId: activeGuildId,
          archived: archivedScope,
          AND: archivedScope ? [{ OR: [{ archivedAt: null }, { archivedAt: { gt: archiveCutoff() } }] }] : undefined,
          status: status === "OPEN" || status === "CLOSED" ? status : undefined,
          createdById: scope === "organized" ? user?.id : undefined,
          OR:
            scope === "mine" && user
              ? [{ createdById: user.id }, { assignments: participant }]
              : undefined,
          assignments: legacyMine ? participant : undefined,
        },
        orderBy: { createdAt: "desc" },
        include: {
          groups: { orderBy: { sortOrder: "asc" } },
          slots: { include: { assignments: true } },
          raffles: { include: { items: true } },
        },
        take: history ? undefined : 50,
      });

      json(response, 200, events.map(event => {
        const allowed = !!user && canArchiveEvent(enabled, event.createdById, user.id, administrator);
        const blocked = archiveBlockedReason(event);
        return { ...event, archiveExpiresAt: event.archived ? archiveExpiry(event.archivedAt) : null, canArchive: allowed && !blocked, archiveBlockedReason: allowed ? blocked : null };
      }));
      return true;
    }

    if (request.method === "GET" && url.pathname === "/api/slot-presets") {
      json(response, 200, slotPresets);
      return true;
    }

    if (request.method === "POST" && url.pathname === "/api/events") {
      const startedAt = Date.now();
      const body: CalendarInput & {
        name?: string;
        description?: string;
        logoUrl?: string;
        startsAt?: string;
        lootDurationHours?: number;
        resourceLootPolicy?: string;
        resourceInstructions?: string;
        lootInstructions?: string;
        lootAwardMethod?: string;
        lootRepeatWinnerMode?: string;
        preset?: SlotPresetName | "custom";
        customSlots?: string;
        groups?: unknown;
        extraCrewCapacity?: number;
        guildId?: string;
      } = await readJsonBody<{
        name?: string;
        description?: string;
        logoUrl?: string;
        startsAt?: string;
        lootDurationHours?: number;
        resourceLootPolicy?: string;
        resourceInstructions?: string;
        lootInstructions?: string;
        lootAwardMethod?: string;
        lootRepeatWinnerMode?: string;
        preset?: SlotPresetName | "custom";
        customSlots?: string;
        groups?: unknown;
        extraCrewCapacity?: number;
        guildId?: string;
      }>(request).catch(() => ({}));

      if (!body || !body.name || !body.name.trim()) {
        json(response, 400, { error: "Event name is required." });
        return true;
      }

      const preset = body.preset ?? "combat-op";
      if (preset !== "custom" && !(preset in slotPresets)) {
        json(response, 400, { error: "Invalid event preset." });
        return true;
      }

      if (!activeGuildId && !body.guildId) {
        json(response, 400, {
          error: "No active server selected. Please select a server in the top menu first.",
        });
        return true;
      }

      const guildId = activeGuildId ?? body.guildId ?? "";

      if (!user || !activeGuildProfileName) {
        json(response, 400, {
          error: "Select a server where the bot can read your Discord server profile before creating events.",
        });
        return true;
      }

      let startsAt: Date | undefined;
      let calendar;
      try {
        startsAt = parseEventStart(body.startsAt);
        calendar = calendarOptions(body, startsAt, (await loadSettings()).scheduledEventsByGuild?.[guildId] === true);
      } catch (error) {
        json(response, 400, {
          error: error instanceof Error ? error.message : "Invalid event start time.",
        });
        return true;
      }

      if (calendar.publishScheduledEvent && (!activeGuildId ||
          !await canPublishCalendar(guildId, user.id, !!calendar.scheduledEventId))) {
        json(response, 403, { error: "Could not verify Discord Create Events permission. Linking requires Manage Events." });
        return true;
      }
      let groups: ActivityGroupSeed[] | undefined;
      if (body.groups) {
        try {
          groups = normalizeActivityGroups(body.groups);
        } catch (error) {
          json(response, 400, { error: error instanceof Error ? error.message : "Invalid event groups." });
          return true;
        }
      }

      const event = await createEvent({
        calendar,
        guildId,
        createdById: user.id,
        createdByName: activeGuildProfileName,
        name: body.name.trim(),
        description: body.description?.trim() || undefined,
        logoUrl: body.logoUrl?.trim() || undefined,
        startsAt,
        lootDurationHours: body.lootDurationHours === 48 ? 48 : 24,
        resourceLootPolicy: lootSettingsData(body).resourceLootPolicy,
        resourceInstructions: body.resourceInstructions?.trim() || undefined,
        lootInstructions: body.lootInstructions?.trim() || undefined,
        lootAwardMethod: lootSettingsData(body).lootAwardMethod,
        lootRepeatWinnerMode: lootSettingsData(body).lootRepeatWinnerMode,
        preset,
        customSlots: body.customSlots,
        groups,
        extraCrewCapacity: body.extraCrewCapacity,
      }).catch((error) => {
        throw new Error(`Failed to create event: ${error instanceof Error ? error.message : String(error)}`);
      });

      await publishEventAndCalendar(event.id);
      if (calendar.publishScheduledEvent) {
        jsonAndNotifyEventsChanged(response, 201, await eventDetails(event.id, eventContext));
        return true;
      }

      console.log(`Created web event ${event.id} in ${Date.now() - startedAt}ms.`);
      jsonAndNotifyEventsChanged(
        response,
        201,
        {
          id: event.id,
          createdById: event.createdById,
          createdByName: event.createdByName,
          name: event.name,
          description: event.description,
          logoUrl: event.logoUrl,
          startsAt: event.startsAt,
          status: event.status,
          lootDurationHours: event.lootDurationHours,
          resourceLootPolicy: event.resourceLootPolicy,
          resourceInstructions: event.resourceInstructions,
          lootInstructions: event.lootInstructions,
          lootAwardMethod: event.lootAwardMethod,
          lootRepeatWinnerMode: event.lootRepeatWinnerMode,
          groups: event.groups,
          slots: event.slots,
          raffles: [],
          members: [],
          isOwner: true,
          myAssignmentGroups: [],
          myAssignmentGroupIds: [],
          signupConflicts: {},
        },
      );
      return true;
    }

    const archiveMatch = url.pathname.match(/^\/api\/events\/([^/]+)\/(archive|restore)$/);
    if (request.method === "POST" && archiveMatch) {
      if (!user || !activeGuildId || !activeGuildProfileName) {
        json(response, 403, { error: "Select a server and log in before deleting or restoring events." });
        return true;
      }
      const body = await readJsonBody<{ confirm?: boolean }>(request).catch(() => null);
      if (body?.confirm !== true) {
        json(response, 400, { error: "Explicit confirmation is required." });
        return true;
      }
      const event = await prisma.event.findFirst({
        where: { id: archiveMatch[1], guildId: activeGuildId }, include: { raffles: true },
      });
      if (!event) { json(response, 404, { error: "Event not found." }); return true; }
      const administrator = await canAdministerGuild(activeGuildId, user.id);
      const restore = archiveMatch[2] === "restore";
      if (restore) {
        if (!isAdminUser(await loadSettings(), user)) { json(response, 403, { error: "Only System Admin may restore deleted events." }); return true; }
        const updated = await prisma.event.updateMany({
          where: { id: event.id, guildId: activeGuildId, archived: true, OR: [{ archivedAt: null }, { archivedAt: { gt: archiveCutoff() } }] },
          data: { archived: false, restoredAt: new Date(), restoredById: user.id },
        });
        if (!updated.count) { json(response, 409, { error: "This event is no longer recoverable (restored or expired)." }); return true; }
      } else {
        const enabled = archiveEnabled((await loadSettings()).eventArchiveEnabledByGuild, activeGuildId);
        if (!canArchiveEvent(enabled, event.createdById, user.id, administrator)) {
          json(response, 403, { error: "Event deletion is disabled or requires the event owner or server administrator." }); return true;
        }
        const reason = archiveBlockedReason(event);
        if (reason) { json(response, 409, { error: reason }); return true; }
        const updated = await prisma.event.updateMany({
          where: { id: event.id, guildId: activeGuildId, archived: false, status: "CLOSED",
            publishScheduledEvent: false, scheduledEventId: null, scheduledEventError: null,
            raffles: { none: { status: "OPEN" } } },
          data: { archived: true, archivedAt: new Date(), archivedById: user.id },
        });
        if (!updated.count) { json(response, 409, { error: "Event changed; refresh and try again." }); return true; }
      }
      jsonAndNotifyEventsChanged(response, 200, { ok: true });
      return true;
    }

    // Deleted events are read-only and can only be viewed by System Admin within the selected server.
    const eventPath = url.pathname.match(/^\/api\/events\/([^/]+)(?:\/|$)/);
    if (eventPath) {
      const current = await prisma.event.findFirst({ where: { id: eventPath[1] }, select: { guildId: true, archived: true, archivedAt: true } });
      if (!current || current.guildId !== activeGuildId || (current.archived &&
          (request.method !== "GET" || archiveExpired(current.archivedAt) || !user || !isAdminUser(await loadSettings(), user)))) {
        json(response, 404, { error: "Event not found or unavailable." });
        return true;
      }
    }

    const eventMatch = url.pathname.match(/^\/api\/events\/([^/]+)$/);
    if (request.method === "PATCH" && eventMatch) {
      const current = await prisma.event.findUnique({ where: { id: eventMatch[1] } });
      if (!current || current.guildId !== activeGuildId || !user || !activeGuildProfileName ||
          current.createdById !== user.id || current.status !== "OPEN") {
        json(response, 403, { error: "Only the owner can edit an open event in the selected server." });
        return true;
      }
      const body = await readJsonBody<CalendarInput & {
        name?: string; description?: string | null; startsAt?: string | null; lootDurationHours?: unknown;
        logoUrl?: string | null; resourceLootPolicy?: string; resourceInstructions?: string | null; lootInstructions?: string | null;
        lootAwardMethod?: string; lootRepeatWinnerMode?: string; expectedUpdatedAt?: string; groups?: unknown; extraCrewSlots?: unknown; confirmedRemovalIds?: unknown;
      }>(request).catch(() => null);
      if (!body || typeof body.name !== "string" || !body.name.trim() ||
          (body.description != null && typeof body.description !== "string")) {
        json(response, 400, { error: "Provide an event name and valid description." });
        return true;
      }
      let lootDurationHours, startsAt, calendar;
      let roster: Parameters<typeof editOpenEvent>[0]["roster"];
      let expectedUpdatedAt = current.updatedAt;
      if (body.expectedUpdatedAt !== undefined) {
        const parsed = typeof body.expectedUpdatedAt === "string" ? new Date(body.expectedUpdatedAt) : new Date(NaN);
        if (!Number.isFinite(parsed.getTime()) || parsed.getTime() !== current.updatedAt.getTime()) {
          json(response, 409, { error: "This event was changed. Reload the editor and try again." }); return true;
        }
        expectedUpdatedAt = parsed;
      }
      try {
        lootDurationHours = parseLootDurationUpdate(body.lootDurationHours);
        if (body.startsAt != null && typeof body.startsAt !== "string") throw new Error("Invalid event start time.");
        for (const field of ["logoUrl", "resourceInstructions", "lootInstructions"] as const) {
          if (body[field] != null && typeof body[field] !== "string") throw new Error("Invalid event text field.");
        }
        if (body.resourceLootPolicy !== undefined && !["ANY", "REFINED_ONLY", "RAW_ONLY", "NONE", "CUSTOM"].includes(body.resourceLootPolicy)) throw new Error("Invalid resource policy.");
        if (body.lootAwardMethod !== undefined && !["FULL_QUANTITY", "INDIVIDUAL_UNITS"].includes(body.lootAwardMethod)) throw new Error("Invalid loot award method.");
        if (body.lootRepeatWinnerMode !== undefined && !["DIFFERENT_WINNERS", "ALLOW_REPEATS"].includes(body.lootRepeatWinnerMode)) throw new Error("Invalid repeat winner mode.");
        if (body.groups !== undefined || body.extraCrewSlots !== undefined || body.confirmedRemovalIds !== undefined) {
          if (!body.expectedUpdatedAt || !Array.isArray(body.groups) || !Array.isArray(body.extraCrewSlots)) throw new Error("Full roster editing requires an event revision, groups and extra crew slots.");
          roster = { seeds: body.groups.length ? normalizeActivityGroups(body.groups) : [], extras: normalizeExtraSlots(body.extraCrewSlots), confirmedRemovalIds: normalizeConfirmedRemovals(body.confirmedRemovalIds) };
        }
        startsAt = body.startsAt === undefined ? current.startsAt ?? undefined : parseEventStart(body.startsAt);
        const enabled = (await loadSettings()).scheduledEventsByGuild?.[current.guildId] === true;
        if (!enabled && current.scheduledEventId) throw new Error("Enable Discord Events before editing this linked event.");
        calendar = calendarOptions(body, startsAt, enabled, current);
      } catch (error) {
        json(response, 400, { error: error instanceof Error ? error.message : "Invalid calendar settings." });
        return true;
      }
      if (calendar.publishScheduledEvent && !await canPublishCalendar(current.guildId, user.id,
          !!calendar.scheduledEventId && !current.scheduledEventId)) {
        json(response, 403, { error: "Discord Create Events required. Linking requires Manage Events." });
        return true;
      }
      try {
        await editOpenEvent({
          eventId: current.id, guildId: current.guildId, ownerId: user.id, expectedUpdatedAt, roster,
          data: { name: body.name.trim(), description: body.description === undefined ? current.description : body.description?.trim() || null,
            startsAt: startsAt ?? null, ...calendar, scheduledEventError: null,
            ...(lootDurationHours === undefined ? {} : { lootDurationHours }),
            ...(body.logoUrl === undefined ? {} : { logoUrl: body.logoUrl?.trim() || null }),
            ...(body.resourceLootPolicy === undefined ? {} : { resourceLootPolicy: body.resourceLootPolicy }),
            ...(body.resourceInstructions === undefined ? {} : { resourceInstructions: body.resourceInstructions?.trim() || null }),
            ...(body.lootInstructions === undefined ? {} : { lootInstructions: body.lootInstructions?.trim() || null }),
            ...(body.lootAwardMethod === undefined ? {} : { lootAwardMethod: body.lootAwardMethod }),
            ...(body.lootRepeatWinnerMode === undefined ? {} : { lootRepeatWinnerMode: body.lootRepeatWinnerMode }),
          },
        });
      } catch (error) {
        if (error instanceof EventEditConflict) { json(response, 409, { error: error.message }); return true; }
        throw error;
      }
      let eventEditWarning: string | undefined;
      try { await publishEventAndCalendar(current.id); }
      catch (error) {
        console.warn("Event saved but Discord sync failed:", error);
        eventEditWarning = "Changes saved. The Discord announcement could not be refreshed.";
      }
      // Refresh only already-published open loot panels. Editing must not create another loot post.
      if ((await loadSettings()).discordEventPublishingEnabled &&
          (body.name.trim() !== current.name || body.resourceLootPolicy !== undefined ||
           body.resourceInstructions !== undefined || body.lootInstructions !== undefined)) {
        const publishedPools = await prisma.lootRaffle.findMany({
          where: { eventId: current.id, status: "OPEN", messageId: { not: null }, channelId: { not: null } },
          select: { id: true },
        });
        for (const pool of publishedPools) {
          try {
            if (!await refreshLootDeadline(pool.id)) throw new Error("Existing loot message unavailable.");
          } catch (error) {
            console.warn("Event saved but loot panel refresh failed:", error);
            eventEditWarning = "Changes saved. A Discord announcement could not be refreshed.";
          }
        }
      }
      jsonAndNotifyEventsChanged(response, 200, { ...await eventDetails(current.id, eventContext), eventEditWarning });
      return true;
    }
    if (request.method === "GET" && eventMatch) {
      const event = await eventDetails(eventMatch[1], eventContext);
      if (!event) {
        json(response, 404, { error: "Event not found." });
        return true;
      }

      json(response, 200, event);
      return true;
    }

    const endEventMatch = url.pathname.match(/^\/api\/events\/([^/]+)\/end$/);
    if (request.method === "POST" && endEventMatch) {
      if (!user) {
        json(response, 401, { error: "Discord login is required." });
        return true;
      }

      const event = await prisma.event.findUnique({ where: { id: endEventMatch[1] } });
      if (!event) {
        json(response, 404, { error: "Event not found." });
        return true;
      }

      if (event.createdById !== user.id) {
        json(response, 403, { error: "Only the event owner can end this event." });
        return true;
      }

      if (event.guildId !== activeGuildId) {
        json(response, 403, { error: "Select the event's server first." });
        return true;
      }
      const ended = await endEvent(event.id);
      if (!ended) {
        json(response, 409, { error: "This event has already ended." });
        return true;
      }
      await publishEventAndCalendar(event.id);
      await publishLootPanel(event.id);
      jsonAndNotifyEventsChanged(
        response,
        200,
        await eventDetails(event.id, eventContext),
      );
      return true;
    }

    const joinSlotMatch = url.pathname.match(/^\/api\/events\/([^/]+)\/slots\/([^/]+)\/join$/);
    if (request.method === "POST" && joinSlotMatch) {
      await readJsonBody<Record<string, never>>(request).catch(() => ({}));
      if (!user) {
        json(response, 401, { error: "Discord login is required." });
        return true;
      }

      if (!activeGuildProfileName) {
        json(response, 400, {
          error: "Select a server where the bot can read your Discord server profile before joining events.",
        });
        return true;
      }

      const assigned = await assignUserToSlot({
        slotId: joinSlotMatch[2],
        expectedEventId: joinSlotMatch[1],
        expectedGuildId: activeGuildId,
        discordUserId: user.id,
        discordTag: activeGuildProfileName,
      });

      await publishEventPanel(assigned.eventId);

      jsonAndNotifyEventsChanged(
        response,
        200,
        await eventDetails(assigned.eventId, eventContext),
      );
      return true;
    }

    const leaveGroupMatch = url.pathname.match(/^\/api\/events\/([^/]+)\/leave\/(ship|ground)$/);
    if (request.method === "POST" && leaveGroupMatch) {
      await readJsonBody<Record<string, never>>(request).catch(() => ({}));
      if (!user) {
        json(response, 401, { error: "Discord login is required." });
        return true;
      }

      await prisma.crewAssignment.deleteMany({
        where: {
          eventId: leaveGroupMatch[1],
          event: { archived: false },
          discordUserId: user.id,
          assignmentGroup: leaveGroupMatch[2],
        },
      });

      await publishEventPanel(leaveGroupMatch[1]);

      jsonAndNotifyEventsChanged(
        response,
        200,
        await eventDetails(leaveGroupMatch[1], eventContext),
      );
      return true;
    }

    const leaveActivityGroupMatch = url.pathname.match(/^\/api\/events\/([^/]+)\/groups\/([^/]+)\/leave$/);
    if (request.method === "POST" && leaveActivityGroupMatch) {
      await readJsonBody<Record<string, never>>(request).catch(() => ({}));
      if (!user) {
        json(response, 401, { error: "Discord login is required." });
        return true;
      }

      const group = await prisma.eventGroup.findUnique({
        where: { id: leaveActivityGroupMatch[2] },
        include: { event: true },
      });
      if (!group || group.eventId !== leaveActivityGroupMatch[1]) {
        json(response, 404, { error: "Activity group not found." });
        return true;
      }
      if (activeGuildId && group.event.guildId !== activeGuildId) {
        json(response, 403, { error: "That event is not in your active server." });
        return true;
      }

      await prisma.crewAssignment.deleteMany({
        where: {
          eventId: group.eventId,
          event: { archived: false },
          discordUserId: user.id,
          crewSlot: { groupId: group.id },
        },
      });

      await publishEventPanel(group.eventId);
      jsonAndNotifyEventsChanged(response, 200, await eventDetails(group.eventId, eventContext));
      return true;
    }

    const leaveEventMatch = url.pathname.match(/^\/api\/events\/([^/]+)\/leave$/);
    if (request.method === "POST" && leaveEventMatch) {
      await readJsonBody<Record<string, never>>(request).catch(() => ({}));
      if (!user) {
        json(response, 401, { error: "Discord login is required." });
        return true;
      }

      await prisma.crewAssignment.deleteMany({
        where: {
          eventId: leaveEventMatch[1],
          event: { archived: false },
          discordUserId: user.id,
        },
      });

      await publishEventPanel(leaveEventMatch[1]);

      jsonAndNotifyEventsChanged(
        response,
        200,
        await eventDetails(leaveEventMatch[1], eventContext),
      );
      return true;
    }

    const extendLootMatch = url.pathname.match(/^\/api\/events\/([^/]+)\/loot\/extend$/);
    if (request.method === "POST" && extendLootMatch) {
      const body = await readJsonBody<{ expectedEndsAt?: unknown; hours?: unknown }>(request).catch(() => null);
      if (!user || !activeGuildId || !activeGuildProfileName) {
        json(response, 403, { error: "Select a Discord server and log in first." });
        return true;
      }
      const event = await prisma.event.findUnique({ where: { id: extendLootMatch[1] } });
      if (!event || event.guildId !== activeGuildId || event.createdById !== user.id) {
        json(response, 403, { error: "Only the event owner may extend loot in the selected server." });
        return true;
      }
      if (!body || typeof body.expectedEndsAt !== "string" ||
          typeof body.hours !== "number" || !LOOT_EXTENSION_HOURS.some((h) => h === body.hours) ||
          !Number.isFinite(Date.parse(body.expectedEndsAt))) {
        json(response, 400, { error: "Choose a valid extension and current loot deadline." });
        return true;
      }
      let raffle;
      try {
        raffle = await extendLootWindow(event.id, user.id, activeGuildId, new Date(body.expectedEndsAt), body.hours);
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("Loot bidding cannot")) {
          json(response, 400, { error: error.message });
          return true;
        }
        throw error;
      }
      if (!raffle) {
        json(response, 409, { error: "The loot deadline has changed or the window is no longer available. Refresh and retry." });
        return true;
      }
      // The new deadline is committed. A Discord transport failure must not
      // invite the owner to repeat the extension, and must not create duplicates.
      const published = await refreshLootDeadline(raffle.id).catch(() => false);
      jsonAndNotifyEventsChanged(response, 200, {
        ...await eventDetails(event.id, eventContext),
        lootExtensionWarning: published ? undefined : "Deadline extended. The existing Discord panel could not be refreshed.",
      });
      return true;
    }

    const drawLootMatch = url.pathname.match(/^\/api\/events\/([^/]+)\/loot\/draw$/);
    if (request.method === "POST" && drawLootMatch) {
      await readJsonBody<Record<string, never>>(request).catch(() => ({}));
      if (!user) {
        json(response, 401, { error: "Discord login is required." });
        return true;
      }

      const event = await prisma.event.findUnique({
        where: { id: drawLootMatch[1] },
        include: { raffles: { orderBy: { createdAt: "asc" }, take: 1 } },
      });
      if (!event) {
        json(response, 404, { error: "Event not found." });
        return true;
      }

      if (event.createdById !== user.id) {
        json(response, 403, { error: "Only the event owner can roll this loot pool." });
        return true;
      }

      if (event.raffles[0]?.status === "DRAWN") {
        json(response, 409, { error: "This loot pool has already been drawn." });
        return true;
      }

      const raffle = await drawRaffleByEventId(event.id);
      if (!raffle) {
        json(response, 404, { error: "Loot pool not found." });
        return true;
      }

      await publishLootPanel(event.id);

      jsonAndNotifyEventsChanged(
        response,
        200,
        await eventDetails(event.id, eventContext),
      );
      return true;
    }

    const addLootMatch = url.pathname.match(/^\/api\/events\/([^/]+)\/loot\/items$/);
    if (request.method === "POST" && addLootMatch) {
      const body = await readJsonBody<{ items?: unknown }>(request);
      if (!user) {
        json(response, 401, { error: "Discord login is required." });
        return true;
      }

      if (!activeGuildProfileName) {
        json(response, 400, {
          error: "Select a server where the bot can read your Discord server profile before adding loot.",
        });
        return true;
      }

      let items;
      try {
        items = parseItems(body.items);
      } catch (error) {
        json(response, 400, { error: error instanceof Error ? error.message : "Invalid loot item." });
        return true;
      }
      if (!items.length) {
        json(response, 400, { error: "At least one loot item is required." });
        return true;
      }

      const lootEvent = await prisma.event.findUnique({
        where: { id: addLootMatch[1] },
        include: { raffles: { orderBy: { createdAt: "asc" }, take: 1 } },
      });
      const activeRaffle = lootEvent?.raffles[0];
      if (!lootEvent || !activeRaffle) {
        json(response, 404, { error: "Loot pool not found." });
        return true;
      }

      if (activeRaffle.status === "DRAWN") {
        json(response, 409, { error: "This loot pool has already been drawn. No more items can be added." });
        return true;
      }

      const participant = await prisma.crewAssignment.findFirst({
        where: {
          eventId: addLootMatch[1],
          discordUserId: user.id,
        },
      });

      if (!participant) {
        json(response, 403, { error: "Only event participants can add loot." });
        return true;
      }

      const raffle = await addLootItems(addLootMatch[1], items, {
        id: user.id,
        name: activeGuildProfileName,
      });
      if (!raffle) {
        json(response, 404, { error: "Loot pool not found." });
        return true;
      }

      await publishLootPanel(addLootMatch[1]);

      jsonAndNotifyEventsChanged(
        response,
        200,
        await eventDetails(addLootMatch[1], eventContext),
      );
      return true;
    }

    const bidLootMatch = url.pathname.match(/^\/api\/loot\/items\/([^/]+)\/bid$/);
    if (request.method === "POST" && bidLootMatch) {
      await readJsonBody<Record<string, never>>(request).catch(() => ({}));
      if (!user) {
        json(response, 401, { error: "Discord login is required." });
        return true;
      }

      if (!activeGuildProfileName) {
        json(response, 400, {
          error: "Select a server where the bot can read your Discord server profile before bidding.",
        });
        return true;
      }

      const item = await prisma.lootItem.findUnique({
        where: { id: bidLootMatch[1] },
        include: { raffle: true },
      });

      if (!item || item.raffle.status !== "OPEN") {
        json(response, 400, { error: "That loot roll is no longer open." });
        return true;
      }

      const participant = await prisma.crewAssignment.findFirst({
        where: {
          eventId: item.eventId,
          discordUserId: user.id,
        },
      });

      if (!participant) {
        json(response, 403, { error: "Only event participants can bid on loot." });
        return true;
      }

      const existing = await prisma.lootBid.findUnique({
        where: {
          lootItemId_discordUserId: {
            lootItemId: item.id,
            discordUserId: user.id,
          },
        },
      });

      if (existing) {
        await prisma.lootBid.delete({ where: { id: existing.id } });
      } else {
        await prisma.lootBid.create({
          data: {
            lootItemId: item.id,
            discordUserId: user.id,
            discordTag: activeGuildProfileName,
          },
        });
      }

      await publishLootPanel(item.eventId);

      jsonAndNotifyEventsChanged(
        response,
        200,
        await eventDetails(item.eventId, eventContext),
      );
      return true;
    }

    const deleteLootMatch = url.pathname.match(/^\/api\/loot\/items\/([^/]+)$/);
    if (request.method === "PUT" && deleteLootMatch) {
      const body = await readJsonBody<unknown>(request);
      if (!user) {
        json(response, 401, { error: "Discord login is required." });
        return true;
      }

      const item = await prisma.lootItem.findUnique({
        where: { id: deleteLootMatch[1] },
        include: { raffle: { include: { event: true } } },
      });
      if (!item) {
        json(response, 404, { error: "Loot item not found." });
        return true;
      }
      if (item.raffle.status !== "OPEN") {
        json(response, 409, { error: "Loot items cannot be edited after the pool is drawn." });
        return true;
      }

      const isOwner = item.raffle.event.createdById === user.id;
      if (!isOwner && item.addedById !== user.id) {
        json(response, 403, { error: "Only the item creator or event owner can edit this loot item." });
        return true;
      }

      let normalized;
      try {
        normalized = normalizeLootItem(body);
      } catch (error) {
        json(response, 400, { error: error instanceof Error ? error.message : "Invalid loot item." });
        return true;
      }
      await updateLootItem(item.id, user.id, normalized);
      await publishLootPanel(item.eventId);
      jsonAndNotifyEventsChanged(response, 200, await eventDetails(item.eventId, eventContext));
      return true;
    }
    if (request.method === "DELETE" && deleteLootMatch) {
      await readJsonBody<Record<string, never>>(request).catch(() => ({}));
      if (!user) {
        json(response, 401, { error: "Discord login is required." });
        return true;
      }

      const item = await prisma.lootItem.findUnique({
        where: { id: deleteLootMatch[1] },
        include: { raffle: { include: { event: true } } },
      });
      if (!item) {
        json(response, 404, { error: "Loot item not found." });
        return true;
      }

      if (item.raffle.status !== "OPEN") {
        json(response, 409, { error: "Loot items cannot be deleted after the pool is drawn." });
        return true;
      }

      const isOwner = item.raffle.event.createdById === user.id;
      if (!isOwner && item.addedById !== user.id) {
        json(response, 403, { error: "Only the item creator or event owner can delete this loot item." });
        return true;
      }

      await prisma.lootItem.delete({ where: { id: item.id } });
      await updateLootSortOrders(item.eventId, item.lootRaffleId);
      await publishLootPanel(item.eventId);
      jsonAndNotifyEventsChanged(
        response,
        200,
        await eventDetails(item.eventId, eventContext),
      );
      return true;
    }

    if (url.pathname.startsWith("/api/")) {
      json(response, 404, { error: "API route not found." });
      return true;
    }

    return false;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "P2002" &&
        error.message.includes("scheduledEventId")) {
      json(response, 409, { error: "That Discord event is already linked to another signup." });
      return true;
    }
    const message = error instanceof Error ? error.message : "Unexpected API error.";
    json(response, 500, { error: message });
    return true;
  }
};
