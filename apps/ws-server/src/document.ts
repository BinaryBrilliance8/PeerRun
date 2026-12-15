import * as Y from "yjs";
import { z } from "zod";
import { languageSchema } from "@peer/shared";
import { Fault } from "./domain.js";

export const SNAPSHOT_MAX = 360 * 1024;
const PATCH_MAX = 192 * 1024;
const stroke = z.strictObject({
  tool: z.enum(["pen", "box", "arrow", "label"]),
  points: z
    .array(z.tuple([z.number().min(0).max(1000), z.number().min(0).max(625)]))
    .min(1)
    .max(360),
  color: z.string().regex(/^#[a-f0-9]{6}$/i),
  text: z.string().max(128).optional(),
});
const strokes = z.array(stroke).max(256);
const settings = z.strictObject({ language: languageSchema.optional() });
const plainText = z.array(z.strictObject({ insert: z.string() }));
export const encode = (bytes: Uint8Array) =>
  Buffer.from(bytes).toString("base64");
export const emptySnapshot = () => Y.encodeStateAsUpdate(new Y.Doc());

export function merge(snapshot: Uint8Array, update: string): Uint8Array | null {
  const delta = Buffer.from(update, "base64");
  if (delta.byteLength > PATCH_MAX || encode(delta) !== update)
    throw new Fault(413, "Invalid update size");
  const doc = new Y.Doc();
  try {
    const code = doc.getText("code"),
      board = doc.getArray("strokes"),
      options = doc.getMap("settings");
    Y.applyUpdate(doc, snapshot);
    let changed = false;
    doc.on("update", () => {
      changed = true;
    });
    Y.applyUpdate(doc, delta);
    // A full snapshot must contain every causal predecessor. Never acknowledge a dangling update.
    if (doc.store.pendingStructs || doc.store.pendingDs)
      throw new Fault(409, "Missing updates");
    if (!changed) return null;
    if (
      doc.share.size !== 3 ||
      code.length > 16384 ||
      Buffer.byteLength(code.toString()) > 16384 ||
      code.toString().includes("\0") ||
      !plainText.safeParse(code.toDelta()).success ||
      !strokes.safeParse(board.toArray()).success ||
      !settings.safeParse(options.toJSON()).success
    )
      throw new Fault(413, "Invalid document shape or size");
    const packed = Y.encodeStateAsUpdate(doc);
    if (packed.byteLength > SNAPSHOT_MAX) throw new Fault(413, "Document full");
    return packed;
  } catch (error) {
    if (error instanceof Fault) throw error;
    throw new Fault(400, "Malformed Yjs update");
  } finally {
    doc.destroy();
  }
}
