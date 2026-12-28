import { Prisma } from "@prisma/client";
import { PermissionFlagsBits, type Client } from "discord.js";
import { prisma } from "../db.js";
import { loadSettings } from "../settings-store.js";

type Candidate = {
  id: string;
  guildId: string;
  channelId: string;
  endsAt: Date;
};

/**
 * Reserve each pool/deadline once, durably, before any Discord request.
 * A failed or ambiguous send is logged and never retried automatically: it
 * might already have been delivered, and reminders must not spam channels.
 */
export const checkLootReminders = async (client: Client<true>) => {
  const settings = await loadSettings();
  const enabled = Object.entries(settings.lootRemindersByGuild ?? {})
    .filter(([, config]) => config.enabled);
  if (!enabled.length) return;
  const now = new Date();
  const windows = enabled.map(([guildId, { leadHours }]) => Prisma.sql
    `(e."guildId" = ${guildId} AND r."endsAt" <= ${new Date(now.getTime() + leadHours * 3600000)})`);
  const candidates = await prisma.$queryRaw<Candidate[]>`
    SELECT r."id", e."guildId", r."channelId", r."endsAt"
    FROM "LootRaffle" r JOIN "Event" e ON e."id" = r."eventId"
    WHERE r."status" = 'OPEN' AND r."automaticDrawEnabled" = true
      AND e."status" = 'CLOSED' AND r."channelId" IS NOT NULL AND r."endsAt" > ${now}
      AND (${Prisma.join(windows, " OR ")})
      AND NOT EXISTS (
        SELECT 1 FROM "LootRaffleReminder" m
        WHERE m."raffleId" = r."id" AND m."deadline" = r."endsAt"
      )
    ORDER BY r."endsAt", r."id"
  `;
  for (const candidate of candidates) {
    try {
      const currentSettings = await loadSettings();
      const config = currentSettings.lootRemindersByGuild?.[candidate.guildId];
      const claimTime = new Date();
      if (!config?.enabled || candidate.endsAt <= claimTime ||
          candidate.endsAt.getTime() > claimTime.getTime() + config.leadHours * 3600000) continue;
      const claimed = await prisma.$executeRaw`
        INSERT INTO "LootRaffleReminder" ("raffleId", "deadline")
        SELECT r."id", r."endsAt"
        FROM "LootRaffle" r JOIN "Event" e ON e."id" = r."eventId"
        WHERE r."id" = ${candidate.id} AND r."status" = 'OPEN'
          AND r."automaticDrawEnabled" = true AND r."endsAt" = ${candidate.endsAt}
          AND r."endsAt" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
          AND e."status" = 'CLOSED' AND e."guildId" = ${candidate.guildId}
          AND r."channelId" = ${candidate.channelId}
        ON CONFLICT ("raffleId", "deadline") DO NOTHING
      `;
      if (claimed !== 1) continue;

      const channel = await client.channels.fetch(candidate.channelId);
      if (!channel || !channel.isTextBased() || !("send" in channel) ||
          !("guildId" in channel) || channel.guildId !== candidate.guildId ||
          !("permissionsFor" in channel)) {
        throw new Error("Saved loot destination is unavailable or not in the pool's server.");
      }
      const permissions = channel.permissionsFor(client.user);
      if (!permissions?.has(PermissionFlagsBits.ViewChannel) ||
          !permissions.has(channel.isThread() ? PermissionFlagsBits.SendMessagesInThreads : PermissionFlagsBits.SendMessages)) {
        throw new Error("Bot lacks permission to send reminders in the saved loot destination.");
      }

      // Recheck after network lookup, to avoid posting for a draw, extension or
      // destination change that happened since the claim.
      const current = await prisma.lootRaffle.findFirst({
        where: { id: candidate.id, status: "OPEN", automaticDrawEnabled: true,
          endsAt: candidate.endsAt, channelId: candidate.channelId,
          event: { guildId: candidate.guildId, status: "CLOSED" } },
        select: { id: true, messageId: true },
      });
      const latest = (await loadSettings()).lootRemindersByGuild?.[candidate.guildId];
      const sendNow = Date.now();
      if (!current || !latest?.enabled || candidate.endsAt.getTime() <= sendNow ||
          candidate.endsAt.getTime() > sendNow + latest.leadHours * 3600000) continue;
      const unix = Math.floor(candidate.endsAt.getTime() / 1000);
      const numericDiscordId = /^\d{17,20}$/;
      const link = current.messageId && [candidate.guildId, candidate.channelId, current.messageId].every(v => numericDiscordId.test(v))
        ? " See the loot pool: https://discord.com/channels/" + candidate.guildId + "/" + candidate.channelId + "/" + current.messageId
        : "";
      await channel.send({
        content: `Loot reminder: the automatic draw is scheduled <t:${unix}:R> (<t:${unix}:F>). If you plan to enter, please submit your loot selections before then.${link}`,
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      console.error("Loot reminder failed for pool and deadline; an existing claim will not be retried", candidate.id, candidate.endsAt.toISOString(), error);
    }
  }
};
