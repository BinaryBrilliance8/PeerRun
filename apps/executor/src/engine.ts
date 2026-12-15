import { request } from "node:http";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import type { JobResult, Language } from "@peer/shared";

const socketPath = "/var/run/docker.sock";
const budget = 32768;
const memory = 128 * 1024 * 1024;
export type Result = Extract<JobResult, { status: "done" }>;
const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const containerId = z.string().regex(/^[0-9a-f]{64}$/);
export function spec(image: string, language: Language, code: string) {
  return {
    Image: digest.parse(image),
    User: "65532:65532",
    WorkingDir: "/work",
    NetworkDisabled: true,
    Cmd: [language],
    Env: [
      "PEER_SOURCE=" + Buffer.from(code).toString("base64"),
      "HOME=/work",
      "TMPDIR=/work",
    ],
    Labels: { "peerrun.sandbox": "v1" },
    HostConfig: {
      NetworkMode: "none",
      ReadonlyRootfs: true,
      Privileged: false,
      CapDrop: ["ALL"],
      SecurityOpt: ["no-new-privileges:true"],
      Init: true,
      Memory: memory,
      MemorySwap: memory,
      NanoCpus: 1_000_000_000,
      PidsLimit: 64,
      Tmpfs: {
        "/work":
          "rw,nosuid,nodev," +
          (language === "cpp" ? "exec" : "noexec") +
          ",size=32m,mode=1777",
      },
      Ulimits: [
        { Name: "core", Hard: 0, Soft: 0 },
        { Name: "nofile", Hard: 96, Soft: 96 },
      ],
      LogConfig: {
        Type: "json-file",
        Config: { "max-size": "128k", "max-file": "1" },
      },
    },
  };
}
type Reply = { bytes: Buffer; limited: boolean };
async function call(
  method: string,
  path: string,
  data?: object,
  timeout = 3500,
  limit = 1024 * 1024,
): Promise<Reply> {
  const body = data === undefined ? null : JSON.stringify(data);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath,
        method,
        path: "/v1.47" + path,
        signal: AbortSignal.timeout(timeout),
        headers: body
          ? {
              "Content-Type": "application/json",
              "Content-Length": Buffer.byteLength(body),
            }
          : {},
      },
      (res) => {
        if (!res.statusCode || res.statusCode >= 300) {
          res.resume();
          reject(new Error("engine_" + res.statusCode));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("error", reject);
        res.on("data", (b: Buffer) => {
          const count = Math.min(b.length, Math.max(0, limit - size));
          if (count) chunks.push(b.subarray(0, count));
          size += b.length;
        });
        res.on("end", () =>
          resolve({ bytes: Buffer.concat(chunks), limited: size > limit }),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}
const json = (r: Reply): unknown => JSON.parse(r.bytes.toString("utf8"));
export async function loadImage() {
  const info = z
    .object({ Id: digest })
    .parse(json(await call("GET", "/images/peerrun-sandbox:local/json")));
  const caps = z.object({
    MemoryLimit: z.literal(true),
    PidsLimit: z.literal(true),
    CpuCfsQuota: z.literal(true),
    OSType: z.literal("linux"),
  });
  caps.parse(json(await call("GET", "/info")));
  return info.Id;
}
// The Engine multiplexes byte frames, which can split a UTF-8 code point.
export function demux({ bytes, limited }: Reply) {
  const out: Buffer[] = [],
    err: Buffer[] = [];
  let cursor = 0,
    left = budget;
  while (cursor + 8 <= bytes.length) {
    const dest = bytes[cursor] === 1 ? out : err;
    const n = bytes.readUInt32BE(cursor + 4);
    cursor += 8;
    const used = Math.min(n, left, bytes.length - cursor);
    if (used < n) limited = true;
    dest.push(bytes.subarray(cursor, cursor + used));
    cursor += n;
    left -= used;
  }
  return {
    stdout: Buffer.concat(out).toString("utf8"),
    stderr: Buffer.concat(err).toString("utf8"),
    truncated: limited || cursor !== bytes.length,
  };
}
export const inspected = z.object({
  Config: z.object({ User: z.literal("65532:65532") }),
  HostConfig: z.object({
    NetworkMode: z.literal("none"),
    ReadonlyRootfs: z.literal(true),
    Privileged: z.literal(false),
    Memory: z.literal(memory),
    PidsLimit: z.literal(64),
    NanoCpus: z.literal(1000000000),
    CapDrop: z.array(z.string()).refine((c) => c.includes("ALL")),
    SecurityOpt: z
      .array(z.string())
      .refine((c) => c.some((s) => s.startsWith("no-new-privileges"))),
  }),
  Mounts: z.array(z.object({ Type: z.literal("tmpfs") })),
  State: z.object({
    OOMKilled: z.boolean(),
    ExitCode: z.number().int(),
    Running: z.boolean(),
  }),
});
export async function execute(
  image: string,
  language: Language,
  code: string,
): Promise<Result> {
  const start = performance.now();
  const name = "peer-run-" + randomUUID();
  let ref = "/containers/" + name;
  try {
    const created = json(
      await call(
        "POST",
        "/containers/create?name=" + name,
        spec(image, language, code),
      ),
    );
    ref = "/containers/" + z.object({ Id: containerId }).parse(created).Id;
    const inspect = async () =>
      inspected.parse(json(await call("GET", ref + "/json")));
    // Refuse to run if the engine did not honor the requested isolation.
    await inspect();
    await call("POST", ref + "/start");
    const began = performance.now();
    let expired = false;
    try {
      await call("POST", ref + "/wait?condition=not-running", undefined, 5000);
    } catch (err) {
      if (!(err instanceof Error) || err.name !== "AbortError") throw err;
      expired = true;
      await call("POST", ref + "/kill?signal=KILL").catch(() => undefined);
    }
    const { State } = await inspect();
    if (State.Running) throw new Error("sandbox_did_not_stop");
    const timedOut =
      !State.OOMKilled &&
      (expired ||
        ((State.ExitCode === 137 || State.ExitCode === 124) &&
          performance.now() - began >= 4700));
    const logs = demux(
      await call(
        "GET",
        ref + "/logs?stdout=1&stderr=1",
        undefined,
        2500,
        196608,
      ),
    );
    return {
      status: "done",
      ...logs,
      exitCode: State.ExitCode,
      timedOut,
      oom: State.OOMKilled,
      elapsedMs: Math.round(performance.now() - start),
    };
  } finally {
    await call("DELETE", ref + "?force=1&v=1");
  }
}
