import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  type APIEmbedField,
} from "discord.js";
import type { CrewAssignment, CrewSlot, Event, EventGroup } from "@prisma/client";
import { eventCopyId, eventJoinId, eventLeaveId } from "../custom-ids.js";

type EventWithSlots = Pick<Event, "id" | "name" | "startsAt" | "status" | "description" | "logoUrl" | "updatedAt"> & {
  groups: EventGroup[];
  slots: Array<CrewSlot & { shipDescription?: string | null; buttonLabel?: string | null; assignments: CrewAssignment[] }>;
};

const clip = (value: string, limit: number) => value.length <= limit
  ? value
  : `${value.slice(0, Math.max(limit - 1, 0)).replace(/[\uD800-\uDBFF]$/, "")}…`;

const scheduleText = (event: EventWithSlots, group: EventGroup) => {
  if (group.scheduleMode === "EVENT_START") return "At event start";
  if (group.scheduleMode === "SPECIFIC_TIME" && group.startsAt) {
    return `<t:${Math.floor(group.startsAt.getTime() / 1000)}:F>`;
  }
  if (group.scheduleMode === "AFTER_GROUP") {
    const predecessor = event.groups.find((candidate) => candidate.id === group.predecessorGroupId);
    return predecessor ? `After ${predecessor.name}` : "After another group";
  }
  return group.timingNote || "As directed";
};

const roleLine = (slot: EventWithSlots["slots"][number], showOpen: boolean) => {
  const assigned = slot.assignments.map((assignment) => assignment.discordTag);
  const openCount = Math.max(slot.capacity - assigned.length, 0);
  const people = [
    ...assigned,
    ...(showOpen && openCount ? [`Open ×${openCount}`] : []),
  ];
  return `**${slot.label}** (${slot.assignments.length}/${slot.capacity}): ${people.join(", ") || "No one assigned"}`;
};

const structuredFields = (event: EventWithSlots, showOpen: boolean): APIEmbedField[] => {
  const fields: APIEmbedField[] = [];

  const add = (name: string, lines: (string | null | undefined)[]) => {
    fields.push({ name: clip(name, 256), value: clip(lines.filter(Boolean).join("\n") || "No roles listed.", 1024) });
  };
  for (const group of event.groups) {
    const slots = event.slots.filter(slot => slot.groupId === group.id && slot.assignmentGroup !== "extra");
    const timing = [
      `*${scheduleText(event, group)}*`,
      group.scheduleMode !== "AS_DIRECTED" ? group.timingNote : null,
    ];
    if (group.kind !== "FLEET") {
      add(group.name, [...timing, ...slots.map(slot => roleLine(slot, showOpen))]);
      continue;
    }
    add(group.name, timing);
    for (const ship of new Set(slots.map(slot => slot.category))) {
      const crew = slots.filter(slot => slot.category === ship);
      add(ship, [
        crew.find(slot => slot.shipDescription?.trim())?.shipDescription?.trim(),
        ...crew.map(slot => roleLine(slot, showOpen)),
      ]);
    }
  }

  const extras = event.slots.filter(slot => slot.assignmentGroup === "extra");
  if (extras.length) {
    add("Extra Crew", extras.map(slot => {
      const line = roleLine(slot, showOpen);
      return extras.length === 1 && slot.label === "Extra Crew" ? line.replace(/^\*\*Extra Crew\*\* /, "") : line;
    }));
  }
  return fields;
};

// Reserve space for the overflow notice as well as the title and description.
const addRoster = (embed: EmbedBuilder, event: EventWithSlots, showOpen: boolean) => {
  const fields = structuredFields(event, showOpen);
  const notice = { name: "Additional assignments", value: "See the website for the full roster." };
  let remaining = 6000 - embed.length;
  for (const [index, field] of fields.entries()) {
    const reserve = index < fields.length - 1 ? notice.name.length + notice.value.length : 0;
    remaining -= field.name.length + field.value.length;
    if (remaining < reserve || (index === 24 && fields.length > 25)) {
      embed.addFields(notice);
      break;
    }
    embed.addFields(field);
  }
  return embed;
};

