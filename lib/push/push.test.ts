import { createECDH, randomBytes } from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { generateVAPIDKeys } from "web-push";
import { createTestDb } from "@/test/db";
import type { Db } from "@/lib/db/core";
import { blocks, entries, notificationPrefs, notifications, pushOutbox, pushSubscriptions, spaces, users } from "@/lib/db/schema";
import { notify } from "@/lib/notify";
import { checkPushEnv, pushConfig } from "./config";
import { deliverPushes, MAX_PUSH_ATTEMPTS, pushPayload, pushTopic } from "./deliver";
import { MAX_PUSH_DEVICES } from "./limits";
import { queuePush } from "./queue";
import { classifyPushStatus, type PushMessage, type PushTarget } from "./send";
import { deletePushSubscription, deviceLabel, isOwnPushSubscription, listPushDevices, savePushSubscription } from "./subscriptions";
import { isPushServiceUrl, pushSubscriptionInput } from "./validation";

const vapid = generateVAPIDKeys();
const ENV = { VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, VAPID_SUBJECT: "mailto:support@joinpn.com" };
const config = pushConfig(ENV)!;

function browserKeys() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") };
}
let endpointNo = 0;
const subscription = () => ({ endpoint: `https://fcm.googleapis.com/fcm/send/device-${++endpointNo}`, expirationTime: null, keys: browserKeys() });

describe("config", () => {
  it("is off with nothing set, on with all three, and explains what is wrong otherwise", () => {
    expect(checkPushEnv({})).toEqual({ state: "off", problems: [] });
    expect(checkPushEnv(ENV)).toEqual({ state: "on", problems: [] });
    const half = checkPushEnv({ VAPID_PUBLIC_KEY: vapid.publicKey });
    expect(half.state).toBe("invalid");
    expect(half.problems.join(" ")).toMatch(/VAPID_PRIVATE_KEY is not set.*VAPID_SUBJECT is not set/);
    expect(checkPushEnv({ ...ENV, VAPID_PUBLIC_KEY: "short" }).state).toBe("invalid");
    expect(checkPushEnv({ ...ENV, VAPID_SUBJECT: "support@joinpn.com" }).state).toBe("invalid");
    expect(pushConfig({ ...ENV, VAPID_SUBJECT: "" })).toBeNull();
  });
});

