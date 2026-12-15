"use client";
import { type FormEvent, useEffect, useState } from "react";
import { ArrowRight, Code2, PencilRuler, Users } from "lucide-react";
import { z } from "zod";
import { Brand } from "../components/Brand";
import Room from "../components/Room";
import {
  join,
  message,
  open,
  restore,
  roomUrl,
  type Session,
} from "../lib/api";

const identity = z
  .string()
  .trim()
  .normalize("NFC")
  .min(1)
  .max(40)
  .refine((n) => !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(n));
type Ticket = { id: string; invite: string };

export default function Home() {
  const [session, setSession] = useState<Session | null>(null);
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [checking, check] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      const u = new URL(location.href);
      const id = z.uuid().safeParse(u.searchParams.get("room"));
      if (!id.success) {
        if (u.searchParams.has("room"))
          throw new Error(
            "Invalid room link. Check the address or start a new room.",
          );
        return;
      }
      const raw = new URLSearchParams(u.hash.slice(1)).get("invite");
      if (raw !== null) {
        const code = z.string().min(1).max(4096).parse(raw);
        setTicket({ id: id.data, invite: code });
        return;
      }
      const saved = await restore(id.data, controller.signal);
      if (!controller.signal.aborted) setSession(saved);
    }
    void read()
      .catch(() => {
        if (!controller.signal.aborted)
          setError("Room unavailable. Request a new invite or start a room.");
      })
      .finally(() => {
        if (!controller.signal.aborted) check(false);
      });
    return () => controller.abort();
  }, []);
  function leave() {
    history.replaceState(null, "", "/");
    setSession(null);
    setTicket(null);
    setError("");
  }
  async function enter(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || checking) return;
    const user = identity.safeParse(name);
    if (!user.success) {
      setError("Enter a display name of 1 to 40 characters.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const next = ticket
        ? await join(user.data, ticket.id, ticket.invite)
        : await open(user.data);
      history.replaceState(null, "", roomUrl(location.origin, next.roomId));
      setSession(next);
      setTicket(null);
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  }
  if (session) return <Room session={session} leave={leave} />;
  return (
    <main className="lobby">
      <div className="welcome">
        <Brand />
        <div className="intro">
          <p className="eyebrow">
            <span /> MOCK INTERVIEWS
          </p>
          <h1>
            Think aloud.
            <br />
            <em>Code together.</em>
          </h1>
          <p>
            Pair on a solution, sketch the system, and test your code in one
            shared room.
          </p>
          <ul>
            <li>
              <Code2 />
              Code editor
            </li>
            <li>
              <PencilRuler />
              Whiteboard
            </li>
            <li>
              <Users />
              Live cursors
            </li>
          </ul>
        </div>
        <div className="entry">
          <form onSubmit={enter}>
            <h2>{ticket ? "Join room" : "Create a room"}</h2>
            <p>
              {ticket
                ? "You’ve been invited to room " + ticket.id.slice(0, 8) + "."
                : "Start as the interviewer and invite a candidate or viewers."}
            </p>
            <label htmlFor="display">Display name</label>
            <input
              id="display"
              placeholder="Your name"
              autoComplete="nickname"
              value={name}
              maxLength={40}
              required
              onChange={(e) => setName(e.target.value)}
            />
            {error && (
              <p role="alert" className="danger">
                {error}
              </p>
            )}
            <button className="button run" disabled={busy || checking}>
              {checking
                ? "Checking session…"
                : busy
                  ? "Opening…"
                  : ticket
                    ? "Join room"
                    : "Start interview"}
              <ArrowRight size={17} />
            </button>
            {ticket && (
              <button
                type="button"
                className="button secondary"
                onClick={leave}
              >
                Create a different room
              </button>
            )}
          </form>
          <small>
            {ticket
              ? "Your invite determines what you can edit."
              : "Have an invite? Open the link from your interviewer."}
          </small>
        </div>
      </div>
    </main>
  );
}
