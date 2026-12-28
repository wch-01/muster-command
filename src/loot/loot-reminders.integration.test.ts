import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Client } from "discord.js";

// Explicit opt-in; never run against the project's normal DATABASE_URL.
const testUrl = process.env.MC_REMINDER_TEST_DATABASE_URL;
void test("actual scheduler reminder pass: guild policy, concurrency, persisted claims, reschedule, failures", { skip: !testUrl }, async (t) => {
  const url = new URL(testUrl!);
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.pathname, "/mc_reminder_test");
  assert.ok(Number(url.port) > 1024);
  const dir = await mkdtemp(join(tmpdir(), "mc-reminder-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  process.env.DATABASE_URL = testUrl!;
  process.env.SETTINGS_FILE = join(dir, "settings.json");
  process.env.DOTENV_CONFIG_PATH = join(dir, "unused.env");
  const { prisma } = await import("../db.js");
  const { checkLootReminders } = await import("./loot-reminders.js");
  t.after(() => prisma.$disconnect());
  const config = {
    enabled: { enabled: true, leadHours: 2 },
    six: { enabled: true, leadHours: 6 },
    one: { enabled: true, leadHours: 1 },
    disabled: { enabled: false, leadHours: 6 },
  };
  await writeFile(process.env.SETTINGS_FILE, JSON.stringify({ lootRemindersByGuild: config }));
  const time = Date.now();
  const deadline = (hours: number) => new Date(time + hours * 3600000);
  const create = async (id: string, guildId: string, hours: number, extra: { channelId?: string | null; status?: "OPEN" | "DRAWN"; automaticDrawEnabled?: boolean } = {}, eventOpen = false) => {
    await prisma.event.create({ data: {
      id: "event-" + id, guildId, name: "Synthetic " + id, createdById: "test", createdByName: "test",
      status: eventOpen ? "OPEN" : "CLOSED", endedAt: eventOpen ? null : new Date(time),
    } });
    return prisma.lootRaffle.create({ data: {
      id, eventId: "event-" + id, name: id, createdById: "test",
      channelId: id + "-channel", endsAt: deadline(hours), ...extra,
    } });
  };
  await Promise.all([
    create("eligible", "enabled", 1.5),
    create("outside", "enabled", 2.5),
    create("six-hour", "six", 5),
    create("one-hour", "one", 0.5),
    create("one-outside", "one", 1.5),
    create("off", "disabled", 1),
    create("default-off", "unknown", 1),
    create("past", "enabled", -1),
    create("drawn", "enabled", 1, { status: "DRAWN" }),
    create("manual", "enabled", 1, { automaticDrawEnabled: false }),
    create("no-destination", "enabled", 1, { channelId: null }),
    create("event-open", "enabled", 1, {}, true),
    create("bad-permission", "enabled", 1),
    create("wrong-guild", "enabled", 1),
    create("send-failure", "enabled", 1),
    create("stale", "enabled", 1),
  ]);
  const sent: { channel: string; payload: { allowedMentions: { parse: string[] }; content: string } }[] = [];
  const fetchCalls: string[] = [];
  const client = {
    user: {},
    channels: { fetch: async (id: string) => {
      fetchCalls.push(id);
      const pool = id.replace("-channel", "");
      if (pool === "stale") {
        await prisma.lootRaffle.update({ where: { id: pool }, data: { status: "DRAWN" } });
      }
      return {
        guildId: pool === "six-hour" ? "six" : pool === "one-hour" ? "one" : pool === "wrong-guild" ? "other" : "enabled",
        isTextBased: () => true,
        isThread: () => false,
        permissionsFor: () => ({ has: () => pool !== "bad-permission" }),
        send: async (payload: typeof sent[number]["payload"]) => {
          if (pool === "send-failure") throw new Error("synthetic response failure");
          sent.push({ channel: id, payload });
        },
      };
    } },
  } as unknown as Client<true>;
  await Promise.all([checkLootReminders(client), checkLootReminders(client)]);
  assert.deepEqual(sent.map((s) => s.channel).sort(), ["eligible-channel", "one-hour-channel", "six-hour-channel"]);
  assert.ok(sent.every(({ payload }) => payload.allowedMentions.parse.length === 0 && /<t:\d+:R>/.test(payload.content)));
  const before = [...fetchCalls];
  // Independent pass and new database connection simulate a restarted process.
  await prisma.$disconnect();
  await checkLootReminders(client);
  assert.deepEqual(fetchCalls, before);
  await prisma.lootRaffle.update({ where: { id: "eligible" }, data: { endsAt: deadline(1.75) } });
  await checkLootReminders(client);
  assert.equal(sent.filter((s) => s.channel === "eligible-channel").length, 2);
  // A reused deadline is already claimed, even after an extension.
  await prisma.lootRaffle.update({ where: { id: "eligible" }, data: { endsAt: deadline(1.5) } });
  await checkLootReminders(client);
  assert.equal(sent.filter((s) => s.channel === "eligible-channel").length, 2);
  const ledger = await prisma.$queryRaw<{ count: bigint }[]>`SELECT COUNT(*) AS count FROM "LootRaffleReminder"`;
  assert.equal(ledger[0].count, 8n);
});
