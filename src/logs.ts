import { mkdirSync, readdirSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const maxAge = 14 * 24 * 3600_000;
const root = () => join(homedir(), ".local", "state", "pi-job");

// Marks a folder as in use. It names the process, so a crash can't protect old logs forever.
const marker = process.pid + ".pid";

function inUse(name: string) {
  const pid = /^([1-9]\d*)\.pid$/.exec(name)?.[1];
  if (!pid) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Opens the session's private log folder. A resumed session gets its earlier one. */
export function openLogs(sessionId: string) {
  const dir = join(root(), sessionId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, marker), "", { mode: 0o600 });
  return dir;
}

export function closeLogs(dir: string) {
  rmSync(join(dir, marker), { force: true });
  try {
    rmdirSync(dir);
  } catch {
    // Not empty: the transcript refers to its logs.
  }
}

/** Deletes log folders unused for 14 days. Throws the first failure after trying them all. */
export function deleteOldLogs() {
  let failure: unknown;
  for (const entry of readdirSync(root(), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(root(), entry.name);
    try {
      const names = readdirSync(dir);
      if (names.some(inUse)) continue;
      const newest = Math.max(...[dir, ...names.map(name => join(dir, name))].map(path => statSync(path).mtimeMs));
      if (Date.now() - newest > maxAge) rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      // Another Pi may be deleting the same folder.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") failure ??= error;
    }
  }
  if (failure) throw failure;
}
