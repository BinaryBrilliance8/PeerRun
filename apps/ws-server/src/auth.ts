import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { parse as parseCookies, serialize } from "cookie";
import { jwtVerify, SignJWT } from "jose";
import type { Role } from "@peer/shared";
import { Fault, principalSchema, type Principal } from "./domain.js";

export type Grant = { id: string; salt: string; expiresAt: Date };
type Guest = "candidate" | "viewer";
const guests: Guest[] = ["candidate", "viewer"];
const issuer = "peerrun";
const audience = "room-session";

export class Authority {
  private signature: Buffer;
  private invite: Buffer;
  constructor(
    secret: string,
    private readonly secure: boolean,
  ) {
    const derive = (use: string) =>
      createHmac("sha256", secret)
        .update("PeerRun/v1/" + use)
        .digest();
    this.signature = derive("session");
    this.invite = derive("invite");
  }
  // The stored salt is sufficient to regenerate share links for the owner.
  // A database-only leak cannot derive these capabilities.
  private capability(room: Grant, role: Guest) {
    return createHmac("sha256", this.invite)
      .update(
        JSON.stringify([room.id, room.salt, role, room.expiresAt.getTime()]),
      )
      .digest("base64url");
  }
  links(room: Grant) {
    return {
      candidate: this.capability(room, "candidate"),
      viewer: this.capability(room, "viewer"),
    };
  }
  redeem(room: Grant, token: string): Guest {
    const actual = Buffer.from(token);
    for (const role of guests) {
      const expected = Buffer.from(this.capability(room, role));
      if (
        actual.length === expected.length &&
        timingSafeEqual(actual, expected) &&
        room.expiresAt.getTime() > Date.now()
      )
        return role;
    }
    throw new Fault(403, "Invalid or expired invitation");
  }
  private key(id: string) {
    return (this.secure ? "__Host-" : "") + "pr_" + id;
  }
  async issue(room: Grant, name: string, role: Role) {
    const principal = principalSchema.parse({
      userId: randomUUID(),
      name,
      role,
      roomId: room.id,
      exp: Math.floor(room.expiresAt.getTime() / 1000),
    });
    const token = await new SignJWT({ ...principal })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuer(issuer)
      .setAudience(audience)
      .setIssuedAt()
      .sign(this.signature);
    const cookie = serialize(this.key(room.id), token, {
      secure: this.secure,
      httpOnly: true,
      path: "/",
      sameSite: "lax",
      expires: room.expiresAt,
    });
    return { principal, cookie };
  }
  async authenticate(
    raw: string | undefined,
    room: string,
  ): Promise<Principal> {
    const token = parseCookies(raw ?? "")[this.key(room)];
    if (token) {
      try {
        const { payload } = await jwtVerify(token, this.signature, {
          issuer,
          audience,
          algorithms: ["HS256"],
          typ: "JWT",
        });
        const principal = principalSchema.parse(payload);
        if (principal.roomId === room) return principal;
      } catch {
        /* all failures return one uniform challenge */
      }
    }
    throw new Fault(401, "Room invitation required");
  }
}