export const eventEmbed = (event: EventWithSlots) => {
  const header = [
    `Event ID: \`${event.id}\``,
    event.startsAt ? `Starts: <t:${Math.floor(event.startsAt.getTime() / 1000)}:F>` : null,
    `Status: ${event.status}`,
    event.description,
  ].filter(Boolean).join("\n");
  const embed = new EmbedBuilder()
    .setTitle(clip(event.name, 256))
    .setDescription(clip(header, 4096))
    .setColor(event.status === "OPEN" ? 0x2f8f6f : 0x6b7280)
    .setTimestamp(event.updatedAt);
  if (event.logoUrl) embed.setThumbnail(event.logoUrl);
  return addRoster(embed, event, true);
};

type Slot = EventWithSlots["slots"][number];

export const signupLabel = (event: EventWithSlots, slot: Slot) => {
  const custom = slot.buttonLabel?.trim();
  if (custom) return clip(custom, 80);
  const group = event.groups.find(candidate => candidate.id === slot.groupId);
  const context = slot.assignmentGroup === "ground" ? group?.name ?? slot.category : slot.category;
  const room = 80 - slot.label.length - 2;
  if (room < 2 || !context || context === slot.label) return clip(slot.label, 80);
  return `${clip(context, room)}: ${slot.label}`;
};

const row = (...buttons: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(buttons);
const pageId = (id: string, page: number) => `event:page:${id}:${page}`;

const roleRows = (event: EventWithSlots, slots: Slot[], guided: boolean) => {
  const regular = event.slots.filter(slot => slot.assignmentGroup !== "extra");
  const unlocked = regular.length > 0 && regular.every(slot => slot.assignments.length >= slot.capacity);
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  const maxRows = guided ? 4 : 5;
  const controls = guided ? 0 : 2;
  for (const [index, slot] of slots.entries()) {
    const previous = slots[index - 1];
    const boundary = previous?.groupId !== slot.groupId || previous?.category !== slot.category;
    const space = (maxRows - rows.length) * 5;
    if (!rows.length || rows.at(-1)?.components.length === 5 ||
        (boundary && slots.length - index + controls <= space)) rows.push(row());
    const full = slot.assignments.length >= slot.capacity;
    rows.at(-1)!.addComponents(new ButtonBuilder()
      .setCustomId(guided ? `event:pick:${event.id}:${slot.id}` : eventJoinId(slot.id))
      .setLabel(signupLabel(event, slot))
      .setStyle(full ? ButtonStyle.Secondary : ButtonStyle.Primary)
      .setDisabled(event.status !== "OPEN" || full || (slot.assignmentGroup === "extra" && !unlocked)));
  }
  return rows;
};

export const eventComponents = (event: EventWithSlots) => {
  const rows = event.slots.length > 23
    ? [row(new ButtonBuilder().setCustomId(pageId(event.id, 0)).setLabel("Choose a role")
      .setStyle(ButtonStyle.Primary).setDisabled(event.status !== "OPEN"))]
    : roleRows(event, event.slots, false);
  if (rows.length < 5) rows.push(row());
  rows.at(-1)!.addComponents(
    new ButtonBuilder().setCustomId(eventCopyId(event.id)).setLabel("Copy event ID").setEmoji("📋").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(eventLeaveId(event.id)).setLabel("Leave event").setStyle(ButtonStyle.Danger)
      .setDisabled(event.status !== "OPEN"),
  );
  return rows;
};

export const signupPage = (event: EventWithSlots, requested: number) => {
  const count = Math.max(1, Math.ceil(event.slots.length / 20));
  const page = Math.max(0, Math.min(requested, count - 1));
  const components = roleRows(event, event.slots.slice(page * 20, page * 20 + 20), true);
  const nav = (label: string, target: number) => new ButtonBuilder()
    .setCustomId(pageId(event.id, target)).setLabel(label).setStyle(ButtonStyle.Secondary)
    .setDisabled(target < 0 || target >= count);
  if (count > 1) components.push(row(nav("Previous", page - 1), nav("Next", page + 1)));
  return {
    content: event.slots.length ? `Choose a role • Page ${page + 1} of ${count}\nUnavailable roles are disabled.` : "No roles listed.",
    components,
  };
};

export const eventReportEmbed = (event: EventWithSlots) => {
  const participants = new Set(event.slots.flatMap(slot => slot.assignments.map(assignment => assignment.discordTag)));
  const embed = new EmbedBuilder()
    .setTitle(clip(`Attendance report: ${event.name}`, 256))
    .setDescription(`Event ID: \`${event.id}\`\nParticipants: ${participants.size}`)
    .setColor(0x3b82f6)
    .setTimestamp();
  return addRoster(embed, event, false);
};
