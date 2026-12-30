import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { defaultBar, readBar, type BarItem } from "./bar.ts";
import { maxMinutes } from "./jobs.ts";

export const views = ["mixed", "compact", "detailed"] as const;
export type View = typeof views[number];

export interface Settings { timeoutMinutes: number; quietMinutes: number; logLines: number; descriptionWords: number; jobList: View; bottomBar: BarItem[] }
export const defaults: Settings = { timeoutMinutes: 60, quietMinutes: 20, logLines: 20, descriptionWords: 20, jobList: "mixed", bottomBar: defaultBar };

const path = () => join(getAgentDir(), "pi-job.json");

function read(): Record<string, unknown> {
  let source;
  try {
    source = readFileSync(path(), "utf8");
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
  const raw = read();
  const limit = (value: unknown, max: number, fallback: number) =>
    Number.isInteger(value) && Number(value) >= 1 && Number(value) <= max ? Number(value) : fallback;
  return {
    timeoutMinutes: limit(raw.timeoutMinutes, maxMinutes, defaults.timeoutMinutes),
    quietMinutes: raw.quietMinutes === 0 ? 0 : limit(raw.quietMinutes, maxMinutes, defaults.quietMinutes),
    logLines: limit(raw.logLines, 200, defaults.logLines),
    descriptionWords: raw.descriptionWords === 0 ? 0 : limit(raw.descriptionWords, 100, defaults.descriptionWords),
    jobList: views.find(view => view === raw.jobList) ?? defaults.jobList,
    bottomBar: readBar(raw.bottomBar),
  };
}

/** Keeps other Pi processes from saving until `rmdirSync` removes the returned folder. */
async function lock() {
  const dir = path() + ".lock";
  for (const end = performance.now() + 3000; performance.now() < end; await sleep(20)) {
    try {
      mkdirSync(dir, { mode: 0o700 });
      return dir;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  // Removing it here could delete a lock another Pi has just taken.
  throw new Error(`Settings not saved: pi-job.json is locked. If no other Pi is saving, delete ${dir}.`);
}

export async function saveSettings(patch: Partial<Settings>) {
  const temp = path() + "." + randomUUID();
  const dir = await lock();
  // Synchronous, so quitting Pi can't leave the lock behind.
  try {
    writeFileSync(temp, JSON.stringify({ ...read(), ...patch }, null, 2) + "\n", { mode: 0o600 });
    renameSync(temp, path());
  } finally {
    rmdirSync(dir);
    rmSync(temp, { force: true });
  }
}
