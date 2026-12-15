// docker compose exec -T ws1 node tests/queue.mjs
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createClient } from "redis";
import {
  enqueue,
  lookup,
  claim,
  complete,
  QueueFault,
} from "@peer/shared/queue";

const url = new URL(process.env.REDIS_URL);
assert.equal(
  url.hostname,
  "redis",
  "Require the disposable Compose Redis service",
);
assert.equal(url.protocol, "redis:");
url.pathname = "/13";
const db = createClient({
  url: url.href,
  socket: { reconnectStrategy: false },
});
await db.connect();
const ids = new Set(),
  keys = new Set();
const sample = (roomId = randomUUID(), userId = randomUUID()) => ({
  roomId,
  userId,
  code: "print(1)",
  language: "python",
});
const done = {
  status: "done",
  stdout: "1\n",
  stderr: "",
  timedOut: false,
  oom: false,
  exitCode: 0,
  elapsedMs: 100,
  truncated: false,
};
async function admit(job) {
  keys.add("peer:user:" + job.userId);
  keys.add("peer:room:" + job.roomId);
  const id = await enqueue(db, job);
  ids.add(id);
  keys.add("peer:job:" + id);
  return id;
}
async function burst(jobs, expected, status) {
  const results = await Promise.allSettled(jobs.map(admit));
  assert.equal(
    results.filter((r) => r.status === "fulfilled").length,
    expected,
  );
  for (const r of results)
    if (r.status === "rejected") {
      assert.ok(r.reason instanceof QueueFault);
      assert.equal(r.reason.status, status);
      assert.ok(r.reason.retryAfter > 0);
    }
}
try {
  assert.equal(
    await db.zCard("peer:runs"),
    0,
    "DB 13 already has queued work, refusing to interfere",
  );
  const job = sample();
  const id = await admit(job);
  assert.deepEqual(await lookup(db, job.roomId, job.userId, id), {
    status: "pending",
  });
  assert.equal(await lookup(db, job.roomId, randomUUID(), id), null);
  const first = await claim(db);
  assert.equal(first.id, id);
  assert.equal(await claim(db), null);
  // Advance just this claim's visibility deadline to simulate a worker dying.
  await db.zAdd("peer:runs", { score: 0, value: id });
  const second = await claim(db);
  assert.equal(second.id, id);
  assert.notEqual(second.token, first.token);
  assert.equal(await complete(db, id, first.token, done), false);
  assert.deepEqual(await lookup(db, job.roomId, job.userId, id), {
    status: "pending",
  });
  assert.equal(await complete(db, id, second.token, done), true);
  assert.equal(await complete(db, id, second.token, done), false);
  assert.equal(await lookup(db, randomUUID(), job.userId, id), null);
  assert.equal(await lookup(db, job.roomId, randomUUID(), id), null);
  assert.deepEqual(await lookup(db, job.roomId, job.userId, id), done);
  assert.equal(Number(await db.hExists("peer:job:" + id, "payload")), 0);
  assert.ok((await db.ttl("peer:job:" + id)) > 0);
  const user = sample(),
    room = randomUUID();
  await burst(Array(12).fill(user), 6, 429);
  await burst(
    Array.from({ length: 26 }, () => sample(room)),
    20,
    429,
  );
  assert.equal(await db.zCard("peer:runs"), 26);
  await burst(
    Array.from({ length: 12 }, () => sample()),
    6,
    503,
  );
  assert.equal(await db.zCard("peer:runs"), 32);
  console.log(
    "PASS Redis owner isolation, stale lease rejection, atomic user and room quotas, global queue capacity",
  );
} finally {
  try {
    if (ids.size) await db.zRem("peer:runs", [...ids]);
    if (keys.size) await db.del([...keys]);
  } finally {
    db.destroy();
  }
}
