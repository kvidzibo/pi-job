import { join } from "node:path";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import test from "node:test";
import { promisify } from "node:util";
import { cliFile, openCli, parse, sessionDir, type Command } from "../src/cli.ts";

const run = (...argv: string[]) => parse({ argv, cwd: "/", env: {} });

test("run takes one shell string and an optional time limit", () => {
  assert.deepEqual(run("run", "a && b | c"), { op: "run", command: "a && b | c", minutes: undefined, cwd: "/", env: {} });
  assert.partialDeepStrictEqual(run("run", "--timeout", "90", "npm test"), { command: "npm test", minutes: 90 });
  assert.throws(() => run("run", "curl", "--token", "secret"), { message: "Pass COMMAND as one single-quoted argument." });
  assert.partialDeepStrictEqual(run("run", "--", "-x"), { command: "-x" });
  assert.deepEqual(run("cancel", "#12"), { op: "cancel", id: 12 });
  for (const argv of [[], ["run"], ["run", " "], ["run", "--timeout", "x", "a"], ["run", "--bad", "a"], ["cancel"], ["cancel", "0"], ["wait"]]) {
    assert.throws(() => run(...argv), /Usage:/, argv.join(" "));
  }
  for (const minutes of ["0", "99999999"]) assert.throws(() => run("run", "--timeout", minutes, "a"), /Choose a timeout/);
});

test("the private CLI passes on its directory and environment, and closes with its session", async t => {
  const dir = sessionDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(statSync(dir).mode & 0o077, 0);
  const commands: Command[] = [];
  const cli = await openCli(dir, "parent.test", async command => {
    commands.push(command);
    if (command.op === "cancel") throw new Error("No running job.");
    return "started";
  });
  const cwd = realpathSync(tmpdir());
  const invoke = (...args: string[]) => promisify(execFile)(process.execPath, [cliFile, ...args],
    { cwd, env: { ...process.env, PI_SESSION_ID: "parent.test", FIXTURE: "é\n1" }, timeout: 5000 });
  assert.equal((await invoke("run", "echo 'hi'\n")).stdout, "started\n");
  const [command] = commands;
  assert.ok(command.op === "run");
  assert.deepEqual([command.command, command.cwd, command.env.FIXTURE], ["echo 'hi'\n", cwd, "é\n1"]);
  await assert.rejects(invoke("cancel", "4"), { code: 1, stderr: "No running job.\n" });
  // A late close of the old session must not disconnect its successor.
  const next = sessionDir();
  t.after(() => rmSync(next, { recursive: true, force: true }));
  const reopened = await openCli(next, "parent.test", async () => "reopened");
  t.after(() => reopened.close());
  cli.close();
  assert.equal(existsSync(join(dir, "ipc")), false);
  assert.equal((await invoke("run", "true")).stdout, "reopened\n");
  reopened.close();
  await assert.rejects(invoke("run", "true"), { code: 1, stderr: /session unavailable/ });
});
