import type { Client } from "discord.js";
import { prisma } from "../db.js";
import { notifyEventsChanged } from "../event-stream.js";
import { drawRaffle, publishRaffleUpdate } from "./loot-service.js";
import { checkLootReminders } from "./loot-reminders.js";

export const startLootScheduler = (client: Client<true>) => {
  const check = async () => {
    const due = await prisma.lootRaffle.findMany({
      where: {
        status: "OPEN",
        automaticDrawEnabled: true,
        endsAt: { lte: new Date() },
      },
      select: { id: true, endsAt: true },
      take: 10,
    });

    for (const raffle of due) {
      if (!raffle.endsAt) continue;
      const drawn = await drawRaffle(raffle.id, raffle.endsAt);
      if (drawn) {
        notifyEventsChanged();
        await publishRaffleUpdate(client, drawn).catch(error => console.error("Loot draw publication failed", error));
      }
    }
    await checkLootReminders(client).catch(error => console.error("Loot reminder scheduler failed", error));
  };

  const interval = setInterval(() => {
    void check().catch((error) => console.error("Loot scheduler failed", error));
  }, 60_000);

  void check().catch((error) => console.error("Loot scheduler failed", error));

  return () => clearInterval(interval);
};
