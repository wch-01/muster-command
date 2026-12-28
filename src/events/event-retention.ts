import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { notifyEventsChanged } from "../event-stream.js";
import { archiveCutoff } from "./event-archive.js";

// Only explicit, dated, completed deletions with no active loot or external calendar linkage qualify.
// Repeat the entire predicate in DELETE so a concurrent restore wins safely if it commits first.
export async function purgeExpiredEvents(now = new Date()) {
  const where: Prisma.EventWhereInput = {
    archived: true,
    archivedAt: { lte: archiveCutoff(now) },
    status: "CLOSED",
    publishScheduledEvent: false,
    scheduledEventId: null,
    scheduledEventError: null,
    raffles: { none: { status: "OPEN" } },
  };
  const due = await prisma.event.findMany({ where, select: { id: true }, orderBy: [{ archivedAt: "asc" }, { id: "asc" }], take: 100 });
  if (!due.length) return 0;
  const result = await prisma.event.deleteMany({ where: { ...where, id: { in: due.map(event => event.id) } } });
  return result.count;
}

export function startEventRetentionScheduler() {
  let busy = false;
  const check = async () => {
    if (busy) return;
    busy = true;
    try {
      const count = await purgeExpiredEvents();
      if (count) {
        console.log(`Expired deleted events purged: ${count}`);
        notifyEventsChanged();
      }
    } catch (error) {
      console.error("Deleted event retention cleanup failed", error);
    } finally { busy = false; }
  };
  const timer = setInterval(() => { void check(); }, 5 * 60_000);
  timer.unref();
  void check();
  return () => clearInterval(timer);
}