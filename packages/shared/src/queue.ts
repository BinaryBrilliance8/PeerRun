import { randomUUID } from "node:crypto";
import { z } from "zod";
import { jobResultSchema, runSchema, type JobResult } from "./index.js";

export const jobSchema = runSchema.extend({ userId: z.uuid() });
export type Job = z.infer<typeof jobSchema>;
type Redis = { sendCommand: (args: string[]) => Promise<unknown> };
const ready = "peer:runs";
const key = (id: string) => "peer:job:" + id;
export class QueueFault extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfter: number,
  ) {
    super(message);
  }
}
// One Redis script checks both budgets, reserves capacity and publishes the job.
// No partial deduction is possible on rejected admissions.
const submit = `
local time=redis.call('TIME')
local now=tonumber(time[1])*1000+math.floor(tonumber(time[2])/1000)
local function read(k,cap)
 local v=redis.call('HMGET',k,'balance','at')
 return math.min(cap,tonumber(v[1] or cap)+math.max(0,now-tonumber(v[2] or now))*cap/60000)
end
local u=read(KEYS[1],6)
local r=read(KEYS[2],20)
if u<1 or r<1 then return math.ceil(math.max((1-u)*10,(1-r)*3)) end
if redis.call('ZCARD',KEYS[3])>=32 then return -1 end
for i,b in ipairs({u,r}) do
 redis.call('HSET',KEYS[i],'balance',b-1,'at',now)
 redis.call('PEXPIRE',KEYS[i],61000)
end
redis.call('HSET',KEYS[4],'payload',ARGV[1],'owner',ARGV[2])
redis.call('EXPIRE',KEYS[4],600)
redis.call('ZADD',KEYS[3],now,ARGV[3])
return 0`;
export async function enqueue(db: Redis, job: Job) {
  const id = randomUUID(),
    data = jobSchema.parse(job);
  const result = Number(
    await db.sendCommand([
      "EVAL",
      submit,
      "4",
      "peer:user:" + data.userId,
      "peer:room:" + data.roomId,
      ready,
      key(id),
      JSON.stringify(data),
      data.roomId + ":" + data.userId,
      id,
    ]),
  );
  if (result === -1) throw new QueueFault(503, "Run queue full", 2);
  if (result > 0) throw new QueueFault(429, "Run quota reached", result);
  if (result !== 0) throw new Error("Queue unavailable");
  return id;
}
export async function lookup(
  db: Redis,
  roomId: string,
  userId: string,
  jobId: string,
): Promise<JobResult | null> {
  const [owner, data] = z
    .tuple([z.string().nullable(), z.string().nullable()])
    .parse(
      await db.sendCommand([
        "HMGET",
        key(z.uuid().parse(jobId)),
        "owner",
        "result",
      ]),
    );
  if (owner !== roomId + ":" + userId) return null;
  return data === null
    ? { status: "pending" }
    : jobResultSchema.parse(JSON.parse(data));
}
const take = `
local t=redis.call('TIME')
local now=tonumber(t[1])*1000+math.floor(tonumber(t[2])/1000)
local id=redis.call('ZRANGEBYSCORE',KEYS[1],'-inf',now,'LIMIT',0,1)[1]
if not id then return nil end
local k='peer:job:'..id
local data=redis.call('HGET',k,'payload')
if not data then redis.call('ZREM',KEYS[1],id) return nil end
redis.call('ZADD',KEYS[1],now+20000,id)
redis.call('HSET',k,'claim',ARGV[1])
return {id,data}`;
export async function claim(db: Redis) {
  const token = randomUUID();
  const reply = await db.sendCommand(["EVAL", take, "1", ready, token]);
  if (reply === null) return null;
  const [id, raw] = z.tuple([z.uuid(), z.string()]).parse(reply);
  return { id, token, job: jobSchema.parse(JSON.parse(raw)) };
}
const finish = `
if redis.call('HGET',KEYS[2],'claim')~=ARGV[1] then return 0 end
redis.call('HDEL',KEYS[2],'payload','claim')
redis.call('HSET',KEYS[2],'result',ARGV[2])
redis.call('EXPIRE',KEYS[2],300)
redis.call('ZREM',KEYS[1],ARGV[3])
return 1`;
export async function complete(
  db: Redis,
  id: string,
  token: string,
  result: Extract<JobResult, { status: "done" }>,
) {
  return (
    (await db.sendCommand([
      "EVAL",
      finish,
      "2",
      ready,
      key(id),
      token,
      JSON.stringify(jobResultSchema.parse(result)),
      id,
    ])) === 1
  );
}
