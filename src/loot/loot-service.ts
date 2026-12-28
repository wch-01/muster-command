import type { Client, MessageCreateOptions, TextBasedChannel } from "discord.js";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { lootComponents, lootEmbed, lootReportEmbed } from "./loot-views.js";
import { drawItemAwards, normalizeLootItem, type LootItemInput } from "./loot-rules.js";

export const lootInclude = {
  event: true,
  items: {
    orderBy: { sortOrder: "asc" },
    include: {
      bids: {
        orderBy: { createdAt: "asc" },
      },
      awards: {
        orderBy: { createdAt: "asc" },
      },
    },
  },
} satisfies Prisma.LootRaffleInclude;

export type RaffleWithItems = Prisma.LootRaffleGetPayload<{ include: typeof lootInclude }>;

export const getRaffle = (lootId: string) => {
  return prisma.lootRaffle.findUnique({
    where: { id: lootId },
    include: lootInclude,
  });
};

export const getRaffleByEventId = (eventId: string) => {
  return prisma.lootRaffle.findFirst({
    where: { eventId },
    orderBy: { createdAt: "asc" },
    include: lootInclude,
  });
};

export const addLootItems = async (
  eventId: string,
  items: LootItemInput[],
  addedBy: { id: string; name: string },
) => {
  return prisma.$transaction(async (tx) => {
    const raffle = await tx.lootRaffle.findFirst({
      where: { eventId },
      orderBy: { createdAt: "asc" },
      include: lootInclude,
    });

    if (!raffle) {
      return null;
    }

    if (raffle.status !== "OPEN") {
      throw new Error("That loot pool has already been drawn.");
    }

    const availableSlots = Math.max(25 - raffle.items.length, 0);
    const itemsToAdd = items.map(normalizeLootItem).slice(0, availableSlots);

    if (!itemsToAdd.length) {
      throw new Error("That loot pool already has the maximum 25 items.");
    }

    await tx.lootItem.createMany({
      data: itemsToAdd.map((item, index) => ({
        eventId,
        lootRaffleId: raffle.id,
        ...item,
        addedById: addedBy.id,
        addedByName: addedBy.name,
        sortOrder: raffle.items.length + index,
      })),
    });

    return tx.lootRaffle.findFirst({
      where: { eventId },
      orderBy: { createdAt: "asc" },
      include: lootInclude,
    });
  });
};

export const updateLootItem = async (itemId: string, userId: string, input: LootItemInput) => {
  const item = await prisma.lootItem.findUnique({
    where: { id: itemId },
    include: { raffle: { include: { event: true } } },
  });
  if (!item) throw new Error("Loot item not found.");
  if (item.raffle.status !== "OPEN") throw new Error("Loot items cannot be edited after the pool is drawn.");
  if (item.addedById !== userId && item.raffle.event.createdById !== userId) {
    throw new Error("Only the item creator or event owner can edit this loot item.");
  }
  return prisma.lootItem.update({ where: { id: item.id }, data: normalizeLootItem(input) });
};

export const LOOT_EXTENSION_HOURS = [1, 6, 12, 24] as const;
export const MAX_LOOT_WINDOW_HOURS = 168;

export const extendLootWindow = async (
  eventId: string, ownerId: string, guildId: string, expectedEndsAt: Date, hours: number,
) => {
  if (!LOOT_EXTENSION_HOURS.some((option) => option === hours) || !Number.isFinite(expectedEndsAt.getTime())) {
    throw new Error("Choose a valid loot extension.");
  }
  return prisma.$transaction(async (tx) => {
    const raffle = await tx.lootRaffle.findFirst({
      where: { eventId }, orderBy: { createdAt: "asc" }, include: lootInclude,
    });
    if (!raffle || raffle.event.createdById !== ownerId || raffle.event.guildId !== guildId ||
        raffle.event.status !== "CLOSED" || !raffle.event.endedAt || raffle.status !== "OPEN" ||
        !raffle.automaticDrawEnabled || !raffle.endsAt ||
        raffle.endsAt.getTime() !== expectedEndsAt.getTime()) return null;

    const endsAt = new Date(expectedEndsAt.getTime() + hours * 3600000);
    if (endsAt.getTime() > raffle.event.endedAt.getTime() + MAX_LOOT_WINDOW_HOURS * 3600000) {
      throw new Error("Loot bidding cannot be extended beyond seven days after the event ended.");
    }
    const now = new Date();
    const changed = await tx.lootRaffle.updateMany({
      where: { id: raffle.id, status: "OPEN", automaticDrawEnabled: true,
        endsAt: { equals: expectedEndsAt, gt: now },
        event: { status: "CLOSED", createdById: ownerId, guildId, endedAt: raffle.event.endedAt } },
      data: { endsAt },
    });
    if (!changed.count) return null;
    return tx.lootRaffle.findUnique({ where: { id: raffle.id }, include: lootInclude });
  });
};

