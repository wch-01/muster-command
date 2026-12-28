import type { ButtonInteraction } from "discord.js";
import { prisma } from "../db.js";
import { parseCustomId } from "../custom-ids.js";
import { getEvent } from "../events/event-service.js";
import { assignUserToSlot } from "../events/assignment-service.js";
import { eventComponents, eventEmbed, signupLabel, signupPage } from "../events/event-views.js";
import { getRaffle } from "../loot/loot-service.js";
import { lootComponents, lootEmbed } from "../loot/loot-views.js";

const displayName = (interaction: ButtonInteraction) => {
  return interaction.member && "displayName" in interaction.member
    ? interaction.member.displayName
    : interaction.user.username;
};

const handleEventJoin = async (interaction: ButtonInteraction, slotId: string) => {
  const assigned = await assignUserToSlot({ slotId, discordUserId: interaction.user.id, discordTag: displayName(interaction) });
  const event = await getEvent(assigned.eventId);
  if (!event) {
    await interaction.reply({ content: "The event could not be found.", ephemeral: true });
    return;
  }

  await interaction.update({ embeds: [eventEmbed(event)], components: eventComponents(event) });
};

const handleGuidedSignup = async (interaction: ButtonInteraction, eventId: string, action: string) => {
  const target = interaction.customId.split(":")[3];
  if (action === "pick") await interaction.deferUpdate();
  const event = await getEvent(eventId);
  if (!event || event.guildId !== interaction.guildId || event.status !== "OPEN") {
    throw new Error("That event is no longer available for signup.");
  }
  if (action === "page") {
    if (!/^\d+$/.test(target)) throw new Error("Invalid signup page.");
    const page = signupPage(event, Number(target));
    if (interaction.message.flags.has("Ephemeral")) await interaction.update(page);
    else await interaction.reply({ ...page, ephemeral: true });
    return;
  }
  const slot = event.slots.find(candidate => candidate.id === target);
  if (!slot) throw new Error("That signup slot is no longer open.");
  await assignUserToSlot({
    slotId: slot.id,
    expectedEventId: event.id,
    expectedGuildId: event.guildId,
    discordUserId: interaction.user.id,
    discordTag: displayName(interaction),
  });
  await interaction.editReply({
    content: `Signed up for **${signupLabel(event, slot)}**.`,
    components: [],
    allowedMentions: { parse: [] },
  });
  try {
    const current = await getEvent(eventId);
    if (!current?.messageId || current.channelId !== interaction.channelId || !interaction.channel) {
      throw new Error("Event panel unavailable");
    }
    await interaction.channel.messages.edit(current.messageId, {
      embeds: [eventEmbed(current)], components: eventComponents(current),
    });
  } catch (error) {
    console.warn("Could not refresh event panel after signup", error);
    await interaction.followUp({ content: "Your signup was saved, but the public roster could not refresh.", ephemeral: true });
  }
};

const handleEventLeave = async (interaction: ButtonInteraction, eventId: string) => {
  await prisma.crewAssignment.deleteMany({
    where: {
      eventId,
      event: { guildId: interaction.guildId ?? "", archived: false },
      discordUserId: interaction.user.id,
    },
  });

  const event = await getEvent(eventId);
  if (!event) {
    await interaction.reply({ content: "The event could not be found.", ephemeral: true });
    return;
  }

  await interaction.update({ embeds: [eventEmbed(event)], components: eventComponents(event) });
};

const handleEventCopy = async (interaction: ButtonInteraction, eventId: string) => {
  await interaction.reply({
    content: `Event ID:\n\`\`\`text\n${eventId}\n\`\`\``,
    ephemeral: true,
  });
};

const handleLootBid = async (interaction: ButtonInteraction, itemId: string) => {
  const item = await prisma.lootItem.findUnique({
    where: { id: itemId },
    include: {
      raffle: true,
    },
  });

  if (!item || item.raffle.status !== "OPEN") {
    await interaction.reply({ content: "That loot roll is no longer open.", ephemeral: true });
    return;
  }

  const participant = await prisma.crewAssignment.findFirst({
    where: {
      eventId: item.raffle.eventId,
      discordUserId: interaction.user.id,
    },
  });

  if (!participant) {
    await interaction.reply({
      content: "Sorry, you did not participate in that event, so you cannot enter this roll.",
      ephemeral: true,
    });
    return;
  }

  const existing = await prisma.lootBid.findUnique({
    where: {
      lootItemId_discordUserId: {
        lootItemId: itemId,
        discordUserId: interaction.user.id,
      },
    },
  });

  if (existing) {
    await prisma.lootBid.delete({ where: { id: existing.id } });
  } else {
    await prisma.lootBid.create({
      data: {
        lootItemId: itemId,
        discordUserId: interaction.user.id,
        discordTag: displayName(interaction),
      },
    });
  }

  const message = existing
    ? `Removed your bid for **${item.name}**.`
    : `Added your bid for **${item.name}**.`;

  const raffle = await getRaffle(item.raffle.id);
  if (!raffle) {
    await interaction.reply({ content: "The loot roll could not be found.", ephemeral: true });
    return;
  }

  await interaction.update({ embeds: [lootEmbed(raffle)], components: lootComponents(raffle) });
  await interaction.followUp({ content: message, ephemeral: true });
};

export const handleButton = async (interaction: ButtonInteraction) => {
  const { scope, action, id } = parseCustomId(interaction.customId);
  if (!id) {
    await interaction.reply({ content: "That button is not recognized.", ephemeral: true });
    return;
  }

  try {
    if (scope === "event" && (action === "page" || action === "pick")) {
      await handleGuidedSignup(interaction, id, action);
      return;
    }

    if (scope === "event" && action === "join") {
      await handleEventJoin(interaction, id);
      return;
    }

    if (scope === "event" && action === "leave") {
      await handleEventLeave(interaction, id);
      return;
    }

    if (scope === "event" && action === "copy") {
      await handleEventCopy(interaction, id);
      return;
    }

    if (scope === "loot" && action === "bid") {
      await handleLootBid(interaction, id);
      return;
    }

    await interaction.reply({ content: "That button is not recognized.", ephemeral: true });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === 40060) {
      console.warn("Another bot instance already acknowledged this button interaction.");
      return;
    }
    const message = error instanceof Error ? error.message : "That button could not be handled.";
    if (scope === "event" && action === "pick" && interaction.deferred) {
      await interaction.followUp({ content: message, ephemeral: true });
      return;
    }
    await interaction.reply({ content: message, ephemeral: true });
  }
};
