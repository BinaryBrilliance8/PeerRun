import { z } from "zod";
import { roleSchema } from "@peer/shared";

const url = z.url({ protocol: /^https?$/ }).refine((s) => {
  const u = URL.parse(s);
  if (!u) return false;
  return !u.username && !u.password && !u.hash;
});
export const settings = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  PUBLIC_ORIGIN: url.transform((v) => new URL(v).origin),
  JWT_SECRET: z.string().min(32),
  REPLICA_ID: z.string().regex(/^[a-zA-Z0-9._-]{1,64}$/),
  LLM_URL: url.or(z.literal("")).default(""),
  LLM_KEY: z.string().default(""),
  LLM_MODEL: z.string().min(1).default("auto"),
});
export type Settings = z.infer<typeof settings>;
export const roomId = z.uuid();
export const displayName = z
  .string()
  .trim()
  .normalize("NFC")
  .min(1)
  .max(40)
  .refine((n) => !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(n));
export const principalSchema = z.object({
  roomId,
  userId: z.uuid(),
  name: displayName,
  role: roleSchema,
  exp: z.int().positive(),
});
export type Principal = z.infer<typeof principalSchema>;
export class Fault extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
export function requireEditor(p: Principal) {
  if (p.role === "viewer") throw new Fault(403, "Viewer access is read-only");
}
export function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new Fault(400, "Invalid request");
  return parsed.data;
}
