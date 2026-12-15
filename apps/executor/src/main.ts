import { createServer } from "node:http";
import { setTimeout as pause } from "node:timers/promises";
import { pino } from "pino";
import { z } from "zod";
import { createClient } from "redis";
import { claim, complete } from "@peer/shared/queue";
import { execute, loadImage, type Result } from "./engine.js";
const log = pino({ name: "executor" });
const db = createClient({
  url: z.url().parse(process.env.REDIS_URL),
  disableOfflineQueue: true,
});
db.on("error", () => log.warn("redis unavailable"));
await db.connect();
const image = await loadImage();
let stopping = false;
const server = createServer((_req, res) =>
  res.writeHead(!stopping && db.isReady ? 200 : 503).end("executor"),
);
server.listen(8099, "127.0.0.1");
async function worker() {
  while (!stopping) {
    try {
      const item = await claim(db);
      if (!item) {
        await pause(80);
        continue;
      }
      let result: Result;
      try {
        result = await execute(image, item.job.language, item.job.code);
      } catch (e) {
        log.error(
          {
            id: item.id,
            kind: e instanceof Error ? e.name : "unknown",
            code:
              e instanceof Error && /^engine_[0-9]+$/.test(e.message)
                ? e.message
                : "execution_failed",
          },
          "sandbox unavailable",
        );
        result = {
          status: "done",
          exitCode: 125,
          stdout: "",
          stderr: "Runner unavailable",
          timedOut: false,
          oom: false,
          elapsedMs: 0,
          truncated: false,
        };
      }
      const accepted = await complete(db, item.id, item.token, result);
      log.info(
        {
          id: item.id,
          accepted,
          exit: result.exitCode,
          elapsedMs: result.elapsedMs,
        },
        "run finished",
      );
    } catch {
      log.warn("queue unavailable");
      await pause(500);
    }
  }
}
process.once("SIGTERM", () => {
  stopping = true;
});
process.once("SIGINT", () => {
  stopping = true;
});
await Promise.all([worker(), worker()]);
server.close();
db.destroy();
