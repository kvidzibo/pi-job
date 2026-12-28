import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { maxMinutes } from "./jobs.ts";

export type Command = { op: "run"; command: string; minutes?: number; cwd: string; env: NodeJS.ProcessEnv } |
  { op: "cancel"; id: number };

export const usage = "run [--timeout MINUTES] COMMAND | cancel ID";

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
  // Several arguments have lost their quoting, and may hold expanded secrets
  // that the job list and transcript would then show.
  if (args.length > 1) throw new Error("Pass COMMAND as one single-quoted argument.");
  if (!args[0]?.trim()) throw invalid;
  return { op, command: args[0], minutes, cwd, env };
}

// The prompt only names this packaged script, so it stays identical across
// reloads and resumes. Shell commands inherit the private address instead.
export const cliFile = fileURLToPath(new URL("./pi-job.cjs", import.meta.url));

export const cliVariable = (sessionId: string) => "PI_JOB_CLI_" + Buffer.from(sessionId).toString("hex");

/** A private directory with the CLI socket and the job logs. */
export function sessionDir() {
  const base = resolve(tmpdir());
  // Unix socket paths are limited to 103 bytes on macOS.
  return mkdtempSync(join(Buffer.byteLength(base) > 80 ? "/tmp" : base, "pi-job-"));
}

export async function openCli(dir: string, sessionId: string, execute: (command: Command) => Promise<string>) {
  const variable = cliVariable(sessionId);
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
    if (process.env[variable] === address) delete process.env[variable];
    server.close();
    for (const socket of sockets) socket.destroy();
    rmSync(address, { force: true });
  }
  server.listen(address);
  await once(server, "listening");
  server.unref();
  process.env[variable] = address;
  return { close };
}
