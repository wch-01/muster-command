import { isDiscordConfigured } from "./config.js";
import { shutdownBotRuntime, startBot } from "./bot-runtime.js";
import { loadSettings } from "./settings-store.js";
import { startSetupServer } from "./setup-server.js";
import { ensureActivityGroupBackfill } from "./events/group-backfill.js";

import { startEventRetentionScheduler } from "./events/event-retention.js";

let stopRetention: (() => void) | undefined;
const shutdown = async () => {
  stopRetention?.();
  await shutdownBotRuntime();
  process.exit(0);
};

process.on("SIGINT", () => {
  void shutdown();
});

process.on("SIGTERM", () => {
  void shutdown();
});

const settings = await loadSettings();
await ensureActivityGroupBackfill();
await startSetupServer();
stopRetention = startEventRetentionScheduler();

if (isDiscordConfigured(settings)) {
  await startBot(settings);
} else {
  console.log("Discord credentials are not configured yet. Open the setup page to add them.");
}
