import { z } from "zod";
export const palette = [
  "#b3f9bf",
  "#b6a5ff",
  "#61d4fa",
  "#ffc178",
  "#fc91b9",
] as const;
export const stroke = z.object({
  tool: z.enum(["pen", "box", "arrow", "label"]),
  points: z
    .array(z.tuple([z.number().min(0).max(1000), z.number().min(0).max(625)]))
    .min(1)
    .max(360),
  color: z.string().regex(/^#[a-f0-9]{6}$/i),
  text: z.string().max(128).optional(),
});
export type Stroke = z.infer<typeof stroke>;
export type Point = Stroke["points"][number];
export function point(
  x: number,
  y: number,
  box: Pick<DOMRect, "left" | "top" | "width" | "height">,
): Point {
  const round = (value: number, max: number) =>
    Math.round(Math.max(0, Math.min(value, max)));
  return [
    round(((x - box.left) * 1000) / Math.max(1, box.width), 1000),
    round(((y - box.top) * 625) / Math.max(1, box.height), 625),
  ];
}
export function draw(ctx: CanvasRenderingContext2D, s: Stroke) {
  const start = s.points[0],
    end = s.points.at(-1);
  if (!start || !end) return;
  const [x, y] = start,
    [u, v] = end;
  ctx.fillStyle = ctx.strokeStyle = s.color;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.lineWidth = 3;
  if (s.tool === "label") {
    ctx.font = "500 22px system-ui";
    ctx.fillText(s.text ?? "", x, y);
    return;
  }
  ctx.beginPath();
  ctx.moveTo(x, y);
  if (s.tool === "box") ctx.rect(x, y, u - x, v - y);
  else if (s.tool === "arrow") {
    const angle = Math.atan2(v - y, u - x);
    ctx.lineTo(u, v);
    for (const offset of [-0.46, 0.46]) {
      ctx.moveTo(u, v);
      ctx.lineTo(
        u - 16 * Math.cos(angle + offset),
        v - 16 * Math.sin(angle + offset),
      );
    }
  } else {
    if (s.points.length < 2) ctx.lineTo(x + 0.1, y + 0.1);
    for (const p of s.points) ctx.lineTo(...p);
  }
  ctx.stroke();
}
