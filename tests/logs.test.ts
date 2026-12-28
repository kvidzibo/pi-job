import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, lutimesSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createLogDir, deleteOldLogs, linkSocket } from "../src/logs.ts";

test("only log folders older than 14 days are deleted, never those of a running session", async t => {
  const home = mkdtempSync(join(tmpdir(), "pi-job-logs-"));
  const previous = process.env.HOME;
  process.env.HOME = home;
  const server = createServer().listen(join(home, "live"));
  t.after(() => {
    server.close();
    if (previous === undefined) delete process.env.HOME; else process.env.HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });
  await once(server, "listening");
  function folder(id: string, socket: string, days: number, logDays = days) {
    const dir = createLogDir(id);
    linkSocket(dir, join(home, socket));
    writeFileSync(join(dir, "1.log"), "output");
    const age = (path: string, days: number) => { const time = Date.now() / 1000 - days * 86400; lutimesSync(path, time, time); };
    for (const name of readdirSync(dir)) age(join(dir, name), name === "1.log" ? logDays : days);
    age(dir, days);
    return dir;
  }
  const kept = [
    folder("recent", "gone", 13),
    folder("running", "live", 30),
    folder("running", "gone", 40), // From before the session was resumed.
    folder("still-written", "gone", 30, 1),
  ];
  const old = folder("old", "gone", 15);
  assert.equal(statSync(old).mode & 0o077, 0);
  await deleteOldLogs();
  assert.deepEqual(kept.map(dir => existsSync(dir)), [true, true, true, true]);
  assert.equal(existsSync(old), false);
});
