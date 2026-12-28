// An archive is a reversible visibility change, not deletion. Never assume a Discord listing ended.
type ArchiveCandidate = {
  status: string;
  archived: boolean;
  publishScheduledEvent: boolean;
  scheduledEventId: string | null;
  scheduledEventError: string | null;
  raffles: Array<{ status: string }>;
};

export function archiveBlockedReason(event: ArchiveCandidate): string | null {
  if (event.archived) return "This event is already deleted.";
  if (event.status !== "CLOSED") return "End the event before deleting it.";
  if (event.raffles.some(raffle => raffle.status === "OPEN")) return "Finish all loot pools before deleting the event.";
  if (event.publishScheduledEvent || event.scheduledEventId !== null || event.scheduledEventError !== null) {
    return "This event has a linked or uncertain Discord calendar listing. Deletion is unavailable.";
  }
  return null;
}

export function archiveEnabled(flags: Record<string, boolean> | undefined, guildId: string): boolean {
  return flags?.[guildId] === true;
}

export function canArchiveEvent(enabled: boolean, ownerId: string, actorId: string, administrator: boolean): boolean {
  return enabled && !!actorId && (ownerId === actorId || administrator);
}

// A fresh deletion starts a new 30-day recovery period, independent of event age.
export const EVENT_RECOVERY_MS = 30 * 24 * 60 * 60 * 1000;
export const archiveCutoff = (now = new Date()) => new Date(now.getTime() - EVENT_RECOVERY_MS);
export const archiveExpiry = (archivedAt: Date | null) => archivedAt ? new Date(archivedAt.getTime() + EVENT_RECOVERY_MS) : null;
export const archiveExpired = (archivedAt: Date | null, now = new Date()) =>
  archivedAt !== null && archivedAt.getTime() <= archiveCutoff(now).getTime();