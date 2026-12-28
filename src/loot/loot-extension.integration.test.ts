import assert from "node:assert/strict";
import test from "node:test";
import { prisma } from "../db.js";
import { drawRaffle, extendLootWindow, publishLootDeadline } from "./loot-service.js";
import type { Client } from "discord.js";

const integrationTest = process.env.RUN_DB_INTEGRATION_TESTS === "1" ? test : test.skip;

void integrationTest("closed owner extension, stale retry, no duplicate draw, and in-place Discord panel", async () => {
  const hour = 3600000;
  const endedAt = new Date(Date.now() - hour);
  const endsAt = new Date(Date.now() + 1000);
  const event = await prisma.event.create({data: {
    guildId: "extension-test", createdById: "owner", createdByName: "Owner",
    name: "Temporary extension fixture", status: "CLOSED", endedAt,
    raffles: {create: {createdById: "owner", name: "Temporary loot", endsAt, channelId:"test-channel", messageId:"existing-message"}},
  }, include: {raffles: true}});
  const pool = event.raffles[0];
  try {
    assert.equal(await extendLootWindow(event.id, "stranger", "extension-test", endsAt, 6), null);
    assert.equal(await extendLootWindow(event.id, "owner", "wrong", endsAt, 6), null);
    await assert.rejects(extendLootWindow(event.id, "owner", "extension-test", endsAt, -1), /valid loot extension/);
    const results = await Promise.all([
      extendLootWindow(event.id, "owner", "extension-test", endsAt, 6),
      extendLootWindow(event.id, "owner", "extension-test", endsAt, 6),
    ]);
    assert.equal(results.filter(Boolean).length, 1);
    const extended = results.find(Boolean)!;
    assert.equal(extended.endsAt!.getTime(), endsAt.getTime() + 6*hour);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    assert.equal(await drawRaffle(pool.id, endsAt), null);
    assert.equal(await drawRaffle(pool.id, extended.endsAt!), null);
    let edits = 0, sends = 0, fetched = "";
    const fakeDiscord = { channels: { fetch: async () => ({
      isTextBased: () => true,
      send: async () => { sends += 1; },
      messages: { fetch: async (id:string) => {
        fetched = id;
        return {edit: async (payload: unknown) => { edits += 1; assert.ok(payload); }};
      }},
    })}} as unknown as Client;
    assert.equal(await publishLootDeadline(fakeDiscord, pool.id), true);
    assert.equal(fetched, "existing-message");
    assert.equal(edits, 1);
    assert.equal(sends, 0);
    const draws = await Promise.all([drawRaffle(pool.id), drawRaffle(pool.id)]);
    assert.equal(draws.filter(Boolean).length, 1);
    assert.equal(await extendLootWindow(event.id, "owner", "extension-test", extended.endsAt!, 6), null);
    assert.equal(await publishLootDeadline(fakeDiscord, pool.id), false);
  } finally { await prisma.event.delete({where:{id:event.id}}); }
});

void integrationTest("expired, undated, open and seven-day-bound windows cannot be extended", async () => {
  const hour = 3600000;
  const endedAt = new Date(Date.now() - hour);
  const expired = new Date(Date.now() - 10000);
  const event = await prisma.event.create({data:{
    guildId:"extension-test", createdById:"owner", createdByName:"Owner",
    name:"Bound fixture", status:"CLOSED", endedAt, raffles:{create:{createdById:"owner",name:"Bound pool",endsAt:expired}}
  },include:{raffles:true}});
  const pool=event.raffles[0];
  try {
    assert.equal(await extendLootWindow(event.id,"owner","extension-test",expired,1),null);
    const far = new Date(endedAt.getTime() + 167*hour);
    await prisma.lootRaffle.update({where:{id:pool.id},data:{endsAt:far}});
    await assert.rejects(extendLootWindow(event.id,"owner","extension-test",far,6), /seven days/);
    await prisma.event.update({where:{id:event.id},data:{status:"OPEN"}});
    assert.equal(await extendLootWindow(event.id,"owner","extension-test",far,1),null);
    await prisma.event.update({where:{id:event.id},data:{status:"CLOSED"}});
    await prisma.lootRaffle.update({where:{id:pool.id},data:{endsAt:null}});
    assert.equal(await extendLootWindow(event.id,"owner","extension-test",far,1),null);
  } finally { await prisma.event.delete({where:{id:event.id}}); await prisma.$disconnect(); }
});
