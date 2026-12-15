import { z } from "zod";
import { type Language, jobResultSchema, sessionSchema } from "@peer/shared";

export type Session = z.infer<typeof sessionSchema>;
export const languages = {
  python: "Python",
  javascript: "JavaScript",
  cpp: "C++",
} satisfies Record<Language, string>;
export const filenames = {
  python: "main.py",
  javascript: "main.js",
  cpp: "main.cpp",
} satisfies Record<Language, string>;
export const limits = { code: 16384, strokes: 256 };
const failed = z.object({ error: z.string() });

async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  payload?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const deadline = AbortSignal.timeout(30000);
  const response = await fetch("/api/" + path, {
    method: payload === undefined ? "GET" : "POST",
    headers:
      payload === undefined ? {} : { "Content-Type": "application/json" },
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    body: payload === undefined ? undefined : JSON.stringify(payload),
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
  const value: unknown = await response.json();
  if (!response.ok) {
    const result = failed.safeParse(value);
    throw new Error(
      result.success
        ? result.data.error
        : "Request failed (" + response.status + ")",
    );
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error("Unexpected response from PeerRun.");
  return parsed.data;
}
export function message(cause: unknown) {
  return cause instanceof Error ? cause.message : "Could not reach PeerRun.";
}
export function roomUrl(base: string, roomId: string, invite?: string) {
  const url = new URL("/", base);
  url.searchParams.set("room", roomId);
  if (invite) url.hash = new URLSearchParams({ invite }).toString();
  return url.toString();
}
export const open = (name: string) => request("rooms", sessionSchema, { name });
export const join = (name: string, roomId: string, invite: string) =>
  request("join", sessionSchema, { name, roomId, invite });
export const restore = (roomId: string, signal: AbortSignal) =>
  request(
    "session?room=" + encodeURIComponent(roomId),
    sessionSchema,
    undefined,
    signal,
  );
export const hint = (
  roomId: string,
  language: Language,
  code: string,
  signal: AbortSignal,
) =>
  request(
    "hint",
    z.object({ hint: z.string() }),
    { roomId, language, code },
    signal,
  );

const job = z.object({ jobId: z.string().min(1) });
const status = z.union([
  z.object({ status: z.literal("pending") }),
  jobResultSchema,
]);
export async function execute(
  roomId: string,
  language: Language,
  code: string,
  signal: AbortSignal,
) {
  const { jobId } = await request(
    "run",
    job,
    { roomId, language, code },
    signal,
  );
  const path =
    "run/" + encodeURIComponent(jobId) + "?room=" + encodeURIComponent(roomId);
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const result = await request(path, status, undefined, signal);
    if (result.status === "done") return result;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(
    "No result within 45 seconds. Check the executor before retrying.",
  );
}
