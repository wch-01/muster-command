CREATE TABLE "LootRaffleReminder" (
  "raffleId" TEXT NOT NULL,
  "deadline" TIMESTAMP(3) NOT NULL,
  "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LootRaffleReminder_pkey" PRIMARY KEY ("raffleId", "deadline"),
  CONSTRAINT "LootRaffleReminder_raffleId_fkey" FOREIGN KEY ("raffleId") REFERENCES "LootRaffle"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
