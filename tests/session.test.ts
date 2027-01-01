import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import piJob from "../index.ts";
import { limits } from "../src/limits.cjs";

type Reply = (signal?: AbortSignal) => Promise<AssistantMessage["content"]>;
const say = (text: string): Reply => async () => [{ type: "text", text }];
const bash = (command: string): Reply => async () => [{ type: "toolCall", id: "call-" + Math.random(), name: "bash", arguments: { command } }];

async function until(check: () => unknown) {
  for (const end = Date.now() + 8000; !check();) {
    assert.ok(Date.now() < end, "timed out waiting for " + check);
    await sleep(10);
  }
}

async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "pi-job-session-"));
  for (const [key, value] of Object.entries({ HOME: dir, PI_CODING_AGENT_DIR: dir, PI_SUBAGENT_DEPTH: "0" })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  await writeFile(join(dir, "models.json"), JSON.stringify({ providers: { fixture: {
    api: "openai-completions", baseUrl: "http://127.0.0.1:1/v1", apiKey: "test", models: [{ id: "model" }],
  } } }));
  const settingsManager = SettingsManager.inMemory({ defaultProvider: "fixture", defaultModel: "model" });
  let events!: ExtensionAPI["events"];
  let settledBusy: (boolean | string)[] = [];
  const slow: { shutdown?: () => Promise<unknown>; start?: () => Promise<unknown> } = {};
  const busy = () => {
    let result: boolean | string = false;
    events.emit("delegate:query-busy", { reply: (value: boolean, kind?: string) => { result ||= value && (kind ?? true); } });
    return result;
  };
  const resourceLoader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    extensionFactories: [pi => {
      events = pi.events;
      pi.on("agent_settled", () => { settledBusy.push(busy()); });
      pi.on("session_shutdown", async () => { await slow.shutdown?.(); });
      pi.on("before_agent_start", async () => { await slow.start?.(); });
    }, piJob] });
  await resourceLoader.reload();
  const { session } = await createAgentSession({ cwd: dir, agentDir: dir, resourceLoader, settingsManager,
    sessionManager: SessionManager.create(dir, join(dir, "sessions")) });
  const errors: string[] = [];
  await session.bindExtensions({ mode: "rpc", onError: error => errors.push(error.error) });
  const replies: Reply[] = [];
  const requests: string[] = [];
  function script(...next: Reply[]) { replies.push(...next); }
  function connect() {
    session.agent.streamFunction = (model, context, options) => {
      const aborted = options?.signal?.aborted; // Pi still opens a stream after an aborted tool call.
      if (!aborted) requests.push(JSON.stringify(context.messages.slice(-2)));
      const stream = createAssistantMessageEventStream();
      const counts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
      const message = { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
        timestamp: Date.now(), usage: { ...counts, totalTokens: 0, cost: counts } } as unknown as AssistantMessage;
      const reply = aborted ? async () => { throw options.signal!.reason; } : replies.shift() ?? say("unscripted");
      void reply(options?.signal).then(content => {
        const reason = content.some(part => part.type === "toolCall") ? "toolUse" : "stop";
        stream.push({ type: "done", reason, message: { ...message, content, stopReason: reason } });
      }, () => stream.push({ type: "error", reason: "aborted", error: { ...message, stopReason: "aborted" } }));
      return stream;
    };
  }
  connect();
  let socket: string | undefined;
  t.after(async () => {
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    session.dispose();
    await rm(dirname(socket ?? join(dir, "ipc")), { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  });
  const results = () => session.sessionManager.getBranch().flatMap(entry =>
    entry.type === "custom_message" && entry.customType === "pi-job" ? [entry.content as string] : []);
  let prompt = "";
  const unsubscribe = session.subscribe(event => { if (event.type === "agent_start") prompt = session.systemPrompt; });
  await session.prompt("hello");
  unsubscribe();
  const cli = /node '([^']+\/pi-job\.cjs)' run/.exec(prompt)?.[1];
  assert.ok(cli, "expected the CLI in the system prompt");
  const id = session.sessionManager.getSessionId();
  socket = process.env["PI_JOB_CLI_" + Buffer.from(id).toString("hex")];
  assert.ok(socket && existsSync(socket));
  requests.length = 0;
  settledBusy = [];
  const run = (command: string) => promisify(execFile)(process.execPath, [cli, "run", "--description", "Test job", command],
    { cwd: dir, env: { ...process.env, PI_SESSION_ID: id } });
  return { dir, session, cli, socket, prompt, run, script, connect, requests, results, errors, busy, slow, settledBusy: () => settledBusy };
}

