import { once } from "node:events";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

const maxAge = 14 * 24 * 3600_000;
const root = () => join(homedir(), ".local", "state", "pi-job");
const link = "ipc";

/** Creates a private log folder. A resumed session gets a new one, so earlier log paths stay valid. */
export function createLogDir(sessionId: string) {
  mkdirSync(root(), { recursive: true, mode: 0o700 });
  return mkdtempSync(join(root(), encodeURIComponent(sessionId) + "-"));
}

/** Links the session's socket, which shows other Pi processes that the session is running. */
export function linkSocket(dir: string, address: string) {
  symlinkSync(address, join(dir, link));
}

async function running(dir: string) {
  let address;
  try {
    address = readlinkSync(join(dir, link));
  } catch {
    return false;
  }
  const socket = connect(address);
  try {
    await once(socket, "connect");
    return true;
  } catch (error) {
    // After a crash, nobody listens. Any other failure proves nothing, so keep the logs.
    return !["ENOENT", "ECONNREFUSED"].includes((error as NodeJS.ErrnoException).code ?? "");
  } finally {
    socket.destroy();
  }
}

function expired(dir: string) {
  try {
    const paths = [dir, ...readdirSync(dir).map(name => join(dir, name))];
    return paths.every(path => Date.now() - lstatSync(path).mtimeMs > maxAge);
  } catch (error) {
    // Another Pi may be deleting the same folder.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** Deletes log folders older than 14 days, except all those of running sessions. */
export async function deleteOldLogs() {
  const list = () => readdirSync(root(), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(({ name }) => join(root(), name));
  const session = (dir: string) => dir.slice(0, -7); // Without the random suffix.
  for (const old of list().filter(expired)) {
    // List again: the session may have just been resumed in a new folder.
    const folders = list().filter(dir => session(dir) === session(old));
    if (!(await Promise.all(folders.map(running))).includes(true)) rmSync(old, { recursive: true, force: true });
  }
}
