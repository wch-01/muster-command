-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "archived" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "archivedAt" TIMESTAMP(3),
ADD COLUMN     "archivedById" TEXT,
ADD COLUMN     "restoredAt" TIMESTAMP(3),
ADD COLUMN     "restoredById" TEXT;

-- CreateTable
CREATE TABLE "LootRaffleReminder" (
    "raffleId" TEXT NOT NULL,
    "deadline" TIMESTAMP(3) NOT NULL,
    "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LootRaffleReminder_pkey" PRIMARY KEY ("raffleId","deadline")
);

-- AddForeignKey
ALTER TABLE "LootRaffleReminder" ADD CONSTRAINT "LootRaffleReminder_raffleId_fkey" FOREIGN KEY ("raffleId") REFERENCES "LootRaffle"("id") ON DELETE CASCADE ON UPDATE CASCADE;
