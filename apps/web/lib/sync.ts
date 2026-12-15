import * as Y from "yjs";
import { type Session, serverSchema, languageSchema } from "@peer/shared";
import { z } from "zod";
import type { Stroke } from "./board";

type Frame = z.infer<typeof serverSchema>;
export type Cursor = Extract<Frame, { type: "cursor" }> & { seen: number };
export function encode(bytes: Uint8Array) {
  let raw = "";
  for (let i = 0; i < bytes.length; i += 8192)
    raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(raw);
}
function decode(value: string) {
  return Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
}
const remote = Symbol("server");

// Only local Yjs updates enter the retry set. The server echoes the original
// update, so disconnecting before an acknowledgement is safe to replay.
export class Replica {
  readonly doc = new Y.Doc();
  readonly code = this.doc.getText("code");
  readonly strokes = this.doc.getArray<Stroke>("strokes");
  readonly settings = this.doc.getMap("settings");
  readonly pending = new Set<string>();
  readonly peers = new Map<string, Cursor>();
  seq = -1;
  replica = "";
  private send: (update: string) => void = () => {};
  bind(send: (update: string) => void) {
    this.send = send;
  }
  constructor(readonly session: Session) {
    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === remote || this.session.role === "viewer") return;
      const value = encode(update);
      this.pending.add(value);
      this.send(value);
    });
  }
  get language() {
    const value = languageSchema.safeParse(this.settings.get("language"));
    return value.success ? value.data : "python";
  }
  // Sequence gaps and an ack lost on disconnect both result in a snapshot.
  // A state vector covers inserts. Deletes require explicit tombstone coverage.
  private acknowledge(snapshot: Uint8Array) {
    if (this.pending.size === 0) return;
    const vector = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(snapshot));
    const deleted = Y.decodeUpdate(snapshot).ds.clients;
    for (const pending of this.pending) {
      const { structs, ds } = Y.decodeUpdate(decode(pending));
      const inserted = structs.every(
        (s) => (vector.get(s.id.client) ?? 0) >= s.id.clock + s.length,
      );
      const erased = [...ds.clients].every(([id, ranges]) =>
        ranges.every((r) =>
          deleted
            .get(id)
            ?.some(
              (d) => d.clock <= r.clock && d.clock + d.len >= r.clock + r.len,
            ),
        ),
      );
      if (inserted && erased) this.pending.delete(pending);
    }
  }
  receive(frame: Frame) {
    if (frame.type === "cursor") {
      if (frame.userId !== this.session.userId)
        this.peers.set(frame.userId, { ...frame, seen: Date.now() });
      return "presence";
    }
    if (frame.type === "update") {
      if (frame.seq > this.seq + 1 || this.seq < 0) return "gap";
      this.pending.delete(frame.update);
      if (frame.seq <= this.seq) return "duplicate";
    } else {
      if (frame.seq < this.seq) return "gap";
      this.replica = frame.replica;
    }
    const bytes = decode(frame.update);
    Y.applyUpdate(this.doc, bytes, remote);
    if (frame.type === "sync") this.acknowledge(bytes);
    this.seq = frame.seq;
    return frame.type;
  }
}
