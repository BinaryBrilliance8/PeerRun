import { randomBytes, randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { emptySnapshot, encode, merge } from "./document.js";
import { Fault } from "./domain.js";

const grant = { id: true, salt: true, expiresAt: true } as const;
type Saved = { seq: number; snapshot: Uint8Array };

export class Store {
  readonly db: PrismaClient;
  constructor(connectionString: string) {
    this.db = new PrismaClient({
      adapter: new PrismaPg({
        connectionString,
        max: 12,
        connectionTimeoutMillis: 3000,
        statement_timeout: 5000,
        idle_in_transaction_session_timeout: 6000,
      }),
    });
  }
  async create() {
    return this.db.room.create({
      select: grant,
      data: {
        id: randomUUID(),
        salt: randomBytes(24).toString("hex"),
        snapshot: Uint8Array.from(emptySnapshot()),
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
  }
  async grant(id: string) {
    const row = await this.db.room.findFirst({
      where: { id, expiresAt: { gt: new Date() } },
      select: grant,
    });
    if (!row) throw new Fault(404, "Unknown or expired room");
    return row;
  }
  async snapshot(id: string) {
    const room = await this.db.room.findFirst({
      where: { id, expiresAt: { gt: new Date() } },
      select: { seq: true, snapshot: true },
    });
    if (!room) throw new Fault(404, "Unknown or expired room");
    return { seq: room.seq, update: encode(room.snapshot) };
  }
  async heads(ids: string[]) {
    return this.db.room.findMany({
      where: { id: { in: ids }, expiresAt: { gt: new Date() } },
      select: { id: true, seq: true },
    });
  }
  async append(room: string, update: string) {
    // Redis orders notifications only. Lock the row before reading the merge base
    // so two instances cannot persist different states for the same revision.
    return this.db.$transaction(
      async (tx) => {
        const [row] = await tx.$queryRaw<Saved[]>`SELECT seq,snapshot FROM rooms
        WHERE id=${room}::uuid AND expires_at>now() FOR UPDATE`;
        if (!row) throw new Fault(404, "Unknown or expired room");
        const next = merge(row.snapshot, update);
        if (!next) return null;
        const seq = row.seq + 1;
        await tx.room.update({
          where: { id: room },
          data: { seq, snapshot: Uint8Array.from(next) },
          select: { seq: true },
        });
        return seq;
      },
      { maxWait: 5000, timeout: 6000 },
    );
  }
  async expire() {
    await this.db.$executeRaw`DELETE FROM rooms WHERE id IN (
      SELECT id FROM rooms WHERE expires_at<=NOW() ORDER BY expires_at LIMIT 256 FOR UPDATE SKIP LOCKED
    )`;
  }
}
