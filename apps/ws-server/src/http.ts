import express, {
  type Request,
  type Response,
  type NextFunction,
} from "express";
import { z } from "zod";
import type { Logger } from "pino";
import { runSchema, sessionSchema } from "@peer/shared";
import { enqueue, lookup, QueueFault } from "@peer/shared/queue";
import type { Authority, Grant } from "./auth.js";
import {
  displayName,
  Fault,
  parse,
  requireEditor,
  roomId,
  type Settings,
  type Principal,
} from "./domain.js";
import { getHint, hintsEnabled } from "./hints.js";
import type { Store } from "./repository.js";

type Commands = { sendCommand: (args: string[]) => Promise<unknown> };
const roomBody = z.strictObject({ name: displayName });
const joinBody = roomBody.extend({
  roomId,
  invite: z.string().min(1).max(256),
});
const quota = `
local count=redis.call('INCR',KEYS[1])
if count==1 then redis.call('EXPIRE',KEYS[1],ARGV[2]) end
if count>tonumber(ARGV[1]) then return math.max(1,redis.call('TTL',KEYS[1])) end
return 0`;
async function throttle(
  redis: Commands,
  key: string,
  limit: number,
  seconds: number,
) {
  const retry = Number(
    await redis.sendCommand([
      "EVAL",
      quota,
      "1",
      "peer:quota:" + key,
      String(limit),
      String(seconds),
    ]),
  );
  if (retry > 0)
    throw new QueueFault(429, "Please wait before trying again", retry);
}

export function createApp(
  cfg: Settings,
  store: Store,
  auth: Authority,
  redis: Commands,
  ready: () => boolean,
  log: Logger,
) {
  const app = express();
  app.disable("x-powered-by");
  app.get("/healthz", async (_req, res) => {
    await store.db.$queryRaw`SELECT 1`;
    const ok = ready();
    res.status(ok ? 200 : 503).json({ ok, replica: cfg.REPLICA_ID });
  });
  app.use(
    "/api",
    (req, res, next) => {
      res.set({
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      const origin = req.get("origin");
      if (
        (origin !== undefined && origin !== cfg.PUBLIC_ORIGIN) ||
        req.get("sec-fetch-site") === "cross-site"
      )
        throw new Fault(403, "Untrusted origin");
      if (req.method === "POST" && !req.is("application/json"))
        throw new Fault(415, "Expected JSON");
      next();
    },
    express.json({ limit: "100kb", inflate: false }),
  );
  function describe(p: Principal, room: Grant) {
    return sessionSchema.parse({
      roomId: p.roomId,
      userId: p.userId,
      role: p.role,
      name: p.name,
      hints: hintsEnabled(cfg),
      ...(p.role === "interviewer" ? { invites: auth.links(room) } : {}),
    });
  }
  app.post("/api/rooms", async (req, res) => {
    const { name } = parse(roomBody, req.body);
    await throttle(redis, "create", 120, 60);
    const room = await store.create();
    const { principal, cookie } = await auth.issue(room, name, "interviewer");
    res.setHeader("Set-Cookie", cookie);
    res.status(201).json(describe(principal, room));
  });
  app.post("/api/join", async (req, res) => {
    const body = parse(joinBody, req.body);
    await throttle(redis, "join", 600, 60);
    const room = await store.grant(body.roomId);
    const role = auth.redeem(room, body.invite);
    const { principal, cookie } = await auth.issue(room, body.name, role);
    res.setHeader("Set-Cookie", cookie);
    res.json(describe(principal, room));
  });
  app.get("/api/session", async (req, res) => {
    const id = parse(roomId, req.query.room);
    const user = await auth.authenticate(req.headers.cookie, id);
    res.json(describe(user, await store.grant(id)));
  });
  app.post("/api/run", async (req, res) => {
    const body = parse(runSchema, req.body);
    const user = await auth.authenticate(req.headers.cookie, body.roomId);
    requireEditor(user);
    const jobId = await enqueue(redis, { ...body, userId: user.userId });
    res.status(202).json({ jobId });
  });
  app.get("/api/run/:id", async (req, res) => {
    const id = parse(roomId, req.query.room);
    const user = await auth.authenticate(req.headers.cookie, id);
    requireEditor(user);
    const result = await lookup(
      redis,
      id,
      user.userId,
      parse(z.uuid(), req.params.id),
    );
    if (!result) throw new Fault(404, "Unknown or expired execution");
    res.json(result);
  });
  app.post("/api/hint", async (req, res) => {
    const body = parse(runSchema, req.body);
    const user = await auth.authenticate(req.headers.cookie, body.roomId);
    requireEditor(user);
    if (!hintsEnabled(cfg)) throw new Fault(503, "Hints disabled");
    await throttle(redis, "hint:" + body.roomId, 1, 15);
    await throttle(redis, "hint", 20, 60);
    res.json({ hint: await getHint(cfg, body.language, body.code) });
  });
  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof QueueFault)
      res.set("Retry-After", String(err.retryAfter));
    if (err instanceof Fault || err instanceof QueueFault) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const client = z
      .object({ status: z.int().min(400).max(499) })
      .safeParse(err);
    if (client.success) {
      res.status(client.data.status).json({ error: "Invalid request" });
      return;
    }
    log.error(
      { kind: err instanceof Error ? err.name : "unknown" },
      "request failed",
    );
    res.status(503).json({ error: "Service temporarily unavailable" });
  });
  return app;
}
