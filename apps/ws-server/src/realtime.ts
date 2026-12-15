import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import { clientSchema, serverSchema } from "@peer/shared";
import type { Logger } from "pino";
import type { Authority } from "./auth.js";
import {
  Fault,
  parse,
  requireEditor,
  roomId,
  type Settings,
  type Principal,
} from "./domain.js";
import type { Store } from "./repository.js";

type Peer = {
  socket: WebSocket;
  actor: Principal;
  seq: number;
  high: number;
  alive: boolean;
  syncing: boolean;
};
type Frame = z.infer<typeof serverSchema>;
type Broadcast = Exclude<Frame, { type: "sync" }>;
const packet = z.strictObject({
  source: z.uuid(),
  room: roomId,
  frame: serverSchema,
});

export class Realtime {
  private readonly id = randomUUID();
  private readonly sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 525000,
    perMessageDeflate: false,
    clientTracking: false,
  });
  private readonly rooms = new Map<string, Set<Peer>>();
  private reconciling = false;
  private heads = new Map<string, number>();
  private timers: NodeJS.Timeout[] = [];
  constructor(
    private cfg: Settings,
    private store: Store,
    private auth: Authority,
    private publish: (message: string) => Promise<unknown>,
    private log: Logger,
  ) {}

  attach(server: Server) {
    server.on("upgrade", (req, stream, head) => {
      const reject = () => stream.destroy();
      stream.on("error", reject);
      stream.pause();
      void (async () => {
        const url = new URL(req.url ?? "/", "http://internal");
        if (
          url.pathname !== "/ws" ||
          req.headers.origin !== this.cfg.PUBLIC_ORIGIN
        )
          throw new Fault(403, "Invalid origin or path");
        const room = parse(roomId, url.searchParams.get("room"));
        const actor = await this.auth.authenticate(req.headers.cookie, room);
        if ((this.rooms.get(room)?.size ?? 0) >= 64)
          throw new Fault(429, "Room full");
        this.sockets.handleUpgrade(req, stream, head, (socket) => {
          stream.off("error", reject);
          this.accept(socket, actor);
          stream.resume();
        });
      })().catch((err: unknown) => {
        const code = err instanceof Fault ? err.status : 400;
        if (!stream.destroyed)
          stream.end(
            "HTTP/1.1 " + code + " Rejected\r\nConnection: close\r\n\r\n",
          );
      });
    });
    this.timers = [
      setInterval(() => {
        void this.reconcile();
      }, 3000),
      setInterval(() => {
        for (const peers of this.rooms.values())
          for (const p of peers) {
            if (!p.alive || this.expired(p)) p.socket.terminate();
            else if (p.socket.readyState === WebSocket.OPEN) {
              p.alive = false;
              p.socket.ping();
            }
          }
      }, 15000),
    ];
  }

  private expired(p: Peer) {
    return p.actor.exp * 1000 <= Date.now();
  }
  private send(p: Peer, frame: Frame) {
    if (p.socket.readyState !== WebSocket.OPEN) return;
    if (this.expired(p)) {
      p.socket.close(1008, "Session expired");
      return;
    }
    if (p.socket.bufferedAmount > 1048576) {
      p.socket.close(1013, "Slow connection");
      return;
    }
    p.socket.send(JSON.stringify(frame));
  }
  private accept(socket: WebSocket, actor: Principal) {
    const id = actor.roomId;
    const peers = this.rooms.get(id) ?? new Set<Peer>();
    this.rooms.set(id, peers);
    const peer: Peer = {
      socket,
      actor,
      seq: -1,
      high: -1,
      alive: true,
      syncing: false,
    };
    peers.add(peer);
    socket.on("error", () => socket.terminate());
    socket.once("close", () => {
      peers.delete(peer);
      if (!peers.size) this.rooms.delete(id);
    });
    socket.on("pong", () => {
      peer.alive = true;
    });
    // Preserve causal order for rapid edits from the same connection.
    let tail = Promise.resolve(),
      queued = 0,
      bytes = 0;
    socket.on("message", (raw, binary) => {
      const data = Array.isArray(raw)
        ? Buffer.concat(raw)
        : Buffer.from(raw as Buffer);
      bytes += data.byteLength;
      if (binary || ++queued > 256 || bytes > 1048576) {
        socket.close(1009, "Over capacity");
        return;
      }
      tail = tail
        .then(async () => {
          if (socket.readyState !== WebSocket.OPEN) return;
          if (this.expired(peer)) throw new Fault(401, "Expired");
          let payload: unknown;
          try {
            payload = JSON.parse(data.toString("utf8"));
          } catch {
            throw new Fault(400, "Malformed packet");
          }
          const frame = parse(clientSchema, payload);
          if (frame.type === "sync") {
            await this.sync(peer);
            return;
          }
          if (frame.type === "cursor") {
            this.broadcast(id, {
              ...frame,
              userId: actor.userId,
              name: actor.name,
              role: actor.role,
            });
            return;
          }
          requireEditor(actor);
          const seq = await this.store.append(id, frame.update);
          if (seq !== null) this.broadcast(id, { ...frame, seq });
        })
        .catch((err: unknown) => {
          if (err instanceof Fault) {
            if (err.status === 409) {
              void this.sync(peer);
              return;
            }
            socket.close(err.status === 413 ? 1009 : 1008, "Rejected frame");
          } else {
            this.log.error(
              { kind: err instanceof Error ? err.name : "unknown" },
              "room write failed",
            );
            socket.close(1011, "Retry later");
          }
        })
        .finally(() => {
          queued--;
          bytes -= data.byteLength;
        });
    });
    void this.sync(peer);
  }

  private broadcast(room: string, frame: Broadcast) {
    this.deliver(room, frame);
    void this.publish(JSON.stringify({ room, frame, source: this.id })).catch(
      () => {
        this.log.warn("publish missed; snapshot reconciliation will repair");
      },
    );
  }
  receive(text: string) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    const msg = packet.safeParse(parsed);
    if (
      !msg.success ||
      msg.data.source === this.id ||
      msg.data.frame.type === "sync"
    )
      return;
    this.deliver(msg.data.room, msg.data.frame);
  }
  private deliver(room: string, frame: Broadcast) {
    for (const peer of this.rooms.get(room) ?? []) {
      if (frame.type === "cursor") {
        if (peer.seq >= 0) this.send(peer, frame);
        continue;
      }
      if (frame.seq <= peer.seq) continue;
      peer.high = Math.max(peer.high, frame.seq);
      if (peer.syncing) continue;
      if (peer.seq < 0 || frame.seq !== peer.seq + 1) {
        void this.sync(peer);
        continue;
      }
      this.send(peer, frame);
      peer.seq = frame.seq;
    }
  }
  private async sync(peer: Peer) {
    if (peer.syncing) return;
    peer.syncing = true;
    try {
      // A commit racing the SELECT raises high. The next read then supplies its state.
      const snapshot = await this.store.snapshot(peer.actor.roomId);
      if (snapshot.seq >= peer.seq) {
        this.send(peer, {
          type: "sync",
          replica: this.cfg.REPLICA_ID,
          ...snapshot,
        });
        peer.seq = snapshot.seq;
      }
    } catch {
      peer.socket.close(1011, "Cannot synchronize");
    } finally {
      peer.syncing = false;
    }
    if (peer.high > peer.seq && peer.socket.readyState === WebSocket.OPEN)
      void this.sync(peer);
  }

  private async reconcile() {
    if (this.reconciling || !this.rooms.size) return;
    this.reconciling = true;
    try {
      // A missing final Pub/Sub frame creates no future sequence gap. Poll only active room heads.
      const rows = await this.store.heads([...this.rooms.keys()]);
      // A fresh commit can still be on its way to Redis. Require a missing
      // revision to survive a second poll before replacing the delta with a snapshot.
      const prior = this.heads;
      this.heads = new Map(rows.map((row) => [row.id, row.seq]));
      for (const row of rows)
        for (const peer of this.rooms.get(row.id) ?? []) {
          if (row.seq > peer.seq && (prior.get(row.id) ?? -1) > peer.seq) {
            peer.high = Math.max(peer.high, row.seq);
            void this.sync(peer);
          }
        }
    } catch {
      this.log.warn("snapshot reconciliation delayed");
    } finally {
      this.reconciling = false;
    }
  }
  close() {
    for (const timer of this.timers) clearInterval(timer);
    for (const peers of this.rooms.values())
      for (const p of peers) p.socket.terminate();
    this.sockets.close();
  }
}
