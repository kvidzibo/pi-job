import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { defaultBar, readBar, type BarItem } from "./bar.ts";
import { maxMinutes } from "./jobs.ts";

export const views = ["mixed", "compact", "detailed"] as const;
export type View = typeof views[number];

export interface Settings { timeoutMinutes: number; quietMinutes: number; logLines: number; jobList: View; bottomBar: BarItem[] }
export const defaults: Settings = { timeoutMinutes: 60, quietMinutes: 10, logLines: 20, jobList: "mixed", bottomBar: defaultBar };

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

export async function saveSettings(patch: Partial<Settings>) {
  const temp = path() + "." + randomUUID();
  try {
    await writeFile(temp, JSON.stringify({ ...await read(), ...patch }, null, 2) + "\n", { mode: 0o600 });
    await rename(temp, path());
  } finally {
    await rm(temp, { force: true });
  }
}
