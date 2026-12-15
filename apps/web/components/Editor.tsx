import { useEffect, useRef, useState } from "react";
import {
  Decoration,
  EditorView,
  WidgetType,
  drawSelection,
  highlightActiveLine,
  keymap,
  lineNumbers,
  placeholder,
} from "@codemirror/view";
import {
  Compartment,
  EditorState,
  StateEffect,
  StateField,
} from "@codemirror/state";
import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import { python } from "@codemirror/lang-python";
import { javascript } from "@codemirror/lang-javascript";
import { cpp } from "@codemirror/lang-cpp";
import { oneDark } from "@codemirror/theme-one-dark";
import * as Y from "yjs";
import {
  yCollab,
  ySyncAnnotation,
  yUndoManagerKeymap,
} from "y-codemirror.next";
import type { Language } from "@peer/shared";
import type { Cursor, Replica } from "../lib/sync";
import { limits } from "../lib/api";

const lang = { python, javascript, cpp };
const colors = {
  interviewer: "#b6a5ff",
  candidate: "#b3f9bf",
  viewer: "#ffc178",
};
class Marker extends WidgetType {
  constructor(readonly cursor: Cursor) {
    super();
  }
  eq(other: Marker) {
    return (
      this.cursor.userId === other.cursor.userId &&
      this.cursor.name === other.cursor.name
    );
  }
  toDOM() {
    const marker = document.createElement("span");
    marker.className = "remote-caret";
    marker.style.setProperty("--cursor", colors[this.cursor.role]);
    const label = marker.appendChild(document.createElement("span"));
    label.textContent = this.cursor.name;
    return marker;
  }
}
const show = StateEffect.define<Cursor[]>();
const presence = StateField.define({
  create: () => Decoration.none,
  update(value, tr) {
    for (const effect of tr.effects)
      if (effect.is(show)) {
        const marks = effect.value.flatMap((peer) => {
          const head = Math.min(peer.head, tr.newDoc.length);
          const anchor = Math.min(peer.anchor, tr.newDoc.length);
          const items = [
            Decoration.widget({ widget: new Marker(peer), side: 1 }).range(
              head,
            ),
          ];
          if (head !== anchor)
            items.push(
              Decoration.mark({
                attributes: {
                  style: "background-color:" + colors[peer.role] + "33",
                },
              }).range(Math.min(anchor, head), Math.max(anchor, head)),
            );
          return items;
        });
        return Decoration.set(marks, true);
      }
    return value.map(tr.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});
export default function Editor({
  replica,
  language,
  cursor,
  peers,
  locked,
}: {
  replica: Replica;
  language: Language;
  cursor: { anchor: number; head: number };
  peers: Cursor[];
  locked: boolean;
}) {
  const canvas = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const [syntax] = useState(() => new Compartment());
  const [warning, warn] = useState("");
  useEffect(() => {
    if (!canvas.current) return;
    const undo = new Y.UndoManager(replica.code);
    const cm = new EditorView({
      parent: canvas.current,
      doc: replica.code.toString(),
      extensions: [
        oneDark,
        lineNumbers(),
        drawSelection(),
        highlightActiveLine(),
        presence,
        syntax.of(lang[replica.language]()),
        EditorState.readOnly.of(locked),
        EditorView.editable.of(!locked),
        placeholder(locked ? "Waiting for code…" : "Write your solution here…"),
        EditorView.contentAttributes.of({
          "aria-label": "Shared code",
          spellcheck: "false",
        }),
        EditorState.changeFilter.of((tr) => {
          if (!tr.docChanged || tr.annotation(ySyncAnnotation)) return true;
          const code = tr.newDoc.toString();
          const ok =
            !code.includes("\0") &&
            new TextEncoder().encode(code).length <= limits.code;
          warn(
            ok ? "" : "Code must be ≤ 16 KiB and contain no NUL characters.",
          );
          return ok && !locked;
        }),
        yCollab(replica.code, null, { undoManager: locked ? false : undo }),
        keymap.of(
          locked
            ? []
            : [...yUndoManagerKeymap, indentWithTab, ...defaultKeymap],
        ),
        EditorView.updateListener.of((update) => {
          const selection = update.state.selection.main;
          cursor.anchor = selection.anchor;
          cursor.head = selection.head;
        }),
      ],
    });
    view.current = cm;
    return () => {
      view.current = null;
      cm.destroy();
      undo.destroy();
    };
  }, [replica, cursor, locked, syntax]);
  useEffect(() => {
    view.current?.dispatch({ effects: syntax.reconfigure(lang[language]()) });
  }, [language, syntax]);
  useEffect(() => {
    view.current?.dispatch({ effects: show.of(peers) });
  }, [peers, locked]);
  return (
    <div className="editor">
      <div className="cm-host" ref={canvas} />
      {warning && (
        <p className="warning" role="alert">
          {warning}
        </p>
      )}
    </div>
  );
}
