import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, Pencil, Square, Type, Undo2 } from "lucide-react";
import * as Y from "yjs";
import { type Stroke, stroke, point, draw, palette } from "../lib/board";
import { limits } from "../lib/api";

const tools = { pen: Pencil, box: Square, arrow: ArrowUpRight, label: Type };
export default function Board({
  strokes,
  locked,
}: {
  strokes: Y.Array<Stroke>;
  locked: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const draft = useRef<Stroke | null>(null);
  const undo = useRef<Y.UndoManager | null>(null);
  const [count, setCount] = useState(strokes.length);
  const [tool, pick] = useState<Stroke["tool"]>("pen");
  const [color, ink] = useState<string>(palette[0]);
  const [text, label] = useState("");
  const [canUndo, enableUndo] = useState(false);
  const paint = useCallback(() => {
    const el = canvas.current,
      ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    ctx.setTransform(el.width / 1000, 0, 0, el.height / 625, 0, 0);
    ctx.clearRect(0, 0, 1000, 625);
    for (const item of strokes.toArray()) {
      const parsed = stroke.safeParse(item);
      if (parsed.success) draw(ctx, parsed.data);
    }
    if (draft.current) draw(ctx, draft.current);
  }, [strokes]);
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const manager = new Y.UndoManager(strokes, { captureTimeout: 0 });
    undo.current = manager;
    const changed = () => {
      paint();
      setCount(strokes.length);
    };
    const track = () => enableUndo(manager.canUndo());
    manager.on("stack-item-added", track);
    manager.on("stack-item-popped", track);
    const resize = new ResizeObserver(() => {
      const ratio = Math.min(2, window.devicePixelRatio);
      el.width = Math.max(1, Math.round(el.clientWidth * ratio));
      el.height = Math.max(1, Math.round(el.clientHeight * ratio));
      paint();
    });
    resize.observe(el);
    strokes.observe(changed);
    return () => {
      resize.disconnect();
      strokes.unobserve(changed);
      manager.destroy();
      undo.current = null;
    };
  }, [strokes, paint]);
  function finish() {
    const s = draft.current;
    draft.current = null;
    if (!locked && strokes.length < limits.strokes && s) strokes.push([s]);
    paint();
  }
  const full = count >= limits.strokes;
  return (
    <div className="board">
      <div className="tools flex items-center gap-2 flex-wrap">
        {!locked && (
          <>
            {(Object.keys(tools) as Array<keyof typeof tools>).map((name) => {
              const Icon = tools[name];
              return (
                <button
                  className="icon"
                  key={name}
                  aria-label={name}
                  title={name}
                  aria-pressed={tool === name}
                  onClick={() => pick(name)}
                >
                  <Icon size={17} />
                </button>
              );
            })}
            <span className="divider" />
            {palette.map((c) => (
              <button
                key={c}
                type="button"
                aria-label={"Ink " + c}
                className="ink"
                style={{ background: c }}
                aria-pressed={color === c}
                onClick={() => ink(c)}
              />
            ))}
            <button
              className="icon"
              aria-label="Undo my stroke"
              title="Undo my stroke"
              disabled={!canUndo}
              onClick={() => undo.current?.undo()}
            >
              <Undo2 size={16} />
            </button>
            {tool === "label" && (
              <input
                aria-label="Label text"
                maxLength={128}
                value={text}
                placeholder="Type, then click to place"
                onChange={(e) => label(e.target.value)}
              />
            )}
          </>
        )}
        <small className="ml-auto">
          {full ? "Board full" : count + " / " + limits.strokes + " strokes"}
        </small>
      </div>
      <div className="surface">
        <canvas
          ref={canvas}
          aria-label="Shared system design whiteboard"
          width={1000}
          height={625}
          onPointerDown={(e) => {
            if (
              locked ||
              full ||
              !e.isPrimary ||
              e.button !== 0 ||
              (tool === "label" && !text.trim())
            )
              return;
            e.currentTarget.setPointerCapture(e.pointerId);
            const points = [
              point(
                e.clientX,
                e.clientY,
                e.currentTarget.getBoundingClientRect(),
              ),
            ];
            draft.current = {
              tool,
              color,
              points,
              ...(tool === "label" ? { text } : {}),
            };
            if (tool === "label") finish();
          }}
          onPointerMove={(e) => {
            const s = draft.current;
            if (!s || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
            const p = point(
              e.clientX,
              e.clientY,
              e.currentTarget.getBoundingClientRect(),
            );
            if (s.tool === "pen") {
              // Continue long lines as separate bounded Yjs records.
              if (s.points.length >= 360) {
                const last = s.points.at(-1);
                finish();
                if (last && strokes.length < limits.strokes)
                  draft.current = {
                    tool: "pen",
                    color: s.color,
                    points: [last, p],
                  };
              } else s.points.push(p);
            } else s.points[1] = p;
            paint();
          }}
          onPointerUp={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) finish();
          }}
          onPointerCancel={() => {
            draft.current = null;
            paint();
          }}
        />
      </div>
    </div>
  );
}
