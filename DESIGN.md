# PeerRun architecture

PeerRun keeps edits in PostgreSQL and uses Redis for fast notifications and short-lived execution jobs. Each room has a single ordered history even when editors connect to different WebSocket processes. The trade-off is one serialized database write per accepted change in that room.

```mermaid
flowchart LR
    A[Interviewer] --> N[NGINX]
    B[Candidate] --> N
    N --> W[Next.js]
    N --> S1[ws1]
    N --> S2[ws2]
    S1 <-->|snapshot and sequence| PG[(PostgreSQL)]
    S2 <-->|snapshot and sequence| PG
    S1 <-->|events| R[(Redis)]
    S2 <-->|events| R
    R <-->|claim and finish| E[Executor]
    E --> D[Docker Engine]
    D --> C[Disposable runner]
```

## From a keystroke to a durable acknowledgement

1. The browser applies the edit immediately to a Yjs document. CodeMirror binds to text, the board uses an array of strokes and the language is a map entry. The browser tracks unacknowledged local updates in memory. A tab close can lose unsent work.
2. The receiving replica checks origin, room membership and edit permission. The [store](apps/ws-server/src/repository.ts) locks the room row before reading its snapshot. Under this lock, [merge](apps/ws-server/src/document.ts) applies the delta, rejects missing causal predecessors and validates the resulting document. A duplicate produces no new sequence.
3. The transaction replaces the snapshot and increments its sequence. Local sockets and the other replica receive committed edits through the [real-time hub](apps/ws-server/src/realtime.ts) and Redis Pub/Sub. The sender uses the echo as an acknowledgement. Cursor presence is transient.
4. On a sequence gap, the replica or browser requests a snapshot. Every three seconds the server also compares active rooms against PostgreSQL, catching a lost final notification even if nobody types again. A high-water mark catches an edit arriving during a snapshot read.
5. On reconnect, the [client](apps/web/lib/sync.ts) merges the snapshot into its existing document. Acknowledging an insert needs coverage of its Yjs clocks. A deletion also needs coverage of its deleted ranges. The [channel](apps/web/lib/channel.ts) replays remaining pending edits after sync. Idempotent updates make a lost acknowledgement recoverable.

A full snapshot simplifies recovery across process restarts. Costs include row lock time, serialization, and document history even after visible content shrinks. Current limits include 16 KiB for source, 256 strokes, 192 KiB for a binary patch and 360 KiB for the packed document. A full document needs a fresh room. At higher edit rates, measure lock wait and bytes rewritten before choosing short client batches or a per-room append log with periodic snapshot compaction. Batching adds latency. A log requires careful retention of causal history.

## Access and privacy

[Room authority](apps/ws-server/src/auth.ts) derives separate invitation and session keys. A guest capability binds room, role, salt and expiry. Anyone holding the link can join with that role during the room's 24-hour lifetime. Display names are self-asserted. Only an interviewer receives both invite values. A signed, room-scoped HttpOnly cookie identifies each membership. A viewer can observe but cannot edit, run code or request hints. Expiry invalidates access before background deletion necessarily runs.

Keep hints disabled for sensitive content. If configured, an explicit hint request sends source to the selected model endpoint. Source can also appear in database snapshots, Redis jobs and the temporary Docker container configuration. Treat host access, backups and logs as sensitive.

## Execution path

[Admission and claiming](packages/shared/src/queue.ts) use Redis server time and Lua. One operation checks the six-per-minute user bucket, twenty-per-minute room bucket and 32 outstanding jobs, then deducts both credits and inserts the job. These are burst capacities with continuous refill. Rejoining creates another user identity. The room and global bounds still apply. Keys span multiple data structures, requiring one Redis shard for this implementation.

Two worker loops claim eligible jobs. A claim moves the job's eligibility 20 seconds forward and assigns a fresh token. A different worker can reclaim an abandoned job. Completion checks the token before storing output and removing the queue entry. Multiple executions remain possible after a crash. Pending payloads expire after ten minutes, finished results after five. Only the submitting room and member can fetch the result. Redis loss can discard runs. PostgreSQL snapshots are independent.

## Sandbox boundary

Assume submitted source, compiler diagnostics, standard output and WebSocket inputs are untrusted. The [executor](apps/executor/src/engine.ts) loads a local runner image ID and submits fixed commands. Source is data, never interpolated into the shell command. Before starting, the executor inspects the container and rejects missing isolation settings. The runner has no Docker socket or host directory mount.

| Boundary | Intended limit and cost |
|---|---|
| Kernel and identity | UID/GID 65532, all capabilities dropped, no new privileges. Containers share the Linux kernel. |
| Network and storage | Network disabled, read-only root, 32 MiB writable tmpfs. Only the C++ workspace needs executable output. |
| CPU and memory | One CPU equivalent, 128 MiB memory and 64 PIDs. Compilation shares the job budget and large C++ headers can fail. |
| Time and output | Five seconds for execution including compilation. Image preparation, queueing and result collection add time. Output is bounded to 32 KiB combined after Docker log framing. |

Fresh containers avoid cross-user filesystem and process reuse. A warm pool could reduce startup time but would need reliable reset and replacement after each job. Cleanup runs in a finally block. An executor killed mid-job can leave a stopped container behind. Review leftovers on the isolated host.

**The Docker socket grants host-level control to the executor.** A compromised executor, host kernel or daemon defeats these controls. Use a dedicated, disposable VM for private trials. Before admitting anonymous public users, move execution away from the application and its secrets, isolate the control channel, introduce stronger per-job isolation and independently review containment. See [deployment](DEPLOY.md).

## Evidence boundaries

Run `bash verify.sh` on an isolated Docker host. The [sync harness](tests/sync.mjs) times 200 edits with clients on distinct replicas, checks convergence across a reconnect and exercises an additional NGINX connection. Its latency includes the harness network path and persistence. It excludes browser paint, human internet latency and many-room saturation. Evaluate the raw distribution, host details and error counts together.
