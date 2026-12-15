import test from "node:test";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { randomUUID } from "node:crypto";
import { roomUrl, type Session } from "../lib/api";
import { Replica, encode } from "../lib/sync";
import { stroke, point } from "../lib/board";

const user: Session = {
  name: "A",
  userId: randomUUID(),
  roomId: randomUUID(),
  role: "candidate",
  hints: false,
};
const sync = (doc: Y.Doc, seq: number) => ({
  type: "sync" as const,
  seq,
  replica: "ws2",
  update: encode(Y.encodeStateAsUpdate(doc)),
});
test("invite remains outside path and query", () => {
  const u = new URL(roomUrl("https://peer.test", user.roomId, "abc+/="));
  assert.equal(u.search, "?room=" + user.roomId);
  assert.equal(new URLSearchParams(u.hash.slice(1)).get("invite"), "abc+/=");
});
test("missing sequence forces resync without discarding local edits", () => {
  const p = new Replica(user),
    other = new Y.Doc();
  p.receive(sync(other, 0));
  p.code.insert(0, "A");
  other.getText("code").insert(0, "B");
  assert.equal(
    p.receive({
      type: "update",
      seq: 2,
      update: encode(Y.encodeStateAsUpdate(other)),
    }),
    "gap",
  );
  p.receive(sync(other, 2));
  assert.equal(p.pending.size, 1);
  assert.deepEqual([...p.code.toString()].sort(), ["A", "B"]);
  Y.applyUpdate(other, Y.encodeStateAsUpdate(p.doc));
  p.receive(sync(other, 3));
  assert.equal(p.pending.size, 0);
  p.code.delete(0, 1);
  p.receive(sync(other, 3));
  assert.equal(p.pending.size, 1);
  Y.applyUpdate(other, Y.encodeStateAsUpdate(p.doc));
  p.receive(sync(other, 4));
  assert.equal(p.pending.size, 0);
});
test("viewers never send document mutations", () => {
  const p = new Replica({ ...user, role: "viewer" });
  p.bind(() => assert.fail("viewer mutation sent"));
  p.code.insert(0, "X");
  assert.equal(p.pending.size, 0);
});
test("board coordinates scale, clamp and validate", () => {
  const box = { left: 10, top: 20, width: 100, height: 100 };
  assert.deepEqual(point(-10, 1100, box), [0, 625]);
  assert.deepEqual(point(60, 60, box), [500, 250]);
  assert.equal(
    stroke.safeParse({ points: [[0, 626]], tool: "pen", color: "#ffffff" })
      .success,
    false,
  );
});
