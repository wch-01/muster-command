import type { Event } from "@prisma/client";
import {
  type Client,
  GuildScheduledEventEntityType as Entity,
  GuildScheduledEventPrivacyLevel as Privacy,
  GuildScheduledEventStatus as Status,
} from "discord.js";
import { prisma } from "../db.js";
import { loadSettings } from "../settings-store.js";

type CalendarRow = Pick<
  Event,
  | "id"
  | "guildId"
  | "channelId"
  | "messageId"
  | "name"
  | "description"
  | "status"
  | "startsAt"
  | "durationMinutes"
  | "publishScheduledEvent"
  | "scheduledEventId"
  | "scheduledEventLocation"
  | "scheduledEventError"
>;

type Store = {
  publicUrl?(): Promise<string | undefined>;
  enabled(guildId: string): Promise<boolean>;
  read(id: string): Promise<CalendarRow | null>;
  save(row: CalendarRow, error: string | null, linkedId: string | null): Promise<void>;
};

const clip = (value: string, limit: number) =>
  value.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "");

export function createCalendar(store: Store) {
  const pending = new Map<string, Promise<void>>();

  async function run(client: Client, id: string, cancel: boolean) {
    let row: CalendarRow | null = null;
    try {
      row = await store.read(id);
      if (!row || !(await store.enabled(row.guildId))) return;
      const ending = cancel || row.status === "CLOSED" || !row.publishScheduledEvent;
      const linked = row.scheduledEventId;
      if (ending && !linked) return;

      const marker = `Muster Command • ${id}`;
      const manager = (await client.guilds.fetch(row.guildId)).scheduledEvents;
      // Recover a successful POST whose response or database write was lost.
      // An explicit ID is authoritative, even if Discord cannot find it.
      const current = linked
        ? await manager.fetch({ guildScheduledEvent: linked, force: true })
        : (await manager.fetch()).find(
            (item) =>
              (item.status === Status.Scheduled || item.status === Status.Active) &&
              !!client.user &&
              item.creatorId === client.user.id &&
              item.description?.endsWith(marker) === true,
          );
      if (linked && current?.id !== linked) throw new Error("Linked Discord event unavailable.");
      if (
        current &&
        (current.entityType !== Entity.External ||
          current.guildId !== row.guildId ||
          (current.description?.includes("Muster Command • ") &&
            !current.description.endsWith(marker)))
      ) {
        throw new Error("Discord event is incompatible or belongs to another signup.");
      }

      if (ending) {
        if (current?.status === Status.Scheduled) {
          await manager.edit(current.id, { status: Status.Canceled });
        } else if (current?.status === Status.Active) {
          await manager.edit(current.id, { status: Status.Completed });
        }
        const unlink = !cancel && row.status === "OPEN" && !row.publishScheduledEvent;
        if (unlink || row.scheduledEventError) await store.save(row, null, unlink ? null : linked);
        return;
      }

      if (current && current.status !== Status.Scheduled && current.status !== Status.Active) {
        throw new Error("Linked Discord event has already ended.");
      }
      const active = current?.status === Status.Active;
      const start = active ? current.scheduledStartAt : row.startsAt;
      if (!start || (!active && start.getTime() <= Date.now())) {
        throw new Error("A future start time is required for a Discord scheduled event.");
      }
      const end = new Date(start.getTime() + row.durationMinutes * 60000);
      if (!(end > start && end.getTime() > Date.now())) {
        throw new Error("Discord event duration must give a future end time.");
      }
      const website = await store.publicUrl?.();
      const signup =
        row.channelId && row.messageId
          ? `Sign up: https://discord.com/channels/${row.guildId}/${row.channelId}/${row.messageId}\n`
          : website ? `Sign up: ${website.replace(/\/$/, "")}/app/events/${id}\n` : "";
      const footer = signup + marker;
      const detail = clip(row.description?.trim() ?? "", 1000 - footer.length - 2);
      const fields = {
        name: clip(row.name, 100),
        description: detail ? detail + "\n\n" + footer : footer,
        entityMetadata: { location: clip(row.scheduledEventLocation?.trim() || "Discord", 100) },
        scheduledEndTime: end,
      };
      const result = current
        ? await manager.edit(current.id, active ? fields : { ...fields, scheduledStartTime: start })
        : await manager.create({
            ...fields,
            scheduledStartTime: start,
            entityType: Entity.External,
            privacyLevel: Privacy.GuildOnly,
          });
      if (linked !== result.id || row.scheduledEventError) await store.save(row, null, result.id);
    } catch (error) {
      const message = error instanceof Error ? clip(error.message, 500) : "Calendar sync failed";
      console.warn("Discord calendar sync failed", id, message);
      if (row) {
        try {
          // If the operator opted out and Discord confirms deletion, release the stale ID.
          const removed = !row.publishScheduledEvent && row.status === "OPEN" &&
            error instanceof Error && "status" in error && error.status === 404;
          await store.save(row, removed ? null : message, removed ? null : row.scheduledEventId);
        } catch {
          console.warn("Could not record calendar error", id);
        }
      }
    }
  }

  return (client: Client, id: string, cancel = false) => {
    const next = (pending.get(id) ?? Promise.resolve()).then(() => run(client, id, cancel));
    pending.set(id, next);
    return next.finally(() => {
      if (pending.get(id) === next) pending.delete(id);
    });
  };
}

const enqueue = createCalendar({
  publicUrl: async () => (await loadSettings()).publicAppUrl,
  enabled: async (guildId) => (await loadSettings()).scheduledEventsByGuild?.[guildId] === true,
  read: (id) => prisma.event.findUnique({ where: { id } }),
  async save(row, scheduledEventError, scheduledEventId) {
    // Never overwrite a link changed by an administrator during a Discord request.
    await prisma.event.updateMany({
      where: { id: row.id, scheduledEventId: row.scheduledEventId },
      data: { scheduledEventId, scheduledEventError },
    });
  },
});

export const syncScheduledEvent = (client: Client, eventId: string) => enqueue(client, eventId);
export const cancelScheduledEvent = (client: Client, eventId: string) =>
  enqueue(client, eventId, true);
