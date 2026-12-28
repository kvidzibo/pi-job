import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { defaultBar, readBar, type BarItem } from "./bar.ts";
import { maxMinutes } from "./jobs.ts";

export const views = ["mixed", "compact", "detailed"] as const;
export type View = typeof views[number];

export interface Settings { timeoutMinutes: number; quietMinutes: number; logLines: number; jobList: View; bottomBar: BarItem[] }
export const defaults: Settings = { timeoutMinutes: 60, quietMinutes: 20, logLines: 20, jobList: "mixed", bottomBar: defaultBar };

const path = () => join(getAgentDir(), "pi-job.json");

async function read(): Promise<Record<string, unknown>> {
  let source;
  try {
    source = await readFile(path(), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  try {
    const raw = JSON.parse(source);
    if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw;
  } catch { /* Reported below. */ }
  throw new Error("Invalid pi-job.json. Fix or delete it.");
}

export async function loadSettings(): Promise<Settings> {
  const raw = await read();
  const limit = (value: unknown, max: number, fallback: number) =>
    Number.isInteger(value) && Number(value) >= 1 && Number(value) <= max ? Number(value) : fallback;
  return {
    timeoutMinutes: limit(raw.timeoutMinutes, maxMinutes, defaults.timeoutMinutes),
    quietMinutes: raw.quietMinutes === 0 ? 0 : limit(raw.quietMinutes, maxMinutes, defaults.quietMinutes),
    logLines: limit(raw.logLines, 200, defaults.logLines),
    jobList: views.find(view => view === raw.jobList) ?? defaults.jobList,
    bottomBar: readBar(raw.bottomBar),
  };
}

/** Keeps other Pi processes from saving until the returned function is called. */
async function lock() {
  const dir = path() + ".lock";
  for (const end = performance.now() + 10_000; performance.now() < end; await sleep(20)) {
    try {
      await mkdir(dir, { mode: 0o700 });
      return () => rm(dir, { recursive: true, force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    // A save takes milliseconds, so an old lock is left over from a crash.
    const made = await stat(dir).then(({ mtimeMs }) => mtimeMs, () => Date.now());
    if (Date.now() - made > 5000) await rm(dir, { recursive: true, force: true });
  }
  throw new Error("Another Pi is saving pi-job.json. Try again.");
}

export async function saveSettings(patch: Partial<Settings>) {
  const temp = path() + "." + randomUUID();
  const unlock = await lock();
  try {
    await writeFile(temp, JSON.stringify({ ...await read(), ...patch }, null, 2) + "\n", { mode: 0o600 });
    await rename(temp, path());
  } finally {
    await rm(temp, { force: true });
    await unlock();
  }
}
