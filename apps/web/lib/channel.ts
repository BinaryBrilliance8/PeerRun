import { useEffect, useState } from "react";
import { serverSchema, type Session } from "@peer/shared";
import { type Cursor, Replica } from "./sync";

function describe(replica: Replica) {
  return {
    seq: replica.seq,
    pending: replica.pending.size,
    language: replica.language,
    host: replica.replica,
  };
}
const expired = 15000;
export function useChannel(session: Session) {
  const [replica] = useState(() => new Replica(session));
  const [status, setStatus] = useState<
    "Connecting" | "Live" | "Reconnecting" | "Stopped"
  >("Connecting");
  const [failure, fail] = useState("");
  const [summary, update] = useState(() => describe(replica));
  const [peers, setPeers] = useState<Cursor[]>([]);
  const [cursor] = useState(() => ({ anchor: 0, head: 0 }));
  useEffect(() => {
    let disposed = false,
      halt = false,
      synced = false;
    let attempts = 0;
    let socket: WebSocket;
    let reconnect: number | undefined;
    let deadline: number | undefined;
    let previous = "";
    let sent = 0;
    function transmit(message: object) {
      if (!disposed && !halt && socket.readyState === WebSocket.OPEN)
        socket.send(JSON.stringify(message));
    }
    function replay(value: string) {
      transmit({ type: "update", update: value });
    }
    replica.bind((value) => {
      if (synced) replay(value);
      update(describe(replica));
    });
    function stop(reason: string) {
      halt = true;
      fail(reason);
      setStatus("Stopped");
      socket.close();
    }
    function checkSync() {
      window.clearTimeout(deadline);
      deadline = window.setTimeout(() => socket.close(), 8000);
    }
    function connect() {
      const scheme = location.protocol === "https:" ? "wss://" : "ws://";
      socket = new WebSocket(
        scheme +
          location.host +
          "/ws?room=" +
          encodeURIComponent(session.roomId),
      );
      checkSync();
      socket.onmessage = (event) => {
        if (disposed || halt) return;
        try {
          if (typeof event.data !== "string") throw new Error();
          const frame = serverSchema.parse(JSON.parse(event.data) as unknown);
          if (!synced && frame.type !== "sync") return;
          const result = replica.receive(frame);
          if (result === "presence") {
            setPeers([...replica.peers.values()]);
            return;
          }
          if (result === "gap") {
            synced = false;
            setStatus("Reconnecting");
            transmit({ type: "sync" });
            checkSync();
            return;
          }
          if (result === "sync") {
            window.clearTimeout(deadline);
            synced = true;
            attempts = 0;
            for (const value of replica.pending) replay(value);
            setStatus("Live");
            previous = "";
          }
          update(describe(replica));
        } catch {
          stop("Invalid sync data. Copy your local code before reloading.");
        }
      };
      socket.onclose = (event) => {
        window.clearTimeout(deadline);
        if (disposed || halt) return;
        synced = false;
        if ([1008, 1009, 4001, 4003, 4401, 4403].includes(event.code)) {
          stop(
            "Room access or a document limit blocked sync. Copy your work before rejoining.",
          );
          return;
        }
        setStatus("Reconnecting");
        reconnect = window.setTimeout(
          connect,
          Math.min(10000, 300 * 2 ** Math.min(6, attempts++)),
        );
      };
    }
    const tick = window.setInterval(() => {
      const now = Date.now();
      const key = cursor.anchor + "-" + cursor.head;
      if (synced && (previous !== key || now - sent >= 5000)) {
        transmit({ type: "cursor", ...cursor });
        previous = key;
        sent = now;
      }
      const count = replica.peers.size;
      for (const [id, peer] of replica.peers)
        if (peer.seen + expired < now) replica.peers.delete(id);
      if (count !== replica.peers.size) setPeers([...replica.peers.values()]);
    }, 100);
    function warn(event: BeforeUnloadEvent) {
      if (replica.pending.size) {
        event.preventDefault();
        event.returnValue = true;
      }
    }
    window.addEventListener("beforeunload", warn);
    connect();
    return () => {
      disposed = true;
      window.removeEventListener("beforeunload", warn);
      window.clearInterval(tick);
      window.clearTimeout(reconnect);
      window.clearTimeout(deadline);
      socket.close();
      replica.bind(() => {});
    };
  }, [cursor, replica, session.roomId]);
  return { replica, status, failure, summary, peers, cursor };
}
