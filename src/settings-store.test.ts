import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

void test("settings upgrade preserves legacy routing and validates per-server calendar flags", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "muster-settings-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "settings.json");
  // Node's test runner isolates this file in its own process. Set the path before config loads.
  process.env.SETTINGS_FILE = path;
  process.env.DOTENV_CONFIG_PATH = join(dir, "unused.env");
  const { loadSavedSettings, saveSettings } = await import("./settings-store.js");
  const legacy = {
    discordEventPublishingEnabled: true,
    eventOutputMode: "channel",
    eventOutputChannelId: "123",
    lootOutputChannelId: "456",
    threadAutoDeleteDays: "7",
  };
  await writeFile(path, JSON.stringify(legacy));
  const initial = await loadSavedSettings();
  assert.deepEqual(initial, { ...legacy, threadAutoDeleteDays: 7 });

  const flags = { "123": true, "456": false };
  await saveSettings({ scheduledEventsByGuild: flags }, initial);
  const saved = await loadSavedSettings();
  assert.deepEqual(saved.scheduledEventsByGuild, flags);
  assert.equal(saved.lootOutputChannelId, legacy.lootOutputChannelId);
  assert.equal(saved.eventOutputChannelId, legacy.eventOutputChannelId);
  await saveSettings({ discordEventPublishingEnabled: false }, saved);
  assert.deepEqual((await loadSavedSettings()).scheduledEventsByGuild, flags);
  assert.doesNotMatch(await readFile(path, "utf8"), /discordToken|discordClientSecret/);

  await writeFile(path, JSON.stringify({ scheduledEventsByGuild: { "123": "false" } }));
  await assert.rejects(loadSavedSettings, { name: "ZodError" });
});
