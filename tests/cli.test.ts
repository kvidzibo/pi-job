import { join } from "node:path";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import test from "node:test";
import { promisify } from "node:util";
import { cliFile, openCli, parse, sessionDir, type Command } from "../src/cli.ts";

const run = (...argv: string[]) => parse({ argv, cwd: "/", env: {} }, 0);

test("run takes one shell string and an optional time limit", () => {
  assert.deepEqual(run("run", "a && b | c"), { op: "run", command: "a && b | c", description: undefined, minutes: undefined, cwd: "/", env: {} });
  assert.partialDeepStrictEqual(run("run", "--timeout", "90", "npm test"), { command: "npm test", minutes: 90 });
  assert.throws(() => run("run", "curl", "--token", "secret"), { message: "Pass COMMAND as one single-quoted argument." });
  assert.partialDeepStrictEqual(run("run", "--", "-x"), { command: "-x" });
  assert.deepEqual(run("cancel", "#12"), { op: "cancel", id: 12 });
  for (const argv of [[], ["run"], ["run", " "], ["run", "--timeout", "x", "a"], ["run", "--bad", "a"], ["cancel"], ["cancel", "0"], ["wait"]]) {
    assert.throws(() => run(...argv), /Usage:/, argv.join(" "));
  }
  for (const minutes of ["0", "99999999"]) assert.throws(() => run("run", "--timeout", minutes, "a"), /Choose a timeout/);
});

test("a description is required, safe to show and cut to the word limit, unless turned off", () => {
  const env = { API_TOKEN: "s3cret-value" };
  const extra = { argv: ["run", "true"], cwd: "/", env, minutes: 0, description: "s3cret-value" };
  assert.partialDeepStrictEqual(parse(extra, 0), { minutes: undefined, description: undefined });
  const describe = (words: number, ...argv: string[]) => parse({ argv: ["run", ...argv], cwd: "/", env }, words);
  assert.partialDeepStrictEqual(describe(3, "--timeout", "5", "--description", " Check \x1b[8ms3cret-value\n now please ", "make"),
    { command: "make", minutes: 5, description: "Check $API_TOKEN now…" });
  assert.partialDeepStrictEqual(describe(3, "--description", "Check it now", "make"), { description: "Check it now" });
  for (const argv of [["make"], ["--description", " ", "make"], ["--description", "a", "--description", "b", "make"], ["--description", "make"]]) {
    assert.throws(() => describe(3, ...argv), /Usage: pi-job run --description TEXT/, argv.join(" "));
  }
  assert.throws(() => describe(3, "--description", "Check", "it", "make"), { message: "Pass TEXT and COMMAND as separate single-quoted arguments." });
  assert.partialDeepStrictEqual(describe(0, "--description", "Check it", "make"), { command: "make", description: undefined });
});

test("the private CLI passes on its directory and environment, and closes with its session", async t => {
  const dir = sessionDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(statSync(dir).mode & 0o077, 0);
  const commands: Command[] = [];
  const cli = await openCli(dir, "parent.test", () => 0, async command => {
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
  const reopened = await openCli(next, "parent.test", () => 0, async () => "reopened");
  t.after(() => reopened.close());
  cli.close();
  assert.equal(existsSync(join(dir, "ipc")), false);
  assert.equal((await invoke("run", "true")).stdout, "reopened\n");
  reopened.close();
  await assert.rejects(invoke("run", "true"), { code: 1, stderr: /session unavailable/ });
});
