import { once } from "node:events";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { maxMinutes } from "./jobs.ts";

export type Command = { op: "run"; command: string; minutes?: number; cwd: string; env: NodeJS.ProcessEnv } |
  { op: "cancel"; id: number };

export const usage = "run [--timeout MINUTES] COMMAND | cancel ID";

const quote = (arg: string) => /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`;

export function parse({ argv, cwd, env }: { argv: string[]; cwd: string; env: NodeJS.ProcessEnv }): Command {
  const invalid = new Error("Usage: pi-job " + usage);
  const [op, ...args] = argv;
  if (op === "cancel" && args.length === 1 && /^#?[1-9]\d{0,8}$/.test(args[0])) {
    return { op, id: Number(args[0].replace("#", "")) };
  }
  if (op !== "run") throw invalid;
  let minutes: number | undefined;
  while (args[0]?.startsWith("-")) {
    const option = args.shift();
    if (option === "--") break;
    const value = args.shift() ?? "";
    if (option !== "--timeout" || minutes !== undefined || !/^\d+$/.test(value)) throw invalid;
    minutes = Number(value);
    if (minutes < 1 || minutes > maxMinutes) throw new Error(`Choose a timeout from 1 to ${maxMinutes} minutes.`);
  }
  // One argument is shell source. Several are an argv whose quoting the shell already removed.
  const command = args.length === 1 ? args[0] : args.map(quote).join(" ");
  if (!command.trim()) throw invalid;
  return { op, command, minutes, cwd, env };
}

/** A private directory with the CLI, its socket and the job logs. */
export function sessionDir() {
  const base = resolve(tmpdir());
  // Unix socket paths are limited to 103 bytes on macOS.
  return mkdtempSync(join(Buffer.byteLength(base) > 80 ? "/tmp" : base, "pi-job-"));
}

export async function openCli(dir: string, execute: (command: Command) => Promise<string>) {
  const file = join(dir, "cli");
  const address = join(dir, "ipc");
  const sockets = new Set<Socket>();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => sockets.delete(socket));
    socket.setTimeout(5000, () => socket.destroy());
    socket.setEncoding("utf8");
    let line = "";
    socket.on("data", async function request(chunk) {
      line += chunk;
      if (line.length > 8 * 1024 * 1024) return socket.destroy();
      if (!line.endsWith("\n")) return;
      socket.off("data", request);
      socket.setTimeout(0);
      try {
        socket.end("+" + await execute(parse(JSON.parse(line))));
      } catch (error) {
        socket.end("-" + (error instanceof Error ? error.message : String(error)));
      }
    });
  });
  function close() {
    server.close();
    for (const socket of sockets) socket.destroy();
    for (const path of [file, address]) rmSync(path, { force: true });
  }
  copyFileSync(new URL("./pi-job.cjs", import.meta.url), file);
  server.listen(address);
  await once(server, "listening");
  server.unref();
  return { file, close };
}