test("an agent can end its turn with a job running, then gets woken once", { timeout: 20000 }, async t => {
  const s = await setup(t);
  s.script(bash(`node '${s.cli}' run --description Test 'sleep 0.8; echo built; exit 2'`), say("waiting"), say("fixed"));
  await s.session.prompt("build");
  assert.match(s.requests[1], /Job #1 started\. Time limit: 60 min/);
  assert.deepEqual(s.settledBusy(), ["job"], "alerts must wait for the job");
  assert.deepEqual(s.results(), []);
  await until(() => s.requests.length === 3);
  await s.session.waitForIdle();
  assert.match(s.requests[2], /Background job #1 ended: exit 2 after 0:0\d.*built/);
  assert.equal(s.results().length, 1);
  assert.deepEqual(s.settledBusy(), ["job", false]);
  assert.deepEqual(s.errors, []);
});

function advanceQuietTime(t: TestContext) {
  const now = performance.now.bind(performance);
  const date = Date.now;
  let offset = 0;
  t.mock.method(performance, "now", () => now() + offset);
  t.mock.method(Date, "now", () => date() + offset);
  t.mock.timers.enable({ apis: ["setInterval"] });
  return (minutes: number) => {
    offset += minutes * 60_000;
    t.mock.timers.tick(minutes * 60_000);
  };
}

test("a quiet job wakes an idle agent once across reload and still reports completion", { timeout: 20000 }, async t => {
  const s = await setup(t);
  const advance = advanceQuietTime(t);
  await s.run("echo building >&2; touch ready; until [ -e go ]; do sleep 0.05; done; echo done");
  await until(() => existsSync(join(s.dir, "ready")));
  advance(19);
  assert.deepEqual(s.results(), []);
  advance(2);
  await until(() => s.requests.length === 1);
  await s.session.waitForIdle();
  assert.match(s.requests[0], /job #1 has been running for .*no new output for 21:0\d.*building/);
  assert.equal(s.busy(), "job");
  await s.session.reload();
  s.connect();
  advance(22);
  assert.equal(s.requests.length, 1);
  await writeFile(join(s.dir, "go"), "");
  await until(() => s.requests.length === 2);
  await s.session.waitForIdle();
  assert.match(s.results()[1], /job #1 ended: exit 0[^]*done/);
  assert.equal(s.busy(), false);
  advance(22);
  assert.equal(s.requests.length, 2);
  assert.deepEqual(s.errors, []);
});

test("a busy agent gets a quiet reminder at the next turn boundary", { timeout: 20000 }, async t => {
  const s = await setup(t);
  const advance = advanceQuietTime(t);
  await s.run("sleep 60");
  s.script(async () => {
    advance(21);
    assert.equal(s.session.agent.hasQueuedMessages(), false);
    return [{ type: "text", text: "waiting" }];
  }, say("checked"));
  await s.session.prompt("go");
  await s.session.waitForIdle();
  assert.equal(s.requests.length, 2);
  assert.match(s.requests[1], /job #1 has been running.*No output/);
  assert.deepEqual(s.errors, []);
});

test("a busy agent gets every result after its current tool calls", { timeout: 20000 }, async t => {
  const s = await setup(t);
  let busy: boolean | string | undefined;
  s.script(bash(`node '${s.cli}' run --description Test 'echo one'; node '${s.cli}' run --description Test 'echo two'; sleep 0.6`),
    async () => { busy = s.busy(); return [{ type: "text", text: "saw it" }]; });
  await s.session.prompt("go");
  await s.session.waitForIdle();
  await until(() => s.results().length === 2);
  await s.session.waitForIdle();
  assert.match(s.requests[1], /job #1 ended[^]*job #2 ended|job #2 ended[^]*job #1 ended/);
  assert.equal(busy, false, "the agent has its results");
  assert.deepEqual(s.errors, []);
});

test("Esc aborts the agent but not its job; results it hasn't seen are recorded once", { timeout: 20000 }, async t => {
  const s = await setup(t);
  s.script(bash(`node '${s.cli}' run --description Test 'sleep 1.2; echo survived'; node '${s.cli}' run --description Test 'echo quick'; node '${s.cli}' run --description Test 'echo quick'; touch started; sleep 30`));
  const prompt = s.session.prompt("go");
  await until(() => existsSync(join(s.dir, "started")));
  await sleep(300); // Let both quick jobs finish.
  await s.session.abort();
  await prompt;
  assert.deepEqual(s.results().map(text => /#\d ended: exit 0/.exec(text)?.[0]).sort(), ["#2 ended: exit 0", "#3 ended: exit 0"]);
  assert.equal(s.requests.length, 1, "Esc must not restart the agent");
  assert.equal(s.busy(), "job");
  await until(() => s.requests.length === 2);
  await s.session.waitForIdle();
  assert.match(s.results()[2], /#1 ended: exit 0[^]*survived/);
});

test("jobs survive a reload, keep their CLI and prompt, and wake the same session", { timeout: 20000 }, async t => {
  const s = await setup(t);
  await s.run("sleep 1; echo done");
  // Versions up to 0.4.0 did not publish the socket.
  for (const name of Object.keys(process.env)) if (process.env[name] === s.socket) delete process.env[name];
  await s.session.reload();
  s.connect();
  const prompts: string[] = [];
  s.session.subscribe(event => { if (event.type === "agent_start") prompts.push(s.session.systemPrompt); });
  assert.ok(existsSync(s.socket));
  assert.equal(s.busy(), "job");
  assert.match((await s.run("true")).stdout, /Job #2 started/);
  await until(() => s.results().length === 2);
  await s.session.waitForIdle();
  assert.deepEqual(prompts, [s.prompt, s.prompt]);
  assert.equal(s.busy(), false);
  assert.deepEqual(s.errors, []);
});

test("a job keeps the CPU limits of the shell that started it", { timeout: 20000 }, async t => {
  const s = await setup(t);
  const { nice: own, cpus } = limits();
  const nice = Math.min(own + 1, 19);
  const cpu = cpus?.split(/[,-]/)[0];
  const read = `ps -o ni= -p $$${cpu ? "; taskset -cp $$" : ""}`;
  s.script(bash(`renice -n ${nice} -p $$; ${cpu ? `taskset -cp ${cpu} $$;` : ""} node '${s.cli}' run --description Test '${read}'`), say("waiting"), say("done"));
  await s.session.prompt("build");
  await until(() => s.results().length === 1);
  await s.session.waitForIdle();
  assert.match(s.results()[0], new RegExp(`^\\s*${nice}\\s*$`, "m"));
  if (cpu) assert.match(s.results()[0], new RegExp(`affinity list: ${cpu}$`, "m"));
  assert.deepEqual(s.errors, []);
});

test("a result reaches only the session that started the job", { timeout: 20000 }, async t => {
  const [a, b] = [await setup(t), await setup(t)];
  assert.equal(a.cli, b.cli);
  await a.run("sleep 0.3; echo for-a");
  await b.run("echo for-b");
  await until(() => a.results().length && b.results().length);
  await Promise.all([a.session.waitForIdle(), b.session.waitForIdle()]);
  await sleep(200);
  assert.deepEqual([a, b].map(s => s.results().map(text => /for-./.exec(text)?.[0])), [["for-a"], ["for-b"]]);
  assert.deepEqual([a, b].map(s => s.requests.length), [1, 1]);
});

/** Makes Pi fail to start its next turn. */
function failOnce(s: Awaited<ReturnType<typeof setup>>) {
  const host = s.session as unknown as { _prepareRun(trigger: unknown): Promise<unknown> };
  const prepare = host._prepareRun;
  const failed = { yet: false };
  host._prepareRun = async () => {
    host._prepareRun = prepare;
    failed.yet = true;
    throw new Error("no turn");
  };
  return failed;
}

test("a wake-up that failed is retried, and later results still arrive", { timeout: 20000 }, async t => {
  const s = await setup(t);
  const failed = failOnce(s);
  const log = /^Log: (.*)$/m.exec((await s.run("echo first")).stdout)![1];
  await until(() => failed.yet);
  await s.run("echo second");
  await sleep(500);
  assert.deepEqual([s.results(), s.busy()], [[], true]);
  await until(() => s.results().length === 2);
  await s.session.waitForIdle();
  await sleep(200);
  assert.deepEqual(s.results().map(text => /#\d ended/.exec(text)?.[0]), ["#1 ended", "#2 ended"]);
  assert.equal(s.busy(), false);
  assert.deepEqual(s.errors, ["no turn"]);
  assert.match(readFileSync(join(dirname(log), "pi-job.log"), "utf8"), /^\S+ Pi failed to start a turn for job #1\..*\n$/);
});

test("a run started after a failed wake-up gets the result", { timeout: 20000 }, async t => {
  const s = await setup(t);
  const failed = failOnce(s);
  await s.run("echo first");
  await until(() => failed.yet && s.errors.length);
  s.script(bash("true"), say("done"));
  await s.session.prompt("go on");
  assert.match(s.requests[1], /#1 ended: exit 0/);
  await sleep(200);
  assert.deepEqual([s.results().length, s.requests.length, s.busy()], [1, 2, false]);
});

test("a result whose wake-up failed is recorded when the session closes, and the next session still wakes", { timeout: 20000 }, async t => {
  const s = await setup(t);
  const failed = failOnce(s);
  await s.run("echo first");
  await until(() => failed.yet && s.errors.length);
  await s.session.extensionRunner.emit({ type: "session_shutdown", reason: "new" });
  assert.deepEqual([s.results().length, s.requests.length], [1, 0]);
  await s.session.extensionRunner.emit({ type: "session_start", reason: "new" });
  await s.run("echo second");
  await until(() => s.requests.length);
  await s.session.waitForIdle();
  assert.deepEqual(s.results().map(text => /echo \w+/.exec(text)?.[0]), ["echo first", "echo second"]);
});

test("switching sessions stops jobs instead of waking the next one", { timeout: 20000 }, async t => {
  const s = await setup(t);
  await s.run("sleep 0.5; touch late");
  await s.session.extensionRunner.emit({ type: "session_shutdown", reason: "new" });
  await s.session.extensionRunner.emit({ type: "session_start", reason: "new" });
  assert.equal(s.busy(), false);
  assert.equal(existsSync(s.socket), false);
  await sleep(800);
  assert.equal(existsSync(join(s.dir, "late")), false);
  assert.deepEqual(s.requests, []);
  assert.equal(s.results().length, 1);
  assert.match(s.results()[0], /^Background job #1 ended: stopped when the session closed after /);
});

test("leaving a session asks first while a job runs, and quitting names the stopped jobs", { timeout: 20000 }, async t => {
  const s = await setup(t);
  const asked: [string, string[]][] = [];
  let answer: number | undefined;
  const tui = { children: [], requestRender() {}, stopped: false };
  const ui = { theme: { fg: (_: string, text: string) => text, getFgAnsi: () => "" }, setStatus() {}, notify() {},
    setWidget(_: string, factory?: unknown) { if (typeof factory === "function") factory(tui); },
    select: async (title: string, options: string[]) => { asked.push([title, options]); return answer === undefined ? undefined : options[answer]; } };
  await s.session.bindExtensions({ mode: "tui", uiContext: ui as never });
  const leave = async () => [
    await s.session.extensionRunner.emit({ type: "session_before_switch", reason: "new" }),
    await s.session.extensionRunner.emit({ type: "session_before_switch", reason: "resume" }),
    await s.session.extensionRunner.emit({ type: "session_before_fork", entryId: "1", position: "at" }),
  ].map(result => result?.cancel ?? false);
  assert.deepEqual([await leave(), asked.length], [[false, false, false], 0], "no job, no question");

  await s.run("sleep 60");
  assert.deepEqual(await leave(), [true, true, true], "Esc stays");
  assert.match(asked[0][0], /^1 job is still running and will be stopped:\n#1  0:0\d  Test job$/);
  assert.deepEqual(asked.map(([, options]) => options[1]),
    ["Stop job #1 and start a new session", "Stop job #1 and open the other session", "Stop job #1 and leave this session"]);
  answer = 0;
  assert.deepEqual(await leave(), [true, true, true]);
  assert.equal(s.busy(), "job");
  answer = 1;
  assert.deepEqual(await leave(), [false, false, false]);

  for (let i = 0; i < 5; i++) await s.run("sleep 60");
  await leave();
  assert.match(asked.at(-1)![0], /^6 jobs are[^]*\n#4 .*\nand 2 more$/);

  tui.stopped = true; // As when quitting, but not after a signal.
  const printed: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  t.mock.method(process.stdout, "write", (text: string) => String(text).startsWith("⚠") ? !!printed.push(text) : write(text));
  await s.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
  assert.equal(printed.length, 6);
  assert.match(printed[0], /^⚠ Stopped job #1 after 0:\d\d: Test job\n$/);
  assert.deepEqual(s.errors, []);
});

/** Ends job #1 while an extension that shuts down before pi-job is still busy, and makes its turn start slowly. */
async function overlap(s: Awaited<ReturnType<typeof setup>>) {
  let starting = false;
  s.slow.start = () => { starting = true; return sleep(600); };
  s.slow.shutdown = () => until(() => starting);
  await s.run("sleep 0.3; echo finished");
}

test("a job that ends while Pi is quitting is recorded once, without a turn", { timeout: 20000 }, async t => {
  const s = await setup(t);
  await overlap(s);
  const log = /^Log: (.*)$/m.exec((await s.run("sleep 60")).stdout)![1];
  await s.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
  const ended = () => readFileSync(s.session.sessionManager.getSessionFile()!, "utf8").match(/#\d ended: (exit 0|stopped)/g);
  assert.deepEqual(ended(), ["#1 ended: exit 0", "#2 ended: stopped"]);
  assert.match(readFileSync(join(dirname(log), "pi-job.log"), "utf8"), /^\S+ Recorded job #2 on quit: .*\n$/);
  await sleep(1000);
  assert.deepEqual([ended()?.length, s.requests.length, s.errors], [2, 0, []]);
});

test("the log says when a result couldn't be recorded on quit", { timeout: 20000 }, async t => {
  const s = await setup(t);
  let release: (() => void) | undefined;
  s.slow.start = () => new Promise<void>(resolve => { release = resolve; });
  const log = /^Log: (.*)$/m.exec((await s.run("true")).stdout)![1];
  await until(() => release);
  const now = performance.now.bind(performance);
  let calls = 0;
  t.mock.method(performance, "now", () => now() + 6000 * calls++); // Don't wait for Pi in real time.
  await s.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
  const lines = readFileSync(join(dirname(log), "pi-job.log"), "utf8");
  assert.deepEqual(s.results(), []);
  assert.match(lines, /Couldn't record job #1 on quit: exit 0\. Reason: Pi was still busy\./);
  assert.doesNotMatch(lines, /Recorded/);
  release!();
  await until(() => s.session.isIdle);
  assert.equal(s.results().length, 1);
});

test("a job that ends while Pi is reloading wakes the agent once", { timeout: 20000 }, async t => {
  const s = await setup(t);
  await overlap(s);
  await s.session.reload();
  s.connect();
  await until(() => s.results().length && s.session.isIdle);
  await sleep(1000);
  assert.deepEqual([s.results().length, s.requests.length, s.busy(), s.errors], [1, 1, false, []]);
});

test("a reload that removes the extension stops its jobs", { timeout: 20000 }, async t => {
  const s = await setup(t);
  await s.run("sleep 60");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await s.session.extensionRunner.emit({ type: "session_shutdown", reason: "reload" });
  assert.ok(existsSync(s.socket));
  await assert.rejects(s.run("true"), /Pi is reloading/);
  t.mock.timers.tick(300_000);
  t.mock.timers.reset();
  assert.equal(existsSync(s.socket), false);
  await s.session.extensionRunner.emit({ type: "session_start", reason: "reload" });
  assert.equal(s.busy(), false, "a late instance starts afresh");
});

test("quitting stops jobs and closes the CLI but keeps the logs", { timeout: 20000 }, async t => {
  const s = await setup(t);
  const { stdout } = await s.run("echo started; sleep 60; touch late");
  await sleep(100);
  await s.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
  assert.equal(existsSync(dirname(s.socket)), false);
  const log = /^Log: (.*)$/m.exec(stdout)![1];
  assert.ok(log.startsWith(join(s.dir, ".local/state/pi-job", s.session.sessionManager.getSessionId())));
  const saved = readFileSync(s.session.sessionManager.getSessionFile()!, "utf8");
  assert.match(saved, /Background job #1 ended: stopped when the session closed after /);
  assert.deepEqual([s.results().length, s.requests.length], [1, 0]);
  await s.session.extensionRunner.emit({ type: "session_start", reason: "resume" });
  await s.run("echo resumed");
  assert.equal(readFileSync(log, "utf8"), "started\n");
  assert.deepEqual(s.errors, []);
});
