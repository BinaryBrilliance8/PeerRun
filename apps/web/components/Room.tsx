import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import {
  Check,
  Code2,
  Columns2,
  Copy,
  FileCode2,
  LogOut,
  PenTool,
  Play,
  Sparkles,
  Terminal,
  UserPlus,
  X,
} from "lucide-react";
import { languageSchema, type JobResult, type Session } from "@peer/shared";
import {
  execute,
  filenames,
  hint,
  languages,
  message,
  roomUrl,
} from "../lib/api";
import { useChannel } from "../lib/channel";
import { Brand } from "./Brand";
import Board from "./Board";

const Editor = dynamic(() => import("./Editor"), {
  ssr: false,
  loading: () => <p className="loading">Loading editor…</p>,
});
const modes = { Code: Code2, Split: Columns2, Board: PenTool };

function Invite({
  id,
  links,
}: {
  id: string;
  links: NonNullable<Session["invites"]>;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [copied, mark] = useState("");
  return (
    <>
      <button
        className="button secondary"
        onClick={() => modal.current?.showModal()}
      >
        <UserPlus size={16} />
        Invite
      </button>
      <dialog className="invite" ref={modal}>
        <div className="bar">
          <h2>Invite to room</h2>
          <button
            className="icon"
            aria-label="Close invites"
            onClick={() => modal.current?.close()}
          >
            <X size={18} />
          </button>
        </div>
        <p>Anyone with a link receives its role. Share privately.</p>
        {(["candidate", "viewer"] as const).map((role) => {
          const url = roomUrl(window.location.origin, id, links[role]);
          return (
            <section key={role}>
              <strong>{role === "candidate" ? "Candidate" : "Viewer"}</strong>
              <small>
                {role === "candidate"
                  ? "Can edit, draw and run code."
                  : "Can follow the room without editing."}
              </small>
              <div className="flex gap-2">
                <input
                  aria-label={role + " invite URL"}
                  value={url}
                  readOnly
                  onFocus={(e) => e.currentTarget.select()}
                />
                <button
                  className="button secondary"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(url);
                      mark(role);
                    } catch {
                      mark("manual");
                    }
                  }}
                >
                  {copied === role ? (
                    <>
                      <Check size={15} />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy size={15} />
                      Copy
                    </>
                  )}
                </button>
              </div>
            </section>
          );
        })}
        {copied === "manual" && (
          <small>Select the link and copy it manually.</small>
        )}
      </dialog>
    </>
  );
}
type Result = Extract<JobResult, { status: "done" }>;
export default function Room({
  session,
  leave,
}: {
  session: Session;
  leave: () => void;
}) {
  const { replica, summary, status, failure, peers, cursor } =
    useChannel(session);
  const { language, seq, pending } = summary;
  const locked = session.role === "viewer" || !!failure;
  const [mode, view] = useState<keyof typeof modes>("Code");
  const [tab, panel] = useState<"Output" | "Hint">("Output");
  const [result, show] = useState<Result | null>(null);
  const [tip, suggest] = useState("");
  const [error, warn] = useState("");
  const [busy, working] = useState("");
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const available = !locked && !busy && status === "Live";
  async function request(action: "Output" | "Hint") {
    if (!available) return;
    const code = replica.code.toString();
    panel(action);
    if (!code.trim()) {
      warn("Write some code first.");
      return;
    }
    warn("");
    working(action);
    const controller = new AbortController();
    abort.current = controller;
    try {
      if (action === "Output") {
        show(null);
        show(await execute(session.roomId, language, code, controller.signal));
      } else {
        suggest("");
        suggest(
          (await hint(session.roomId, language, code, controller.signal)).hint,
        );
      }
    } catch (e) {
      if (!controller.signal.aborted) warn(message(e));
    } finally {
      if (!controller.signal.aborted) working("");
    }
  }
  return (
    <main className="workspace">
      <header className="bar">
        <div className="group">
          <Brand />
          <span className="room-id">Room {session.roomId.slice(0, 8)}</span>
          <span className={"connection " + status} role="status">
            {status === "Live" && pending ? "Saving…" : status}
          </span>
        </div>
        <div className="group">
          <div className="faces">
            {peers.slice(0, 4).map((peer) => (
              <span
                key={peer.userId}
                className={peer.role}
                title={peer.name + " · " + peer.role}
              >
                {Array.from(peer.name)[0]?.toUpperCase()}
              </span>
            ))}
            {peers.length > 4 && <span>+{peers.length - 4}</span>}
            <span className={session.role} title={session.name + " · You"}>
              {Array.from(session.name)[0]?.toUpperCase()}
            </span>
          </div>
          <span className="role">{session.role}</span>
          {session.invites && (
            <Invite id={session.roomId} links={session.invites} />
          )}
          <button
            className="icon"
            aria-label="Leave room"
            title="Leave room"
            onClick={() => {
              if (!pending || confirm("Discard unsynced edits and leave?"))
                leave();
            }}
          >
            <LogOut size={17} />
          </button>
        </div>
      </header>
      {failure && (
        <p className="warning" role="alert">
          {failure}
        </p>
      )}
      {status === "Reconnecting" && (
        <p role="status" className="warning">
          Offline. Keep this tab open while edits reconnect.
        </p>
      )}
      <div className="toolbar bar">
        <nav className="tabs" aria-label="Workspace">
          {(Object.keys(modes) as Array<keyof typeof modes>).map((label) => {
            const Icon = modes[label];
            return (
              <button
                key={label}
                aria-pressed={mode === label}
                onClick={() => view(label)}
              >
                <Icon size={15} />
                {label}
              </button>
            );
          })}
        </nav>
        <div className="group">
          <select
            aria-label="Language"
            value={language}
            disabled={locked || seq < 0}
            onChange={(event) =>
              replica.settings.set(
                "language",
                languageSchema.parse(event.target.value),
              )
            }
          >
            {Object.entries(languages).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
          {session.role !== "viewer" && (
            <button
              className="button run"
              onClick={() => void request("Output")}
              disabled={!available}
            >
              <Play size={14} fill="currentColor" />
              {busy === "Output" ? "Running…" : "Run code"}
            </button>
          )}
        </div>
      </div>
      {seq < 0 ? (
        <p className="loading">
          {failure ? "Unable to open room." : "Opening room…"}
        </p>
      ) : (
        <div className={"panes " + mode.toLowerCase()}>
          <section className="pad" hidden={mode === "Board"}>
            <div className="file bar">
              <span>
                <FileCode2 size={15} />
                {filenames[language]}
              </span>
              <small>{locked ? "Read only" : "Shared editor"}</small>
            </div>
            <Editor
              replica={replica}
              cursor={cursor}
              language={language}
              peers={peers}
              locked={locked}
            />
          </section>
          <section className="canvas-pane" hidden={mode === "Code"}>
            <Board strokes={replica.strokes} locked={locked} />
          </section>
        </div>
      )}
      <section className="console">
        <div className="console-header bar">
          <nav className="tabs" aria-label="Console">
            <button
              aria-pressed={tab === "Output"}
              onClick={() => panel("Output")}
            >
              <Terminal size={15} />
              Output
            </button>
            <button aria-pressed={tab === "Hint"} onClick={() => panel("Hint")}>
              <Sparkles size={15} />
              AI hint
            </button>
          </nav>
          {tab === "Output" && result && (
            <small>
              Exit {result.exitCode} · {Math.round(result.elapsedMs)} ms
            </small>
          )}
          {tab === "Hint" && session.hints && !locked && (
            <button
              className="button secondary"
              disabled={!available}
              onClick={() => void request("Hint")}
            >
              Request hint
            </button>
          )}
        </div>
        <div className="transcript" aria-live="polite">
          {error && (
            <p className="danger" role="alert">
              {error}
            </p>
          )}
          {busy === tab ? (
            <p>
              {tab === "Output"
                ? "Waiting for the executor…"
                : "Requesting a hint…"}
            </p>
          ) : tab === "Output" ? (
            result ? (
              <>
                {result.timedOut && (
                  <p className="danger">Run exceeded the time limit.</p>
                )}
                {result.oom && (
                  <p className="danger">Run exceeded the memory limit.</p>
                )}
                <pre>
                  {result.stdout || (!result.stderr ? "No output." : "")}
                </pre>
                <pre className="danger">{result.stderr}</pre>
                {result.truncated && <p>Output truncated.</p>}
              </>
            ) : (
              <p>
                {session.role === "viewer"
                  ? "Viewing the shared code and board. Execution results are private to the runner."
                  : "Run your solution to see its output here."}
              </p>
            )
          ) : (
            <p>
              {!session.hints
                ? "AI hints are disabled for this deployment."
                : locked
                  ? "Hints are unavailable in read-only mode."
                  : tip ||
                    "Requesting a hint sends the current code to the configured AI provider."}
            </p>
          )}
        </div>
      </section>
      <footer className="bar">
        <span>
          {seq < 0
            ? "Waiting for snapshot"
            : "Revision " + seq + " · " + summary.host}
        </span>
        <span>{peers.length + 1} in room</span>
      </footer>
    </main>
  );
}
