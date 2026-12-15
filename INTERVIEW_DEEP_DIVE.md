# PeerRun code walkthrough

Use these questions to reproduce a failure and identify the guarantee that still holds.

## 1. Two editors write to separate replicas simultaneously. Why keep a database lock with a CRDT?

Yjs merges concurrent deltas when both are available. Two unsynchronized read-modify-write operations could each read snapshot 14 and then overwrite one another with different versions of 15. [Store.append](apps/ws-server/src/repository.ts) takes the row lock before selecting the merge base. The second transaction sees the committed first update. The cost is serialized writes to each hot room.

## 2. The writer commits, then dies before Redis publication. How does an idle peer recover?

A revision jump detects missing intermediate events. An idle room may never produce another event. [Realtime.reconcile](apps/ws-server/src/realtime.ts) periodically reads the active room heads. A peer behind a durable head receives a full snapshot. Three seconds is a polling interval, with further delay possible during database failures.

## 3. Why might acknowledging a deletion by state vector alone lose an edit?

The insertion clocks can be unchanged when text is deleted. [Replica](apps/web/lib/sync.ts) checks deletion range coverage as well as inserted clocks before removing pending updates. Disconnect after deleting a character, reconnect before a server echo and compare against a fresh client.

## 4. What if a client invents a role or copies a link?

[Authority](apps/ws-server/src/auth.ts) signs the room and role into a guest capability and validates session identity for the requested room. [HTTP handlers](apps/ws-server/src/http.ts) and the WebSocket path enforce edit rights independently. A copied valid capability remains valid until expiry. Stronger membership control would require per-person invitations and revocation checked on existing sockets.

## 5. How can two callers race for the last execution credit?

A read followed by an independent decrement can let both callers pass. The [submit script](packages/shared/src/queue.ts) serializes quota and depth checks with both decrements and job creation. An already full queue should reject admission without charging either bucket. This design assumes one Redis shard and available memory for the writes.

## 6. Can two executors run the same program?

Yes. The first executor can lose contact after claiming. A later claim replaces the ownership token. The original worker's stale completion fails the token comparison. This protects the selected output. It cannot retract CPU time already consumed. Running a program with external effects would require a separate idempotency scheme.

## 7. Is a 137 exit status enough to label an out-of-memory kill?

No. A timeout can also end with SIGKILL. [Engine inspection](apps/executor/src/engine.ts) reads the OOM flag and combines it with the watchdog and elapsed time. The timeout classification for near-deadline exits remains heuristic. Compare the result flags, exit status and elapsed time, then submit a normal program to check recovery.

## 8. What would prevent you from opening this service to arbitrary internet clients?

The privileged component is the executor controlling Docker. The job container gets no daemon socket, but the executor itself can control the host. Room links also provide pseudonymous access and membership renewal can bypass a user-only quota. Keep the pilot private. Separating the execution host, adding stronger guest isolation and bounding admission by verified identities take priority over more replicas.
