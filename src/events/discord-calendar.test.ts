import assert from "node:assert/strict";
import test from "node:test";
import {
  type Client,
  type GuildScheduledEventCreateOptions,
  GuildScheduledEventStatus as Status,
  GuildScheduledEventEntityType as Entity,
} from "discord.js";
import { createCalendar } from "./discord-calendar.js";

type Row = NonNullable<Awaited<ReturnType<Parameters<typeof createCalendar>[0]["read"]>>>;

function fixture(overrides: Partial<Row> = {}, enabled = true) {
  const row: Row = {
    id: "local",
    guildId: "1",
    channelId: "2",
    messageId: "3",
    status: "OPEN",
    name: "Operation",
    description: "x".repeat(1500),
    startsAt: new Date(Date.now() + 3600000),
    durationMinutes: 120,
    publishScheduledEvent: true,
    scheduledEventId: null,
    scheduledEventLocation: "Hangar",
    scheduledEventError: null,
    ...overrides,
  };
  const remote = {
    id: "42",
    guildId: "1",
    creatorId: "bot",
    entityType: Entity.External,
    status: Status.Scheduled,
    description: "",
    scheduledStartAt: row.startsAt,
  };
  const creates: GuildScheduledEventCreateOptions[] = [];
  const edits: unknown[] = [];
  const manager = {
    async fetch(options?: { guildScheduledEvent: string }) {
      if (!options) return creates.length ? [remote] : [];
      if (options.guildScheduledEvent !== remote.id) throw new Error("Missing link");
      return remote;
    },
    async create(input: GuildScheduledEventCreateOptions) {
      creates.push(input);
      remote.description = input.description ?? "";
      return remote;
    },
    async edit(id: string, input: unknown) {
      edits.push([id, input]);
      return remote;
    },
  };
  const client = {
    user: { id: "bot" },
    guilds: { fetch: async () => ({ scheduledEvents: manager }) },
  } as unknown as Client;
  const enqueue = createCalendar({
    publicUrl: async () => "https://example.test/",
    enabled: async () => enabled,
    read: async () => ({ ...row }),
    async save(_, error, id) {
      row.scheduledEventError = error;
      row.scheduledEventId = id;
    },
  });
  return {
    row,
    remote,
    manager,
    creates,
    edits,
    sync: (cancel = false) => enqueue(client, row.id, cancel),
  };
}

void test("both settings must opt in to create", async () => {
  for (const f of [fixture({}, false), fixture({ publishScheduledEvent: false })]) {
    await f.sync();
    assert.equal(f.creates.length, 0);
  }
});

void test("concurrent sync creates once and keeps signup visible", async () => {
  const f = fixture();
  await Promise.all([f.sync(), f.sync()]);
  assert.equal(f.creates.length, 1);
  assert.equal(f.row.scheduledEventId, "42");
  const input = f.creates[0];
  assert.equal(input.entityType, Entity.External);
  assert.equal(input.entityMetadata?.location, "Hangar");
  assert.equal(input.description?.length, 1000);
  assert.match(input.description!, /discord.com\/channels\/1\/2\/3/);
  assert.equal(Number(input.scheduledEndTime) - Number(input.scheduledStartTime), 7200000);
  assert.equal(f.edits.length, 1);
});

void test("calendar falls back to web signup without a Discord message", async () => {
  const f = fixture({ channelId: null, messageId: null });
  await f.sync();
  assert.ok(f.creates[0].description?.includes("https://example.test/app/events/local"));
});

void test("lost response is recovered without a second create", async () => {
  const f = fixture();
  const post = f.manager.create;
  f.manager.create = async (input) => {
    await post(input);
    throw new Error("Timeout");
  };
  await f.sync();
  assert.equal(f.row.scheduledEventError, "Timeout");
  await f.sync();
  assert.equal(f.creates.length, 1);
  assert.equal(f.row.scheduledEventId, "42");
  assert.equal(f.row.scheduledEventError, null);
});

void test("missing existing ID never triggers replacement", async () => {
  const f = fixture({ scheduledEventId: "99" });
  await f.sync();
  assert.equal(f.row.scheduledEventId, "99");
  assert.equal(f.row.scheduledEventError, "Missing link");
  assert.equal(f.creates.length, 0);
});

void test("explicit cancellation and closure respect Discord lifecycle", async () => {
  const f = fixture({ scheduledEventId: "42" });
  await f.sync(true);
  f.row.status = "CLOSED";
  f.remote.status = Status.Active;
  await f.sync();
  f.remote.status = Status.Completed;
  await f.sync();
  assert.deepEqual(f.edits, [
    ["42", { status: Status.Canceled }],
    ["42", { status: Status.Completed }],
  ]);
});

void test("opting out releases the link only after cancellation succeeds", async () => {
  const f = fixture({ scheduledEventId: "42", publishScheduledEvent: false });
  const edit = f.manager.edit;
  f.manager.edit = async () => {
    throw new Error("Permission denied");
  };
  await f.sync();
  assert.equal(f.row.scheduledEventId, "42");
  f.manager.edit = edit;
  await f.sync();
  assert.equal(f.row.scheduledEventId, null);
  assert.equal(f.row.scheduledEventError, null);
  assert.deepEqual(f.edits, [["42", { status: Status.Canceled }]]);
});
