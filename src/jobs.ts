import { execFile, spawn, spawnSync } from "node:child_process";
import { accessSync, closeSync, constants, fstatSync, openSync, readSync, statSync } from "node:fs";
import { once } from "node:events";
import { isAbsolute, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { getShellConfig } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { limits, type Limits } from "./limits.cjs";

export interface Request { command: string; description?: string; cwd: string; env?: NodeJS.ProcessEnv; minutes: number; limiter?: string[] }

// "agent" cancellations are answered directly, so they don't wake the agent.
type Stop = "agent" | "user" | "limit" | "session";

export interface Job {
  id: number;
  command: string;
  /** What the job is for, in the agent's words. */
  description?: string;
  log: string;
  minutes: number;
  startedAt: number;
  remindedMtime?: number;
  endedAt?: number;
  code?: number | null;
  signal?: string | null;
  stop?: Stop;
}

interface Running { job: Job; pid: number; done: Promise<void>; stopped?: Promise<void> }

// The caller's shell may have expanded a secret into the command, which the
// transcript would then show.
export function redact(command: string, env: NodeJS.ProcessEnv = {}) {
  for (const [name, value] of Object.entries(env)) {
    if (value && value.length >= 8 && /TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|KEY/i.test(name)) command = command.replaceAll(value, () => "$" + name);
  }
  return command;
}

// Node replaces delays above the signed 32-bit timer limit with 1 ms.
export const maxMinutes = Math.floor(0x7fffffff / 60_000);

export function outcome({ stop, code, signal, minutes }: Job) {
  if (stop === "limit") return `stopped at the ${minutes} min time limit`;
  if (stop === "session") return "stopped when the session closed";
  if (stop) return "cancelled by the user";
  return signal ? `killed by ${signal}` : `exit ${code}`;
}

export function result({ stop, code }: Job) {
  return stop ? "stopped" : code === 0 ? "completed" : "failed";
}

export function elapsed(job: Job) {
  return (job.endedAt ?? performance.now()) - job.startedAt;
}

/** Whether the job can still be cancelled. */
export const active = (job: Job) => !job.stop && job.endedAt === undefined;

// The log is created at launch and receives both stdout and stderr.
function written(job: Job) {
  try {
    return statSync(job.log).mtimeMs;
  } catch { /* Nothing is known about a missing log. */ }
}

/** How long the job has printed nothing. */
export function quiet(job: Job, mtime = written(job)) {
  return mtime === undefined ? 0 : Math.min(elapsed(job), Date.now() - mtime);
}

// Keep the last reported write on the job so a reload can't repeat a reminder.
export function nextReminder(jobs: Job[], minutes: number) {
  if (!minutes) return;
  const threshold = minutes * 60_000;
  for (const job of jobs) {
    const age = elapsed(job);
    if (!active(job) || age < threshold || age >= job.minutes * 60_000) continue;
    const mtime = written(job), silence = quiet(job, mtime);
    if (silence < threshold || job.remindedMtime === mtime) continue;
    job.remindedMtime = mtime;
    return { job, quiet: silence };
  }
}

export function clock(ms: number) {
  const seconds = Math.floor(ms / 1000);
  const [h, m, s] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  const pad = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** One line that can't restyle or hide parts of itself. */
export const plain = (text: string) => stripTerminalSequences(text).replace(/\s+/g, " ").replace(/\p{Cc}/gu, "");

export function shorten(line: string, limit = 300) {
  return line.length > limit ? line.slice(0, limit) + "…" : line;
}

/** The last lines at full length, and whether anything before them was left out. */
export function readTail(file: string, count: number, bytes = 65536): { lines: string[]; omitted: boolean } {
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const { size } = fstatSync(fd);
    const start = Math.max(0, size - bytes);
    const buffer = Buffer.alloc(size - start);
    const lines = buffer.toString("utf8", 0, readSync(fd, buffer, 0, buffer.length, start)).split("\n");
    while (lines.length > 1 && !lines.at(-1)?.trim()) lines.pop();
    if (start && lines.length > 1) lines.shift(); // Probably cut mid-line.
    const clean = lines.map(line => {
      // A progress bar redraws its line. Keep only the final state.
      const shown = stripTerminalSequences(line).split("\r").findLast(part => part.trim()) ?? "";
      return shown.replace(/\t/g, "    ").replace(/\p{Cc}/gu, "").trimEnd();
    });
    return { lines: clean.length === 1 && !clean[0] ? [] : clean.slice(-count), omitted: start > 0 || clean.length > count };
  } catch {
    return { lines: [], omitted: false };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function tail(file: string, count: number, bytes?: number) {
  return readTail(file, count, bytes).lines.map(line => shorten(line));
}

const scan = ["ps", ["-A", "-o", "pid=,ppid=,pgid=" + (process.platform === "linux" ? ",sid=" : "")], { encoding: "utf8", timeout: 2000 }] as const;
/** Lists processes without blocking Pi. A failed scan keeps what `ps` printed. */
const scanLater = (): Promise<string | undefined> => promisify(execFile)(...scan).then(({ stdout }) => stdout, error => error.stdout);

// A job leads its own session, but its children may start further groups and
// sessions. Follow the tree, plus the session where `ps` can show it: that also
// finds children whose parent died. A daemon that left both is on its own.
function addGroups(groups: Set<number>, root: number, stdout: string | undefined) {
  const rows = (stdout ?? "").trim().split("\n").map(line => line.trim().split(/\s+/).map(Number));
  const tree = new Set([root]);
  for (const parent of tree) for (const [pid, ppid] of rows) if (ppid === parent) tree.add(pid);
  for (const [pid, , group, session] of rows) if (group > 1 && (tree.has(pid) || session === root)) groups.add(group);
  return groups;
}

function signalGroups(groups: Iterable<number>, signal: NodeJS.Signals | 0) {
  let alive = false;
  for (const group of groups) {
    try {
      process.kill(-group, signal);
      alive = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EPERM") alive = true;
    }
  }
  return alive;
}

async function terminate(pid: number, grace: number) {
  const groups = addGroups(new Set([pid]), pid, await scanLater());
  signalGroups(groups, "SIGTERM");
  const gone = async (ms: number) => {
    for (const end = performance.now() + ms; performance.now() < end;) {
      if (!signalGroups(groups, 0)) return;
      await sleep(25);
    }
  };
  await gone(grace);
  // A cleanup handler may have started something new.
  signalGroups(addGroups(groups, pid, await scanLater()), "SIGKILL");
  await gone(1000);
}

/** The start of a command line that gives a job the limits of the shell that started
 * it. Pi starts the job itself, so the job would otherwise get Pi's own limits. */
export function limiter(wanted?: Limits): string[] {
  if (!wanted) return [];
  const own = limits();
  return [
    ...wanted.nice !== own.nice ? [tool("nice"), "-n", String(wanted.nice - own.nice)] : [],
    ...wanted.cpus && wanted.cpus !== own.cpus ? [tool("taskset"), "-c", wanted.cpus] : [],
  ];
}

/** Finds a program without the job's PATH and directory, which may differ from Pi's. */
function tool(name: string) {
  const dirs = [...(process.env.PATH ?? "").split(":").filter(isAbsolute), "/usr/bin", "/bin"];
  const file = dirs.map(dir => join(dir, name)).find(path => {
    try {
      accessSync(path, constants.X_OK);
      return statSync(path).isFile();
    } catch {
      return false;
    }
  });
  if (!file) throw new Error(`Can't keep this shell's CPU limits: ${name} wasn't found.`);
  return file;
}

/** Outlives a reload: the next extension instance takes over the callbacks. */
export class Jobs {
  readonly #running = new Map<number, Running>();
  #lastId = 0;
  /** Finished jobs the agent hasn't seen yet. */
  readonly unseen: Job[] = [];
  /** Every finished job of the session, in finishing order. */
  readonly finished: Job[] = [];
  onChange = () => {};
  readonly #dir: string;
  readonly #grace: number;
  readonly #exit = () => { for (const { pid } of this.#running.values()) signalGroups(addGroups(new Set([pid]), pid, spawnSync(...scan).stdout), "SIGKILL"); };

  constructor(dir: string, grace = 3000) {
    this.#dir = dir;
    this.#grace = grace;
    process.on("exit", this.#exit);
  }

  get running() { return [...this.#running.values()].map(({ job }) => job); }
  get started() { return this.#lastId > 0; }

  async start({ command, description, cwd, env, minutes, limiter = [] }: Request) {
    const id = ++this.#lastId;
    const log = join(this.#dir, id + ".log");
    const fd = openSync(log, "wx", 0o600);
    let child;
    try {
      const { shell, args } = getShellConfig();
      // A new session, so aborting the agent's shell command can't reach it.
      const [file, ...rest] = [...limiter, shell, ...args, command];
      child = spawn(file, rest, { cwd, env, detached: true, stdio: ["ignore", fd, fd] });
      const exited = once(child, "exit").catch(() => []);
      await once(child, "spawn");
      const job: Job = { id, command: redact(command, env), description, log, minutes, startedAt: performance.now() };
      const timer = setTimeout(() => { void this.stop(id, "limit"); }, minutes * 60_000);
      timer.unref();
      const entry: Running = { job, pid: child.pid!, done: exited.then(async ([code, signal]) => {
        clearTimeout(timer);
        Object.assign(job, { code, signal, endedAt: performance.now() });
        // Helpers can outlive the shell. Nothing would limit or stop them later.
        await (entry.stopped ??= terminate(entry.pid, this.#grace));
        this.#running.delete(id);
        this.finished.push(job);
        if (job.stop !== "agent") this.unseen.push(job);
        this.onChange();
      }) };
      this.#running.set(id, entry);
      child.unref();
      this.onChange();
      return job;
    } finally {
      closeSync(fd);
    }
  }

  async stop(id: number, by: Stop) {
    const entry = this.#running.get(id);
    if (!entry) throw new Error(`No running job #${id}.`);
    if (entry.job.endedAt === undefined) entry.job.stop ??= by;
    entry.stopped ??= terminate(entry.pid, this.#grace);
    await entry.done;
    return entry.job;
  }

  async close() {
    this.onChange = () => {};
    await Promise.all([...this.#running.keys()].map(id => this.stop(id, "agent")));
    process.off("exit", this.#exit);
  }
}

/** Adds `finished` to an instance from version 0.1, which only has the rest. */
export function trackFinished(jobs: Omit<Jobs, "finished">) {
  const known = new Set<Job>();
  Object.defineProperty(jobs, "finished", { get() {
    const { running, unseen } = jobs;
    for (const job of [...running, ...unseen]) known.add(job);
    return [...known].filter(job => !running.includes(job));
  } });
}
