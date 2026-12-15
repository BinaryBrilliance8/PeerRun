import { createServer } from "node:http";
import { createClient } from "redis";
import pino from "pino";
import { Authority } from "./auth.js";
import { settings } from "./domain.js";
import { createApp } from "./http.js";
import { Realtime } from "./realtime.js";
import { Store } from "./repository.js";

const log = pino({ name: "ws-server" });
const config = settings.safeParse(process.env);
if (!config.success) {
  log.fatal(
    { fields: config.error.issues.map((i) => i.path.join(".")) },
    "invalid configuration",
  );
  process.exit(1);
}
const cfg = config.data;
const store = new Store(cfg.DATABASE_URL);
const redis = createClient({
  url: cfg.REDIS_URL,
  disableOfflineQueue: true,
  commandsQueueMaxLength: 2048,
});
const sub = redis.duplicate();
for (const conn of [redis, sub])
  conn.on("error", () => log.warn("Redis unavailable"));
const auth = new Authority(
  cfg.JWT_SECRET,
  cfg.PUBLIC_ORIGIN.startsWith("https://"),
);
const app = createApp(
  cfg,
  store,
  auth,
  redis,
  () => redis.isReady && sub.isReady,
  log,
);
const server = createServer(app);
const channel = "peer:events";
const hub = new Realtime(
  cfg,
  store,
  auth,
  (msg) => redis.publish(channel, msg),
  log,
);
await Promise.all([redis.connect(), sub.connect(), store.db.$connect()]);
await sub.subscribe(channel, (msg) => hub.receive(msg));
hub.attach(server);
server.listen(8080, "0.0.0.0", () =>
  log.info({ replica: cfg.REPLICA_ID }, "ready"),
);
const cleanup = setInterval(() => {
  void store.expire().catch(() => log.warn("room expiry delayed"));
}, 60000);
let closing = false;
async function stop() {
  if (closing) return;
  closing = true;
  setTimeout(() => process.exit(1), 15000).unref();
  clearInterval(cleanup);
  hub.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await Promise.allSettled([
    sub.close(),
    redis.close(),
    store.db.$disconnect(),
  ]);
}
process.once("SIGTERM", () => void stop());
process.once("SIGINT", () => void stop());
