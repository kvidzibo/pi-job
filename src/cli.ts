import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { maxMinutes, plain, redact, shorten } from "./jobs.ts";
import type { Limits } from "./limits.cjs";

interface Origin { cwd: string; env: NodeJS.ProcessEnv; limits?: Limits }

export type Command = { op: "run"; command: string; description?: string; minutes?: number } & Origin |
  { op: "cancel"; id: number };

/** `words` is the description's limit. With 0, jobs have none. */
export const usage = (words: number) => `run ${words ? "--description TEXT " : ""}[--timeout MINUTES] COMMAND | cancel ID`;

function describe(text: string, limit: number, env: NodeJS.ProcessEnv) {
  const words = plain(redact(text, env)).trim().split(" ");
  return shorten(words.slice(0, limit).join(" ") + (words.length > limit ? "…" : ""));
}

export function parse({ argv, ...origin }: { argv: string[] } & Origin, words: number): Command {
  const invalid = new Error("Usage: pi-job " + usage(words));
  const [op, ...args] = argv;
  if (op === "cancel" && args.length === 1 && /^#?[1-9]\d{0,8}$/.test(args[0])) {
    return { op, id: Number(args[0].replace("#", "")) };
  }
  if (op !== "run") throw invalid;
  let minutes: number | undefined, text: string | undefined;
  while (args[0]?.startsWith("-")) {
    const option = args.shift();
    if (option === "--") break;
    const value = args.shift() ?? "";
    if (option === "--description" && text === undefined) {
      text = value;
      continue;
    }
    if (option !== "--timeout" || minutes !== undefined || !/^\d+$/.test(value)) throw invalid;
    minutes = Number(value);
    if (minutes < 1 || minutes > maxMinutes) throw new Error(`Choose a timeout from 1 to ${maxMinutes} minutes.`);
  }
  // Several arguments have lost their quoting, and may hold expanded secrets
  // that the job list and transcript would then show.
  if (args.length > 1) throw new Error(words
    ? "Pass TEXT and COMMAND as separate single-quoted arguments." : "Pass COMMAND as one single-quoted argument.");
  const description = words && text ? describe(text, words, origin.env) : undefined;
  if (!args[0]?.trim() || (words && !description)) throw invalid;
  return { op, command: args[0], description, minutes, ...origin };
}

// The prompt only names this packaged script, so it stays identical across
// reloads and resumes. Shell commands inherit the private address instead.
export const cliFile = fileURLToPath(new URL("./pi-job.cjs", import.meta.url));

export const cliVariable = (sessionId: string) => "PI_JOB_CLI_" + Buffer.from(sessionId).toString("hex");

/** A private directory for the CLI socket. */
export function sessionDir() {
  const base = resolve(tmpdir());
  // Unix socket paths are limited to 103 bytes on macOS.
  return mkdtempSync(join(Buffer.byteLength(base) > 80 ? "/tmp" : base, "pi-job-"));
}

export async function openCli(dir: string, sessionId: string, words: () => number, execute: (command: Command) => Promise<string>) {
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
        socket.end("+" + await execute(parse(JSON.parse(line), words())));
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