describe("validation", () => {
  it("accepts the push services browsers use, over https only", () => {
    for (const url of [
      "https://fcm.googleapis.com/fcm/send/abc",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://web.push.apple.com/abc",
      "https://wns2-par02p.notify.windows.com/w/?token=abc",
    ]) {
      expect(isPushServiceUrl(url), url).toBe(true);
    }
    for (const url of [
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com.evil.example/x",
      "https://evilfcm.googleapis.com.example/x",
      "https://user:pw@fcm.googleapis.com/x",
      "https://fcm.googleapis.com:8443/x",
      "https://theprojectnet.com/api/x",
      "https://169.254.169.254/latest",
      "not a url",
    ]) {
      expect(isPushServiceUrl(url), url).toBe(false);
    }
  });

  it("checks the browser's keys", () => {
    expect(pushSubscriptionInput.safeParse(subscription()).success).toBe(true);
    const bad = subscription();
    expect(pushSubscriptionInput.safeParse({ ...bad, keys: { ...bad.keys, auth: "abc" } }).success).toBe(false);
    expect(pushSubscriptionInput.safeParse({ ...bad, keys: { ...bad.keys, p256dh: randomBytes(65).fill(2).toString("base64url") } }).success).toBe(false);
  });

  it("classifies push service answers", () => {
    expect([201, 404, 410, 429, 503, 400, 403].map(classifyPushStatus)).toEqual(["sent", "gone", "gone", "retry", "retry", "rejected", "rejected"]);
  });

  it("names devices coarsely", () => {
    expect(deviceLabel("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36")).toBe("Chrome on Android");
    expect(deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1")).toBe("Safari on iPhone");
    expect(deviceLabel(null)).toBeNull();
  });
});

describe("with a database", () => {
  let db: Db;
  let n = 0;
  beforeAll(async () => {
    db = await createTestDb();
  });
  beforeEach(() => {
    for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  });
  afterEach(() => vi.unstubAllEnvs());

  async function user(name: string) {
    n += 1;
    const [u] = await db.insert(users).values({ email: `p${n}@example.org`, handle: `puser${n}`, legalName: name, status: "active" }).returning();
    return u;
  }
  async function entryBy(authorId: string, title: string) {
    const [s] = await db.insert(spaces).values({ slug: `ps${n++}`, name: "S" }).returning();
    const [e] = await db.insert(entries).values({ kind: "project", authorId, spaceId: s.id, title, bodyMd: "" }).returning();
    return e;
  }
  /** A sender that records every message and answers with the given status. */
  function stubSender(status: number | ((target: PushTarget) => number) = 201) {
    const sent: { target: PushTarget; message: PushMessage }[] = [];
    const send = async (target: PushTarget, message: PushMessage) => {
      sent.push({ target, message });
      return typeof status === "function" ? status(target) : status;
    };
    return { sent, send };
  }
  const outbox = async (notificationId: string) => (await db.select().from(pushOutbox).where(eq(pushOutbox.notificationId, notificationId)))[0];
  const latestFor = async (userId: string) =>
    (await db.select().from(notifications).where(eq(notifications.userId, userId))).sort((a, b) => +b.createdAt - +a.createdAt)[0];

  describe("subscriptions", () => {
    it("saves a device, moves it to whoever subscribed last, and deletes only the member's own", async () => {
      const a = await user("Ada Li");
      const b = await user("Ben Ode");
      const sub = subscription();
      await savePushSubscription(db, a.id, sub, "Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36");
      expect(await isOwnPushSubscription(db, a.id, sub.endpoint)).toBe(true);
      expect(await listPushDevices(db, a.id)).toEqual([expect.objectContaining({ label: "Chrome on Windows", lastSuccessAt: null })]);

      await savePushSubscription(db, b.id, sub, null);
      expect(await isOwnPushSubscription(db, a.id, sub.endpoint)).toBe(false);
      expect(await isOwnPushSubscription(db, b.id, sub.endpoint)).toBe(true);

      await deletePushSubscription(db, a.id, sub.endpoint);
      expect(await isOwnPushSubscription(db, b.id, sub.endpoint)).toBe(true);
      await deletePushSubscription(db, b.id, sub.endpoint);
      expect(await isOwnPushSubscription(db, b.id, sub.endpoint)).toBe(false);
    });

    it(`keeps at most ${MAX_PUSH_DEVICES} devices, dropping the least recently used`, async () => {
      const a = await user("Cleo Ray");
      const subs = Array.from({ length: MAX_PUSH_DEVICES + 1 }, subscription);
      for (const [i, s] of subs.entries()) {
        await savePushSubscription(db, a.id, s, null);
        await db.update(pushSubscriptions).set({ createdAt: new Date(Date.now() - (100 - i) * 60_000) }).where(eq(pushSubscriptions.endpoint, s.endpoint));
      }
      expect(await listPushDevices(db, a.id)).toHaveLength(MAX_PUSH_DEVICES);
      expect(await isOwnPushSubscription(db, a.id, subs[0].endpoint)).toBe(false);
      expect(await isOwnPushSubscription(db, a.id, subs.at(-1)!.endpoint)).toBe(true);
    });
  });

  describe("queue", () => {
    it("queues only for members with a device, and only when push is configured", async () => {
      const me = await user("Me Member");
      const actor = await user("Amara Okafor");
      const e = await entryBy(me.id, "Spectrometer");
      const schedule = vi.fn();

      await notify(db, { userId: me.id, type: "comment", actorId: actor.id, entryId: e.id });
      expect(await outbox((await latestFor(me.id)).id)).toBeUndefined();

      await savePushSubscription(db, me.id, subscription(), null);
      await notify(db, { userId: me.id, type: "comment", actorId: actor.id, entryId: e.id });
      const row = await outbox((await latestFor(me.id)).id);
      expect(row).toMatchObject({ userId: me.id, attempts: 0, nextAttemptAt: null });

      vi.stubEnv("VAPID_PRIVATE_KEY", "");
      const [extra] = await db.insert(notifications).values({ userId: me.id, type: "follow", actorId: actor.id }).returning();
      await queuePush(db, extra.id, me.id, schedule);
      expect(schedule).not.toHaveBeenCalled();
      expect(await outbox(extra.id)).toBeUndefined();
    });

    it("leaves nothing to send when the caller's transaction rolls back", async () => {
      const me = await user("Rolled Back");
      const actor = await user("Sam Sender");
      await savePushSubscription(db, me.id, subscription(), null);
      await expect(
        db.transaction(async (tx) => {
          await notify(tx, { userId: me.id, type: "follow", actorId: actor.id });
          throw new Error("action failed");
        }),
      ).rejects.toThrow("action failed");
      expect(await db.select().from(pushOutbox).where(eq(pushOutbox.userId, me.id))).toEqual([]);
    });
  });

  describe("delivery", () => {
    beforeEach(async () => {
      await db.delete(pushOutbox);
    });

    async function setup() {
      const me = await user("Ines Reader");
      const actor = await user("Amara Okafor");
      const e = await entryBy(me.id, "Low-cost spectrometer");
      const device = subscription();
      await savePushSubscription(db, me.id, device, null);
      return { me, actor, e, device };
    }

    it("sends the in-app sentence and link, encrypted for each device, then clears the outbox", async () => {
      const { me, actor, e, device } = await setup();
      await notify(db, { userId: me.id, type: "comment", actorId: actor.id, entryId: e.id });
      const n1 = await latestFor(me.id);
      const { sent, send } = stubSender(201);

      const result = await deliverPushes(db, { notificationIds: [n1.id], send, config });
      expect(result).toMatchObject({ claimed: 1, sent: 1 });
      expect(sent).toHaveLength(1);
      expect(sent[0].target).toMatchObject({ endpoint: device.endpoint, p256dh: device.keys.p256dh, auth: device.keys.auth });
      expect(JSON.parse(sent[0].message.payload)).toEqual({
        title: "The Project Network",
        body: "Amara Okafor commented on Low-cost spectrometer",
        url: `/e/${e.id}#discussion`,
        tag: n1.id,
      });
      expect(sent[0].message.topic).toBe(pushTopic(n1.id));
      expect(sent[0].message.topic).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
      expect(await outbox(n1.id)).toBeUndefined();
      expect((await listPushDevices(db, me.id))[0].lastSuccessAt).not.toBeNull();

      // A second call finds nothing to send.
      expect((await deliverPushes(db, { notificationIds: [n1.id], send, config })).claimed).toBe(0);
    });

    it("drops what the in-app list would hide: read, muted type, blocked actor", async () => {
      const { me, actor, e } = await setup();
      const { sent, send } = stubSender(201);

      await notify(db, { userId: me.id, type: "signal", actorId: actor.id, entryId: e.id });
      const read = await latestFor(me.id);
      await db.update(notifications).set({ readAt: new Date() }).where(eq(notifications.id, read.id));

      await db.insert(notificationPrefs).values({ userId: me.id, muted: ["follow"] }).onConflictDoNothing();
      await notify(db, { userId: me.id, type: "follow", actorId: actor.id });
      const muted = await latestFor(me.id);

      const other = await user("Blake Blocked");
      await notify(db, { userId: me.id, type: "follow", actorId: other.id });
      const fromBlocked = await latestFor(me.id);
      await db.update(notifications).set({ type: "comment", entryId: e.id }).where(eq(notifications.id, fromBlocked.id));
      await db.insert(blocks).values({ userId: me.id, blockedId: other.id });

      const result = await deliverPushes(db, { notificationIds: [read.id, muted.id, fromBlocked.id], send, config });
      expect(result).toMatchObject({ claimed: 3, sent: 0, skipped: 3 });
      expect(sent).toEqual([]);
      expect(await db.select().from(pushOutbox).where(eq(pushOutbox.userId, me.id))).toEqual([]);
    });

    it("deletes a device the push service says is gone, and keeps one it rejects", async () => {
      const { me, actor, device } = await setup();
      const second = subscription();
      await savePushSubscription(db, me.id, second, null);
      await notify(db, { userId: me.id, type: "follow", actorId: actor.id });
      const n1 = await latestFor(me.id);
      const { send } = stubSender((t) => (t.endpoint === device.endpoint ? 410 : 403));
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});

      const result = await deliverPushes(db, { notificationIds: [n1.id], send, config });
      spy.mockRestore();
      expect(result).toMatchObject({ gone: 1, failed: 1, retrying: 0 });
      expect(await isOwnPushSubscription(db, me.id, device.endpoint)).toBe(false);
      expect(await isOwnPushSubscription(db, me.id, second.endpoint)).toBe(true);
      expect(await outbox(n1.id)).toBeUndefined();
    });

    it(`retries a busy push service from the cron, at most ${MAX_PUSH_ATTEMPTS} times`, async () => {
      const { me, actor } = await setup();
      await notify(db, { userId: me.id, type: "follow", actorId: actor.id });
      const n1 = await latestFor(me.id);
      const { sent, send } = stubSender(503);

      let now = new Date();
      expect(await deliverPushes(db, { notificationIds: [n1.id], send, config, now })).toMatchObject({ retrying: 1 });
      const after1 = await outbox(n1.id);
      expect(after1.attempts).toBe(1);
      expect(after1.nextAttemptAt!.getTime()).toBeGreaterThan(now.getTime());

      // Not due yet: the cron leaves it.
      expect((await deliverPushes(db, { send, config, now })).claimed).toBe(0);

      for (let attempt = 2; attempt <= MAX_PUSH_ATTEMPTS; attempt++) {
        now = new Date(now.getTime() + 60 * 60_000);
        await deliverPushes(db, { send, config, now });
      }
      expect(sent).toHaveLength(MAX_PUSH_ATTEMPTS);
      expect(await outbox(n1.id)).toBeUndefined();
    });

    it("the cron gives the after-response sender a head start, then sends what it missed", async () => {
      const { me, actor } = await setup();
      await notify(db, { userId: me.id, type: "follow", actorId: actor.id });
      const n1 = await latestFor(me.id);
      const { sent, send } = stubSender(201);

      expect((await deliverPushes(db, { send, config, now: new Date() })).claimed).toBe(0);
      const later = new Date(Date.now() + 2 * 60_000);
      expect(await deliverPushes(db, { send, config, now: later })).toMatchObject({ claimed: 1, sent: 1 });
      expect(sent.map((s) => JSON.parse(s.message.payload).tag)).toEqual([n1.id]);
    });

    it("drops a notification older than a day instead of pushing it late", async () => {
      const { me, actor } = await setup();
      await notify(db, { userId: me.id, type: "follow", actorId: actor.id });
      const n1 = await latestFor(me.id);
      const { sent, send } = stubSender(201);
      const result = await deliverPushes(db, { send, config, now: new Date(Date.now() + 25 * 60 * 60_000) });
      expect(result.expired).toBeGreaterThanOrEqual(1);
      expect(sent.some((s) => JSON.parse(s.message.payload).tag === n1.id)).toBe(false);
      expect(await outbox(n1.id)).toBeUndefined();
    });

    it("does nothing when push is not configured", async () => {
      expect(await deliverPushes(db, { config: null })).toMatchObject({ claimed: 0 });
    });
  });
});

describe("payload", () => {
  it("shortens long sentences", () => {
    const p = pushPayload({ id: "n1", sentence: "x".repeat(400), url: "/e/1" });
    expect(p.body.length).toBeLessThanOrEqual(180);
    expect(p.body.endsWith("…")).toBe(true);
  });
});
