export type LootRaffleTiming = {
  status: "OPEN" | "DRAWN";
  endsAt: string | null;
  automaticDrawEnabled: boolean;
};

export function lootCountdown(raffle: LootRaffleTiming | undefined, now: number): string {
  if (!raffle) return "Loot pool unavailable";
  if (raffle.status === "DRAWN") return "Loot drawn";
  if (!raffle.endsAt) return "Loot timer not started";
  const deadline = Date.parse(raffle.endsAt);
  if (!Number.isFinite(deadline)) return "Loot deadline unavailable";
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000));
  if (!seconds) return raffle.automaticDrawEnabled
    ? "Scheduled draw due (awaiting draw)"
    : "Loot deadline reached (awaiting manual draw)";
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remaining = seconds % 60;
  const time = [hours, minutes, remaining].map(value => value.toString().padStart(2, "0")).join(":");
  return raffle.automaticDrawEnabled
    ? "Loot open — scheduled draw in " + time
    : "Loot open — deadline in " + time;
}