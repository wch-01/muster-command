import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { type DiscordSettings, envConfig, settingsFromEnv } from "./config.js";

const savedSettingsSchema = z.object({
  eventOutputMode: z.enum(["channel", "thread"]).optional(),
  scheduledEventsByGuild: z.record(z.string(), z.boolean()).optional(),
  lootRemindersByGuild: z.record(z.string(), z.object({ enabled: z.boolean(), leadHours: z.union([z.literal(1), z.literal(2), z.literal(6)]) })).optional(),
  eventArchiveEnabledByGuild: z.record(z.string(), z.boolean()).optional(),
  discordEventPublishingEnabled: z.boolean().optional(),
  eventOutputChannelId: z.string().optional(),
  lootOutputChannelId: z.string().optional(),
  threadAutoDeleteDays: z.coerce.number().int().min(1).max(30).optional(),
  templateControlUserIds: z.string().optional(),
  templateControlRoleIds: z.string().optional(),
  commandAccessByGuild: z.string().optional(),
  publicAppUrl: z.string().optional(),
});

const normalize = (value: string | undefined) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
};

const hasSetting = <K extends keyof DiscordSettings>(input: DiscordSettings, key: K) => {
  return Object.prototype.hasOwnProperty.call(input, key);
};

const textSetting = <K extends keyof DiscordSettings>(
  input: DiscordSettings,
  existing: DiscordSettings,
  key: K,
) => {
  return hasSetting(input, key) ? normalize(input[key] as string | undefined) : existing[key];
};

export const loadSavedSettings = async (): Promise<DiscordSettings> => {
  try {
    const raw = await readFile(envConfig.SETTINGS_FILE, "utf8");
    return savedSettingsSchema.parse(JSON.parse(raw));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return {};
    }

    throw error;
  }
};

export const loadSettings = async (): Promise<DiscordSettings> => {
  return {
    ...settingsFromEnv(),
    ...(await loadSavedSettings()),
  };
};

export const saveSettings = async (
  input: DiscordSettings,
  existing: DiscordSettings,
): Promise<DiscordSettings> => {
  const nextSaved = {
    scheduledEventsByGuild: input.scheduledEventsByGuild ?? existing.scheduledEventsByGuild,
    lootRemindersByGuild: input.lootRemindersByGuild ?? existing.lootRemindersByGuild,
    eventArchiveEnabledByGuild: input.eventArchiveEnabledByGuild ?? existing.eventArchiveEnabledByGuild,
    discordEventPublishingEnabled: hasSetting(input, "discordEventPublishingEnabled")
      ? Boolean(input.discordEventPublishingEnabled)
      : existing.discordEventPublishingEnabled ?? false,
    eventOutputMode:
      input.eventOutputMode === "thread" || input.eventOutputMode === "channel"
        ? input.eventOutputMode
        : existing.eventOutputMode ?? "channel",
    eventOutputChannelId: textSetting(input, existing, "eventOutputChannelId"),
    lootOutputChannelId: textSetting(input, existing, "lootOutputChannelId"),
    threadAutoDeleteDays: hasSetting(input, "threadAutoDeleteDays")
      ? input.threadAutoDeleteDays
      : existing.threadAutoDeleteDays ?? 7,
    templateControlUserIds: textSetting(input, existing, "templateControlUserIds"),
    templateControlRoleIds: textSetting(input, existing, "templateControlRoleIds"),
    commandAccessByGuild: textSetting(input, existing, "commandAccessByGuild"),
    publicAppUrl: textSetting(input, existing, "publicAppUrl"),
  };

  await mkdir(dirname(envConfig.SETTINGS_FILE), { recursive: true });
  await writeFile(envConfig.SETTINGS_FILE, JSON.stringify(nextSaved, null, 2), "utf8");
  return {
    ...settingsFromEnv(),
    ...nextSaved,
  };
};
