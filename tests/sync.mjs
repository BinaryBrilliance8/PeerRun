// Run with docker compose exec -T ws1 node tests/sync.mjs.
// One monotonic clock observes both clients. Every timed sample waits for a
// matching incremental edit to be applied on the far replica's client.
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { WebSocket } from "ws";
import * as Y from "yjs";
import { clientSchema, serverSchema, sessionSchema } from "@peer/shared";

const origin = "http://127.0.0.1:3100";
const proxy = "nginx:3100";
const sockets = new Set();

async function api(path, body, cookie) {
  return fetch("http://" + proxy + "/api/" + path, {
    method: body ? "POST" : "GET",
    headers: {
      Origin: origin,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000),
    redirect: "error",
  });
}

async function session(role, owner) {
  const name = "Bench " + role;
  const request = owner
    ? { roomId: owner.roomId, invite: owner.invites[role], name }
    : { name };
  const response = await api(owner ? "join" : "rooms", request);
  assert.equal(
    response.status,
    owner ? 200 : 201,
    "failed to create session for " + role,
  );
  const data = sessionSchema.parse(await response.json());
  assert.equal(data.role, role);
  assert.equal(data.name, name);
  if (owner) {
    assert.equal(data.invites, undefined);
    assert.equal(data.roomId, owner.roomId);
  }
  const key = "pr_" + data.roomId + "=";
  const raw = response.headers.getSetCookie().find((v) => v.startsWith(key));
  assert.ok(raw && /;\s*HttpOnly/i.test(raw), "missing HttpOnly room cookie");
  const cookie = raw.split(";")[0];
  const current = await api("session?room=" + data.roomId, undefined, cookie);
  assert.equal(current.status, 200);
  const refreshed = sessionSchema.parse(await current.json());
  assert.equal(refreshed.userId, data.userId);
  assert.equal(refreshed.role, role);
  return { ...data, cookie };
}

function state(doc) {
  return {
    code: doc.getText("code").toString(),
    strokes: doc.getArray("strokes").toJSON(),
    settings: doc.getMap("settings").toJSON(),
    vector: Y.decodeStateVector(Y.encodeStateVector(doc)),
  };
}
function edit(doc, mutate) {
  let change;
  doc.once("update", (bytes) => {
    change = Buffer.from(bytes).toString("base64");
  });
  doc.transact(() => mutate(doc));
  assert.ok(change, "local edit did not generate a Yjs update");
  return change;
}
const append = (doc, text) =>
  edit(doc, (d) => {
    const code = d.getText("code");
    code.insert(code.length, text);
  });

async function open(host, user, doc = new Y.Doc()) {
  const ws = new WebSocket("ws://" + host + "/ws?room=" + user.roomId, {
    origin,
    headers: { Cookie: user.cookie },
    perMessageDeflate: false,
    handshakeTimeout: 8000,
  });
  sockets.add(ws);
  const pending = new Set();
  let seq = -1,
    replica,
    problem;
  function fail(error) {
    problem ??= error;
    for (const waiter of pending) waiter.finish(undefined, error);
  }
  function wait(label, match) {
    if (problem) throw problem;
    return new Promise((resolve, reject) => {
      const waiter = {
        match,
        finish(value, error) {
          clearTimeout(timer);
          pending.delete(waiter);
          if (error) reject(error);
          else resolve(value);
        },
      };
      const timer = setTimeout(
        () =>
          waiter.finish(
            undefined,
            new Error(
              host + " timeout waiting for " + label + " at sequence " + seq,
            ),
          ),
        10000,
      );
      pending.add(waiter);
    });
  }
  const send = (frame) => ws.send(JSON.stringify(clientSchema.parse(frame)));
  ws.on("error", fail);
  ws.on("close", (code) => {
    sockets.delete(ws);
    for (const item of pending)
      if (item.match({ type: "closed", code })) item.finish(code);
    fail(new Error(host + " socket closed with " + code));
  });
  ws.on("message", (bytes) => {
    try {
      const frame = serverSchema.parse(JSON.parse(bytes.toString("utf8")));
      if (frame.type === "sync") {
        assert.ok(frame.seq >= seq, "snapshot regressed");
        replica = frame.replica;
        Y.applyUpdate(doc, Buffer.from(frame.update, "base64"));
        seq = frame.seq;
      } else if (frame.type === "update") {
        if (frame.seq <= seq) return;
        if (frame.seq !== seq + 1) {
          send({ type: "sync" });
          return;
        }
        Y.applyUpdate(doc, Buffer.from(frame.update, "base64"));
        seq = frame.seq;
      }
      const at = performance.now();
      for (const item of pending)
        if (item.match(frame)) item.finish({ at, frame });
    } catch (error) {
      fail(error);
    }
  });
  await wait("initial snapshot", (f) => f.type === "sync");
  return {
    doc,
    replica,
    get seq() {
      return seq;
    },
    send,
    wait,
    update: (change) => send({ type: "update", update: change }),
    through: (target) =>
      wait(
        "sequence " + target,
        (f) => (f.type === "update" || f.type === "sync") && f.seq >= target,
      ),
    closed: () => wait("disconnect", (f) => f.type === "closed"),
    drop: () => ws.terminate(),
    async refresh() {
      const sync = wait("requested snapshot", (f) => f.type === "sync");
      send({ type: "sync" });
      await sync;
    },
  };
}

