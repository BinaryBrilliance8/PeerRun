// Only submit through the compose fixture. No direct execution or eval on the host.
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { jobResultSchema } from "@peer/shared";
const api = async (path, data, cookie) => {
  const r = await fetch("http://nginx:3100/api/" + path, {
    method: data ? "POST" : "GET",
    headers: {
      Origin: "http://127.0.0.1:3100",
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(6000),
    redirect: "error",
  });
  return r;
};
async function room() {
  const r = await api("rooms", { name: "Local fixture" });
  assert.equal(r.status, 201);
  return {
    ...(await r.json()),
    cookie: r.headers.get("set-cookie").split(";")[0],
  };
}
let owner = await room();
const viewer = await api("join", {
  name: "Viewer",
  roomId: owner.roomId,
  invite: owner.invites.viewer,
});
assert.equal(viewer.status, 200);
const example = { roomId: owner.roomId, language: "python", code: "print(1)" };
assert.equal(
  (await api("run", example, viewer.headers.get("set-cookie").split(";")[0]))
    .status,
  403,
);
assert.equal((await api("hint", example, owner.cookie)).status, 503);
const proof = {};
async function run(label, language, code, check) {
  const start = performance.now();
  const r = await api(
    "run",
    { roomId: owner.roomId, language, code },
    owner.cookie,
  );
  assert.equal(r.status, 202, label + " submission " + r.status);
  const { jobId } = await r.json();
  while (performance.now() - start < 20000) {
    await wait(90);
    const res = await api(
      "run/" + jobId + "?room=" + owner.roomId,
      undefined,
      owner.cookie,
    );
    assert.equal(res.status, 200);
    const result = jobResultSchema.parse(await res.json());
    if (result.status === "pending") continue;
    assert.ok(
      check(result),
      label + " " + JSON.stringify(result).slice(0, 450),
    );
    const { stdout, stderr, ...metrics } = result;
    proof[label] = {
      ...metrics,
      client_ms: Math.round(performance.now() - start),
    };
    return;
  }
  assert.fail(label + " result timeout");
}
const ok = (r) => r.exitCode === 0 && r.stdout.trim() === "42";
await run("python", "python", "print(6*7)", ok);
await run("javascript", "javascript", "console.log(42)", ok);
await run("cpp", "cpp", '#include <cstdio>\nint main(){std::puts("42");}', ok);
// All pressure probes first verify cgroup v2 containment from inside the sandbox.
const guard = `import os
assert os.getuid()==65532
assert int(open('/sys/fs/cgroup/pids.max').read()) == 64
assert int(open('/sys/fs/cgroup/memory.max').read()) == 134217728
assert os.statvfs('/').f_flag & os.ST_RDONLY
`;
await run(
  "network",
  "python",
  guard +
    `import errno,http.client
assert set(os.listdir('/sys/class/net')) <= {'lo'}
try:
 http.client.HTTPConnection('192.0.2.1',timeout=1).request('GET','/')
except OSError as e:
 assert e.errno in (errno.ENETUNREACH,errno.EHOSTUNREACH,errno.EPERM)
 print('blocked')
`,
  (r) => r.exitCode === 0 && r.stdout.trim() === "blocked",
);
await run(
  "pids",
  "python",
  guard +
    `import errno,subprocess
children=[]
try:
 for _ in range(68):
  children.append(subprocess.Popen(['/bin/sleep','3']))
except OSError as e:
 assert e.errno==errno.EAGAIN
 print('bounded')
finally:
 for child in children: child.terminate()
 for child in children: child.wait()
`,
  (r) => r.exitCode === 0 && r.stdout.trim() === "bounded",
);
owner = await room();
await run(
  "timeout",
  "python",
  guard + "while True: pass",
  (r) => r.timedOut && r.exitCode !== 0,
);
await run(
  "memory",
  "python",
  guard + "buf=bytearray(144*1024*1024)",
  (r) => r.oom && r.exitCode !== 0,
);
await run(
  "bounded_output",
  "python",
  'print("x"*50000)',
  (r) => r.truncated && r.stdout.length === 32768,
);
await run("recovery", "python", "print(42)", ok);
console.log(JSON.stringify(proof, null, 2));
