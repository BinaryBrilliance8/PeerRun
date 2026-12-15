import { z } from "zod";
export const languageSchema = z.enum(["python", "javascript", "cpp"]);
export const roleSchema = z.enum(["interviewer", "candidate", "viewer"]);
export type Language = z.infer<typeof languageSchema>;
export type Role = z.infer<typeof roleSchema>;
const name = z.string().trim().min(1).max(40);
export const sessionSchema = z.strictObject({
  roomId: z.uuid(),
  userId: z.uuid(),
  name,
  role: roleSchema,
  hints: z.boolean(),
  invites: z
    .strictObject({ candidate: z.string().min(1), viewer: z.string().min(1) })
    .optional(),
});
export type Session = z.infer<typeof sessionSchema>;
export const runSchema = z.strictObject({
  roomId: z.uuid(),
  language: languageSchema,
  code: z
    .string()
    .min(1)
    .max(16384)
    .refine(
      (c) => !c.includes("\0") && new TextEncoder().encode(c).length <= 16384,
    ),
});
export const jobResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("pending") }),
  z.strictObject({
    status: z.literal("done"),
    stdout: z.string(),
    stderr: z.string(),
    exitCode: z.int(),
    timedOut: z.boolean(),
    oom: z.boolean(),
    truncated: z.boolean(),
    elapsedMs: z.number().nonnegative(),
  }),
]);
export type JobResult = z.infer<typeof jobResultSchema>;
const cursor = {
  type: z.literal("cursor"),
  anchor: z.int().nonnegative(),
  head: z.int().nonnegative(),
};
const update = z.string().min(1).max(524288).pipe(z.base64());
const seq = z.int().nonnegative();
export const clientSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("cursor"),
    anchor: cursor.anchor,
    head: cursor.head,
  }),
  z.strictObject({ type: z.literal("sync") }),
  z.strictObject({ type: z.literal("update"), update }),
]);
export const serverSchema = z.discriminatedUnion("type", [
  z.strictObject({ ...cursor, userId: z.uuid(), name, role: roleSchema }),
  z.strictObject({ type: z.literal("sync"), seq, replica: z.string(), update }),
  z.strictObject({ type: z.literal("update"), seq, update }),
]);
