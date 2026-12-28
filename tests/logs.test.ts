import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { closeLogs, deleteOldLogs, openLogs } from "../src/logs.ts";

test("only log folders unused for 14 days are deleted, never those of a running session", t => {
  const home = mkdtempSync(join(tmpdir(), "pi-job-logs-"));
  const previous = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.HOME; else process.env.HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });
  function folder(name: string, { days, logDays = days, pid }: { days: number; logDays?: number; pid?: number }) {
    const dir = openLogs(name);
    writeFileSync(join(dir, "1.log"), "output");
    if (pid !== process.pid) closeLogs(dir);
    if (pid && pid !== process.pid) writeFileSync(join(dir, pid + ".pid"), "");
    const age = (path: string, days: number) => { const time = Date.now() / 1000 - days * 86400; utimesSync(path, time, time); };
    for (const name of readdirSync(dir)) age(join(dir, name), name.endsWith(".log") ? logDays : days);
    age(dir, days);
    return dir;
  }
  const dead = spawnSync("true").pid;
  const kept = [
    folder("recent", { days: 13 }),
    folder("running", { days: 30, pid: process.pid }),
    folder("still-written", { days: 30, logDays: 1, pid: dead }),
  ];
  const deleted = [folder("old", { days: 15 }), folder("crashed", { days: 15, pid: dead })];
  assert.equal(statSync(kept[0]).mode & 0o077, 0);
  deleteOldLogs();
  assert.deepEqual(kept.map(existsSync), [true, true, true]);
  assert.deepEqual(deleted.map(existsSync), [false, false]);

  const unused = openLogs("unused");
  closeLogs(unused);
  assert.equal(existsSync(unused), false, "a session without jobs leaves nothing behind");
});
