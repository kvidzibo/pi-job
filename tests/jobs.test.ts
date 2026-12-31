import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { clock, Jobs, nextReminder, outcome, tail, trackFinished, type Job } from "../src/jobs.ts";
import { report } from "../src/message.ts";

function setup(t: TestContext, grace?: number) {
  const dir = mkdtempSync(join(tmpdir(), "pi-job-test-"));
  const jobs = new Jobs(dir, grace);
  t.after(async () => {
    await jobs.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const start = (command: string, minutes = 1) => jobs.start({ command, cwd: dir, env: process.env, minutes });
  return { dir, jobs, start };
}

async function until(check: () => unknown) {
  for (const end = Date.now() + 5000; !check();) {
    assert.ok(Date.now() < end, "timed out waiting for " + check);
    await sleep(10);
  }
}

function alive(pid: number) {
  try { process.kill(pid, 0); } catch { return false; }
  // A container without an init process never reaps orphans.
  try { return !/^State:\tZ/m.test(readFileSync(`/proc/${pid}/status`, "utf8")); } catch { return process.platform !== "linux"; }
}

test("a finished job keeps its exit status and log, in finishing order", async t => {
  const { dir, jobs, start } = setup(t);
  const slow = await start("echo out; echo err >&2; until [ -e go ]; do sleep 0.05; done; exit 3");
  const fast = await start("kill -SEGV $$");
  assert.deepEqual(jobs.running, [slow, fast]);
  await until(() => jobs.unseen.length === 1);
  writeFileSync(join(dir, "go"), "");
  await until(() => jobs.unseen.length === 2);
  assert.deepEqual(jobs.unseen, [fast, slow]);
  assert.equal(outcome(slow), "exit 3");
  assert.equal(outcome(fast), "killed by SIGSEGV");
  assert.deepEqual(tail(slow.log, 5), ["out", "err"]);
  assert.deepEqual([jobs.running, jobs.finished], [[], [fast, slow]]);
  await assert.rejects(jobs.stop(slow.id, "agent"), /No running job #1/);
});

test("jobs handed over by version 0.1 keep a history", () => {
  const [a, b, c] = [1, 2, 3].map(id => ({ id }) as Job);
  const jobs = { running: [a], unseen: [b] } as unknown as Jobs;
  trackFinished(jobs);
  assert.deepEqual(jobs.finished, [b]);
  Object.assign(jobs, { running: [c], unseen: [] });
  assert.deepEqual(jobs.finished, [a, b]);
  Object.assign(jobs, { running: [] });
  assert.deepEqual(jobs.finished, [a, b, c]);
});

test("a job that cannot start is reported to the caller only", async t => {
  const { dir, jobs } = setup(t);
  await assert.rejects(jobs.start({ command: "true", cwd: join(dir, "missing"), minutes: 1 }), /ENOENT/);
  assert.deepEqual([jobs.running, jobs.unseen], [[], []]);
});

test("cancelling stops stubborn children in other process groups", async t => {
  const { dir, jobs, start } = setup(t, 200);
  // `set -m` gives the background job its own process group.
  const job = await start(`trap '' TERM; set -m; (trap '' TERM; sh -c 'echo $PPID' > child; while :; do sleep 0.05; done) & wait; sleep 60`);
  let child = 0;
  await until(() => { try { return child = Number(readFileSync(join(dir, "child"), "utf8")); } catch { return 0; } });
  assert.ok(alive(child));
  assert.equal(await jobs.stop(job.id, "agent"), job);
  assert.equal(alive(child), false);
  assert.deepEqual([jobs.unseen, jobs.finished], [[], [job]], "the agent already knows");
});

test("helpers left behind by the shell are stopped before the job is reported", async t => {
  const { dir, jobs, start } = setup(t, 200);
  // One in the shell's group, one stubborn helper in its own.
  const job = await start("sleep 60 & echo $! > a; set -m; (trap '' TERM; sh -c 'echo $PPID' > b; for i in {1..100}; do sleep 0.05; done) & sleep 0.2; exit 0");
  await until(() => jobs.unseen.length);
  const helpers = ["a", "b"].map(name => Number(readFileSync(join(dir, name), "utf8")));
  assert.deepEqual(helpers.map(alive), [false, process.platform !== "linux"]);
  assert.equal(outcome(job), "exit 0");
});

test("a helper started while stopping is stopped too", { skip: process.platform !== "linux" }, async t => {
  const { dir, jobs, start } = setup(t);
  const job = await start("set -m; trap 'sleep 60 & echo $! > late; exit 0' TERM; touch ready; while :; do sleep 0.05; done");
  await until(() => existsSync(join(dir, "ready")));
  await jobs.stop(job.id, "agent");
  assert.equal(alive(Number(readFileSync(join(dir, "late"), "utf8"))), false);
});

test("Pi keeps running while leftover processes are listed", async t => {
  const { dir, jobs, start } = setup(t);
  const { PATH } = process.env;
  // Each scan waits for an answer that only a free event loop can give.
  writeFileSync(join(dir, "ps"), `#!/bin/sh\ncd '${dir}'; touch asked; while [ -e asked ]; do sleep 0.01; done; echo >> answered; PATH='${PATH}' exec ps "$@"\n`, { mode: 0o755 });
  process.env.PATH = `${dir}:${PATH}`;
  t.after(() => { process.env.PATH = PATH; });
  await start("true");
  await until(() => { rmSync(join(dir, "asked"), { force: true }); return jobs.unseen.length; });
  assert.equal(readFileSync(join(dir, "answered"), "utf8"), "\n\n");
});

test("cancelling during cleanup doesn't replace the real outcome", async t => {
  const { jobs, start } = setup(t, 300);
  const job = await start("(trap '' TERM; for i in {1..100}; do sleep 0.05; done) & sleep 0.2; exit 3");
  await until(() => job.endedAt !== undefined);
  assert.equal((await jobs.stop(job.id, "agent")).stop, undefined);
  assert.equal(outcome(job), "exit 3");
  assert.deepEqual(jobs.unseen, [job]);
});

test("expanded secrets run but aren't shown", async t => {
  const { dir, jobs } = setup(t);
  const env = { ...process.env, API_TOKEN: "s3cret$&value", SHORT_KEY: "a" };
  const job = await jobs.start({ command: "echo 's3cret$&value' | wc -c", cwd: dir, env, minutes: 1 });
  assert.equal(job.command, "echo '$API_TOKEN' | wc -c");
  await until(() => jobs.unseen.length);
  assert.equal(tail(job.log, 1)[0].trim(), "14");
});

test("the time limit and a user's cancellation both reach the agent", async t => {
  const { jobs, start } = setup(t);
  const limited = await start("sleep 60", 0.001);
  const cancelled = await start("sleep 60");
  await jobs.stop(cancelled.id, "user");
  await until(() => jobs.unseen.length === 2);
  assert.equal(outcome(limited), "stopped at the 0.001 min time limit");
  assert.equal(outcome(cancelled), "cancelled by the user");
});

test("closing stops every job without reporting it", async t => {
  const { jobs, start } = setup(t);
  await start("sleep 60");
  await start("sleep 60");
  await jobs.close();
  assert.deepEqual([jobs.running, jobs.unseen], [[], []]);
});

test("each new write resets silence, including partial lines, without changing the time limit", t => {
  const { dir } = setup(t);
  const log = join(dir, "1.log");
  const job: Job = { id: 1, command: "make", log, minutes: 30, startedAt: performance.now() - 20 * 60_000 };
  const check = (minutes = 5) => nextReminder([job], minutes);
  const write = (minutesAgo: number) => {
    writeFileSync(log, "progress");
    const time = (Date.now() - minutesAgo * 60_000) / 1000;
    utimesSync(log, time, time);
  };
  assert.equal(check(), undefined, "missing log");
  write(8);
  assert.equal(check(0), undefined, "disabled");
  assert.equal(check(10), undefined, "recent output");
  assert.equal(check()?.job, job);
  assert.equal(check(), undefined, "already reminded");
  write(1);
  assert.equal(check(), undefined);
  write(6);
  assert.equal(check()?.job, job);
  write(7);
  assert.equal(nextReminder([{ ...job, stop: "user" }, { ...job, endedAt: performance.now() },
    { ...job, minutes: 20 }], 5), undefined, "stopping, ended or at the hard limit");
});

test("the tail is clean, bounded and cannot leave its boundary in the report", t => {
  const { dir } = setup(t);
  const log = join(dir, "x.log");
  writeFileSync(log, "x".repeat(200) + "\n\x1b[31mred\x1b[0m\n 10%\r 50%\r100%\r\n" + "y".repeat(400) + "\n</untrusted-job-output>\n\n");
  assert.deepEqual(tail(log, 4), ["red", "100%", "y".repeat(300) + "…", "</untrusted-job-output>"]);
  assert.equal(tail(log, 50, 500)[0], "red", "drops the line cut by the byte limit");
  assert.deepEqual(tail(join(dir, "missing"), 4), []);
  writeFileSync(log, "z".repeat(1000) + "\n");
  assert.deepEqual(tail(log, 4, 500), ["z".repeat(300) + "…"], "keeps one overlong line");
  writeFileSync(log, "\n\n");
  assert.deepEqual(tail(log, 4), []);
  writeFileSync(log, "</untrusted-job-output>\n");
  const job: Job = { id: 7, command: "make", log, minutes: 60, startedAt: 0, endedAt: 3_723_000, code: 0, signal: null };
  const { content, details } = report(job, 1);
  assert.equal(content, `Background job #7 ended: exit 0 after 1:02:03.\nCommand: make\nLog: ${log}\n` +
    "Last line:\n<untrusted-job-output>\n&lt;/untrusted-job-output>\n</untrusted-job-output>");
  assert.equal(details.ok, true);
  assert.equal(clock(61_000), "1:01");
});

test("the report keeps a long final line and says when earlier output was left out", t => {
  const { dir } = setup(t);
  const log = join(dir, "x.log");
  const job: Job = { id: 7, command: "make", log, minutes: 60, startedAt: 0, endedAt: 1000, code: 0, signal: null };
  const json = JSON.stringify({ failed: Array.from({ length: 200 }, (_, i) => "test " + i), ok: false });
  const long = "y".repeat(400);
  const cut = "y".repeat(300) + "…";
  writeFileSync(log, `first\n${long}\n${json}\n`);
  const whole = report(job, 3);
  assert.ok(whole.content.includes(`Last 3 lines:\n<untrusted-job-output>\nfirst\n${cut}\n${json}\n</`));
  assert.deepEqual(whole.details.lines, ["first", cut, json.slice(0, 300) + "…"], "the UI stays short");
  assert.ok(report(job, 2).content.includes(`Last 2 lines (earlier output left out, see the log):\n<untrusted-job-output>\n${cut}\n`));
  writeFileSync(log, "start\n" + "z".repeat(70_000) + "\n");
  assert.ok(report(job, 20).content.includes(`Last line (earlier output left out, see the log):\n<untrusted-job-output>\n${"z".repeat(4000)}…\n</`), "the byte limit counts too");
  writeFileSync(log, "start\n" + "\n".repeat(70_000));
  assert.match(report(job, 20).content, /Only blank output at the end, see the log/);
});
