import test from "node:test";
import assert from "node:assert/strict";
import { demux, spec, inspected } from "../src/engine.js";
test("runner cannot alter its command or request privileged mounts through source", () => {
  const s = spec("sha256:" + "a".repeat(64), "python", "arbitrary input");
  assert.deepEqual(s.Cmd, ["python"]);
  const info = {
    ...s,
    Config: { User: s.User },
    Mounts: [],
    State: { ExitCode: 0, OOMKilled: false, Running: false },
  };
  assert.ok(inspected.safeParse(info).success);
  for (const override of [
    { Privileged: true },
    { NetworkMode: "bridge" },
    { ReadonlyRootfs: false },
    { PidsLimit: 0 },
    { Memory: 0 },
    { CapDrop: [] },
  ]) {
    assert.equal(
      inspected.safeParse({
        ...info,
        HostConfig: { ...s.HostConfig, ...override },
      }).success,
      false,
    );
  }
  assert.equal(
    inspected.safeParse({ ...info, Mounts: [{ Type: "bind" }] }).success,
    false,
  );
});
test("demux clips byte counts and rejoins split UTF-8 across frames", () => {
  function frame(id: number, b: Buffer) {
    const prefix = Buffer.alloc(8);
    prefix[0] = id;
    prefix.writeUInt32BE(b.length, 4);
    return Buffer.concat([prefix, b]);
  }
  const s = Buffer.from("🐍");
  const bytes = Buffer.concat([
    frame(1, s.subarray(0, 1)),
    frame(2, Buffer.from("warn")),
    frame(1, s.subarray(1)),
  ]);
  assert.deepEqual(demux({ bytes, limited: false }), {
    stdout: "🐍",
    stderr: "warn",
    truncated: false,
  });
  assert.equal(
    demux({ bytes: frame(1, Buffer.alloc(40000)), limited: false }).truncated,
    true,
  );
});