export const drawRaffle = async (lootId: string, scheduledEndsAt?: Date) => {
  return prisma.$transaction(async (tx) => {
    // Atomically claim the OPEN pool before creating awards. A stale scheduler
    // entry cannot draw once the owner has extended the deadline.
    const claimed = await tx.lootRaffle.updateMany({
      where: { id: lootId, status: "OPEN", ...(scheduledEndsAt ? {
        automaticDrawEnabled: true, endsAt: { equals: scheduledEndsAt, lte: new Date() },
      } : {}) },
      data: { status: "DRAWN", automaticDrawEnabled: false, endsAt: null },
    });
    if (!claimed.count) return null;
    const raffle = await tx.lootRaffle.findUnique({
      where: { id: lootId }, include: lootInclude,
    });
    if (!raffle) return null;

    for (const item of raffle.items) {
      if (!item.bids.length) {
        continue;
      }

      const awards = drawItemAwards(
        item as LootItemInput,
        item.bids,
        raffle.event.lootAwardMethod,
        raffle.event.lootRepeatWinnerMode,
      );
      await tx.lootAward.createMany({
        data: awards.map((award) => ({
          lootItemId: item.id,
          discordUserId: award.discordUserId,
          discordTag: award.discordTag,
          quantity: award.quantity,
        })),
      });
    }

    return tx.lootRaffle.findUnique({
      where: { id: lootId }, include: lootInclude,
    });
  });
};

export const drawRaffleByEventId = async (eventId: string) => {
  const raffle = await getRaffleByEventId(eventId);
  return raffle ? drawRaffle(raffle.id) : null;
};

const panelUpdates = new Map<string, Promise<unknown>>();
const serializePanelUpdate = <T>(id: string, update: () => Promise<T>): Promise<T> => {
  const prior = panelUpdates.get(id) ?? Promise.resolve();
  const next = prior.catch(() => undefined).then(update);
  panelUpdates.set(id, next);
  void next.finally(() => {
    if (panelUpdates.get(id) === next) panelUpdates.delete(id);
  }).catch(() => undefined);
  return next;
};

export const publishLootDeadline = (client: Client, raffleId: string) =>
  serializePanelUpdate(raffleId, async () => {
    const raffle = await getRaffle(raffleId);
    if (!raffle || raffle.status !== "OPEN") return false;
    if (!raffle.channelId || !raffle.messageId) return false;
    const channel = await client.channels.fetch(raffle.channelId);
    if (!channel?.isTextBased() || !("send" in channel)) return false;
    const message = await channel.messages.fetch(raffle.messageId).catch(() => null);
    if (!message) return false;
    await message.edit({ embeds: [lootEmbed(raffle)], components: lootComponents(raffle) });
    return true;
  });

export const publishRaffleUpdate = (client: Client, raffle: RaffleWithItems) =>
  serializePanelUpdate(raffle.id, async () => {
  const latest = await getRaffle(raffle.id);
  if (!latest) return;
  // Do not publish a draw report for a stale open-pool refresh.
  const wasDrawn = raffle.status === "DRAWN";
  raffle = latest;
  if (!raffle.channelId) {
    return;
  }
  const channel = await client.channels.fetch(raffle.channelId);
  if (!channel?.isTextBased() || !("send" in channel)) {
    return;
  }

  let didUpdateMessage = false;
  if (raffle.messageId) {
    const message = await channel.messages.fetch(raffle.messageId).catch(() => null);
    if (message) {
      await message.edit({ embeds: [lootEmbed(raffle)], components: lootComponents(raffle) });
      didUpdateMessage = true;
    }
  }

  if (!didUpdateMessage) {
    const message = await channel.send({
      embeds: [lootEmbed(raffle)],
      components: lootComponents(raffle),
    });

    await prisma.lootRaffle.update({
      where: { id: raffle.id },
      data: { messageId: message.id },
    });
  }

  if (wasDrawn && raffle.status === "DRAWN") {
    await postLootReport(channel, raffle);
  }
});

export const publishRaffleReplacement = async (
  client: Client,
  raffle: RaffleWithItems,
  addedItems: string[],
) => {
  if (!raffle.channelId) {
    return;
  }
  const channel = await client.channels.fetch(raffle.channelId);
  if (!channel?.isTextBased() || !("send" in channel)) {
    return;
  }

  if (raffle.messageId) {
    const oldMessage = await channel.messages.fetch(raffle.messageId).catch(() => null);
    if (oldMessage) {
      const itemText =
        addedItems.length === 1
          ? `Added item: ${addedItems[0]}`
          : `Added items: ${addedItems.join(", ")}`;

      await oldMessage.edit({
        embeds: [
          lootEmbed(raffle).setFooter({
            text: `${itemText}. A newer bidding panel was posted below.`,
          }),
        ],
        components: [],
      });
    }
  }

  const newMessage = await channel.send({
    embeds: [lootEmbed(raffle)],
    components: lootComponents(raffle),
  });

  await prisma.lootRaffle.update({
    where: { id: raffle.id },
    data: { messageId: newMessage.id },
  });
};

export const publishFreshRafflePanel = async (client: Client, raffle: RaffleWithItems) => {
  if (!raffle.channelId) {
    return;
  }
  const channel = await client.channels.fetch(raffle.channelId);
  if (!channel?.isTextBased() || !("send" in channel)) {
    return;
  }

  if (raffle.messageId) {
    const oldMessage = await channel.messages.fetch(raffle.messageId).catch(() => null);
    if (oldMessage) {
      await oldMessage.edit({
        embeds: [
          lootEmbed(raffle).setFooter({
            text: "A newer bidding panel was posted below.",
          }),
        ],
        components: [],
      });
    }
  }

  const newMessage = await channel.send({
    embeds: [lootEmbed(raffle)],
    components: lootComponents(raffle),
  });

  await prisma.lootRaffle.update({
    where: { id: raffle.id },
    data: { messageId: newMessage.id },
  });
};

export const postLootReport = async (channel: TextBasedChannel, raffle: RaffleWithItems) => {
  if ("send" in channel) {
    await channel.send({ embeds: [lootReportEmbed(raffle)] } satisfies MessageCreateOptions);
  }
};
