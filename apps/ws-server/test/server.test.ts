import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { Authority } from "../src/auth.js";
import { settings, Fault, requireEditor } from "../src/domain.js";
import { emptySnapshot, encode, merge } from "../src/document.js";
import { hintsEnabled, getHint } from "../src/hints.js";

const config = {
  DATABASE_URL: "postgresql://postgres@localhost/postgres",
  REDIS_URL: "redis://redis:6379/0",
  PUBLIC_ORIGIN: "http://127.0.0.1:3100",
  JWT_SECRET: randomUUID(),
  REPLICA_ID: "ws1",
  LLM_URL: "",
};
const auth = new Authority(config.JWT_SECRET, false);
const room = {
  id: randomUUID(),
  salt: randomUUID(),
  expiresAt: new Date(Date.now() + 120000),
};
const isFault = (status: number) => (e: unknown) =>
  e instanceof Fault && e.status === status;

test("optional hints fail closed without secrets and reject malformed endpoints", async () => {
  const cfg = settings.parse(config);
  assert.equal(hintsEnabled(cfg), false);
  await assert.rejects(getHint(cfg, "python", "pass"), isFault(503));
  for (const LLM_URL of [
    "invalid",
    "ftp://localhost",
    "https://x:y@llm.test/",
  ]) {
    assert.equal(settings.safeParse({ ...config, LLM_URL }).success, false);
  }
});
test("invites bind role, room, salt and expiry", () => {
  const links = auth.links(room);
  assert.equal(auth.redeem(room, links.viewer), "viewer");
  assert.equal(auth.redeem(room, links.candidate), "candidate");
  for (const alt of [
    { ...room, id: randomUUID() },
    { ...room, salt: randomUUID() },
  ]) {
    assert.throws(() => auth.redeem(alt, links.candidate), isFault(403));
  }
  const stale = { ...room, expiresAt: new Date(0) };
  assert.throws(
    () => auth.redeem(stale, auth.links(stale).viewer),
    isFault(403),
  );
});
test("cookie is room-scoped, signed, and carries the server-selected role", async () => {
  const { cookie, principal } = await auth.issue(room, "Viewer", "viewer");
  assert.match(cookie, /HttpOnly/);
  const restored = await auth.authenticate(cookie.split(";")[0], room.id);
  assert.deepEqual(restored, principal);
  assert.throws(() => requireEditor(restored), isFault(403));
  await assert.rejects(auth.authenticate(cookie, randomUUID()), isFault(401));
  await assert.rejects(
    auth.authenticate(cookie.replace("=", "=broken"), room.id),
    isFault(401),
  );
  const other = new Authority(randomUUID(), false);
  await assert.rejects(other.authenticate(cookie, room.id), isFault(401));
});
function delta(change: (doc: Y.Doc) => void) {
  const doc = new Y.Doc();
  change(doc);
  const update = encode(Y.encodeStateAsUpdate(doc));
  doc.destroy();
  return update;
}
test("simultaneous insertions converge under either row-lock order and replay is a no-op", () => {
  const a = delta((doc) => doc.getText("code").insert(0, "A"));
  const b = delta((doc) => doc.getText("code").insert(0, "B"));
  const ab = merge(merge(emptySnapshot(), a)!, b)!;
  const ba = merge(merge(emptySnapshot(), b)!, a)!;
  assert.deepEqual(ab, ba);
  assert.equal(merge(ab, b), null);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, ab);
  assert.match(doc.getText("code").toString(), /^(AB|BA)$/);
  doc.destroy();
});
test("a patch missing its predecessor cannot become a durable revision", () => {
  const doc = new Y.Doc();
  const updates: string[] = [];
  doc.on("update", (buf: Uint8Array) => updates.push(encode(buf)));
  doc.getText("code").insert(0, "first");
  doc.getText("code").insert(5, " second");
  assert.throws(() => merge(emptySnapshot(), updates[1]!), isFault(409));
  assert.ok(merge(merge(emptySnapshot(), updates[0]!)!, updates[1]!));
  doc.destroy();
});
test("reject malformed, cross-schema and oversized document updates", () => {
  assert.throws(
    () => merge(emptySnapshot(), encode(Uint8Array.of(255))),
    isFault(400),
  );
  for (const input of [
    delta((d) => d.getText("code").insert(0, "🚀".repeat(4097))),
    delta((d) => d.getText("other").insert(0, "undeclared")),
    delta((d) => d.getArray("strokes").push([{ tool: "unknown" }])),
    delta((d) => d.getMap("settings").set("language", "unknown")),
  ])
    assert.throws(() => merge(emptySnapshot(), input), isFault(413));
});