async function measure(a, b, index) {
  assert.equal(a.seq, b.seq);
  const update = append(a.doc, String.fromCharCode(97 + (index % 26)));
  const target = a.seq + 1;
  const echo = a.through(target),
    remote = b.through(target);
  const start = performance.now();
  a.update(update);
  const [, arrival] = await Promise.all([echo, remote]);
  assert.equal(
    arrival.frame.type,
    "update",
    "a snapshot cannot count as a latency sample",
  );
  assert.equal(arrival.frame.seq, target);
  assert.equal(arrival.frame.update, update);
  assert.equal(
    a.doc.getText("code").toString(),
    b.doc.getText("code").toString(),
  );
  return arrival.at - start;
}

async function run() {
  const owner = await session("interviewer");
  const candidate = await session("candidate", owner);
  const viewer = await session("viewer", owner);
  const a = await open("ws1:8080", owner);
  let b = await open("ws2:8080", candidate);
  assert.notEqual(a.replica, b.replica, "both sockets used the same backend");
  assert.deepEqual(state(a.doc), state(b.doc));
  const initial = state(a.doc);
  const initialSeq = a.seq;

  // Send a syntactically valid update as a viewer through the public proxy.
  const denied = await open(proxy, viewer);
  const policy = denied.closed();
  denied.update(append(denied.doc, "viewer must not write"));
  assert.equal(await policy, 1008);
  await a.refresh();
  assert.equal(a.seq, initialSeq);
  assert.deepEqual(state(a.doc), initial);

  const samples = [];
  for (let i = 0; i < 100; i++) samples.push(await measure(a, b, i));
  const cursor = a.wait(
    "candidate cursor",
    (f) => f.type === "cursor" && f.userId === candidate.userId,
  );
  b.send({ type: "cursor", anchor: 2, head: 7 });
  const { frame } = await cursor;
  assert.deepEqual(frame, {
    type: "cursor",
    userId: candidate.userId,
    name: candidate.name,
    role: candidate.role,
    anchor: 2,
    head: 7,
  });

  // Retain candidate state through an abrupt disconnect. Both authors edit
  // during the gap, so a naive replace-on-reconnect implementation loses work.
  const disconnected = b.closed();
  b.drop();
  await disconnected;
  const offlineDoc = b.doc;
  const oldSequence = b.seq;
  const stroke = {
    tool: "box",
    points: [
      [32, 56],
      [200, 190],
    ],
    color: "#b3f9bf",
  };
  const offline = edit(offlineDoc, (doc) => {
    doc.getText("code").insert(0, "offline🧭 ");
    doc.getArray("strokes").push([stroke]);
  });
  const language = initial.settings.language === "cpp" ? "python" : "cpp";
  const during = edit(a.doc, (doc) => {
    const code = doc.getText("code");
    code.insert(code.length, " online ");
    doc.getMap("settings").set("language", language);
  });
  const committed = a.through(a.seq + 1);
  a.update(during);
  await committed;
  b = await open("ws2:8080", candidate, offlineDoc);
  assert.equal(b.seq, oldSequence + 1);
  assert.equal(b.seq, a.seq);
  assert.ok(state(b.doc).code.startsWith("offline🧭 "));
  assert.ok(state(b.doc).code.endsWith(" online "));
  const merged = Promise.all([a.through(a.seq + 1), b.through(b.seq + 1)]);
  b.update(offline);
  await merged;
  assert.deepEqual(state(a.doc), state(b.doc));
  // Simulate an acknowledgement lost during a reconnect.
  const acknowledged = a.seq;
  b.update(offline);
  await b.refresh();
  assert.equal(b.seq, acknowledged, "duplicate update advanced the sequence");

  for (let i = 100; i < 200; i++) samples.push(await measure(a, b, i));
  // Two concurrent inserts at exactly the same logical position.
  const before = state(a.doc).code;
  const left = append(a.doc, "L"),
    right = append(b.doc, "R");
  const target = a.seq + 2;
  const both = Promise.all([a.through(target), b.through(target)]);
  a.update(left);
  b.update(right);
  await both;
  assert.equal(a.seq, initialSeq + 204);
  assert.equal(a.seq, b.seq);
  const final = state(a.doc);
  assert.deepEqual(final, state(b.doc));
  assert.ok(final.code === before + "LR" || final.code === before + "RL");
  assert.equal(final.settings.language, language);
  assert.deepEqual(final.strokes, [...initial.strokes, stroke]);

  // An empty client must reconstruct all shared types from the saved snapshot.
  const fresh = await open(proxy, viewer);
  assert.ok([a.replica, b.replica].includes(fresh.replica));
  assert.equal(fresh.seq, a.seq);
  assert.deepEqual(state(fresh.doc), final);

  const ordered = samples.toSorted((x, y) => x - y);
  const percentile = (p) =>
    Number(ordered[Math.ceil(p * ordered.length) - 1].toFixed(3));
  return {
    edits: ordered.length,
    from: a.replica,
    to: b.replica,
    p50_ms: percentile(0.5),
    p95_ms: percentile(0.95),
    p99_ms: percentile(0.99),
    max_ms: percentile(1),
    under_50ms: ordered.filter((x) => x < 50).length,
    sequence_delta: a.seq - initialSeq,
    cursor_received: true,
    viewer_write_blocked: true,
    offline_merge: true,
    duplicate_ignored: true,
    concurrent_edits_preserved: true,
    nginx_snapshot: true,
    converged: true,
  };
}
try {
  console.log(JSON.stringify(await run(), null, 2));
} finally {
  for (const ws of sockets) ws.terminate();
}
