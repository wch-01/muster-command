import test from "node:test";
import assert from "node:assert/strict";
import { archiveBlockedReason, archiveEnabled, canArchiveEvent, archiveExpired, archiveExpiry, archiveCutoff, EVENT_RECOVERY_MS } from "./event-archive.js";

const event = { status: "CLOSED", archived: false, publishScheduledEvent: false, scheduledEventId: null, scheduledEventError: null, raffles: [{status: "DRAWN"}] };
test("archive eligibility defaults off and is per-server", () => {
  assert.equal(archiveEnabled(undefined, "a"), false);
  assert.equal(archiveEnabled({a: true}, "b"), false);
  assert.equal(archiveEnabled({a: true}, "a"), true);
  assert.equal(canArchiveEvent(false, "owner", "owner", true), false);
  assert.equal(canArchiveEvent(true, "owner", "owner", false), true);
  assert.equal(canArchiveEvent(true, "owner", "admin", true), true);
  assert.equal(canArchiveEvent(true, "owner", "other", false), false);
});
test("only completed events with closed loot and unlinked calendar can be archived", () => {
  assert.equal(archiveBlockedReason(event), null);
  assert.ok(archiveBlockedReason({...event, status: "OPEN"}));
  assert.ok(archiveBlockedReason({...event, archived: true}));
  assert.ok(archiveBlockedReason({...event, raffles: [{status: "DRAWN"}, {status: "OPEN"}]}));
  assert.ok(archiveBlockedReason({...event, publishScheduledEvent: true}));
  assert.ok(archiveBlockedReason({...event, scheduledEventId: "linked"}));
  assert.ok(archiveBlockedReason({...event, scheduledEventError: "uncertain"}));
});

test("deletion recovery expires at exactly 30 days; missing timestamps fail safe", () => {
  const now = new Date("2026-12-28T13:00:00Z");
  const deleted = archiveCutoff(now);
  assert.equal(archiveExpiry(deleted)?.toISOString(), now.toISOString());
  assert.equal(archiveExpired(deleted, now), true);
  assert.equal(archiveExpired(new Date(deleted.getTime()+1), now), false);
  assert.equal(archiveExpired(new Date(deleted.getTime()-1), now), true);
  assert.equal(archiveExpired(null, now), false);
  assert.equal(archiveExpiry(null), null);
  assert.equal(EVENT_RECOVERY_MS, 2592000000);
});