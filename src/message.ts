import { homedir } from "node:os";
import { pathToFileURL } from "node:url";
import type { ExtensionUIContext, MessageRenderer, ThemeColor } from "@earendil-works/pi-coding-agent";
import { Box, getCapabilities, hyperlink, Text, truncateToWidth } from "@earendil-works/pi-tui";
import { clock, elapsed, outcome, plain, readTail, result, shorten, type Job } from "./jobs.ts";

interface Details { id: number; command: string; description?: string; log: string; outcome: string; duration: string; ok: boolean; stopped: boolean; running?: boolean; lines: string[] }

export function report(job: Job, count: number, quiet?: number) {
  const { lines: full, omitted } = readTail(job.log, count);
  const lines = full.map(line => shorten(line));
  const running = quiet !== undefined;
  const details: Details = { id: job.id, command: job.command, description: job.description, log: job.log, running,
    outcome: running ? `no new output for ${clock(quiet)}` : outcome(job),
    duration: clock(elapsed(job)), ok: result(job) === "completed", stopped: result(job) === "stopped", lines };
  // The last line often holds the whole result, such as a JSON summary.
  const shown = [...lines.slice(0, -1), ...full.slice(-1).map(line => shorten(line, 4000))];
  // Pi sends custom messages as user text, so keep the log inside its boundary.
  const output = shown.join("\n").replace(/<(?=\/?untrusted-job-output\b)/gi, "&lt;");
  const status = running
    ? `has been running for ${details.duration} with ${details.outcome}. Check whether it's stuck. If it's making progress, leave it running.`
    : `ended: ${details.outcome} after ${details.duration}.`;
  const content = `Background job #${job.id} ${status}\n` +
    `Command: ${job.command}\nLog: ${job.log}\n` + (lines.length
    ? `Last ${lines.length === 1 ? "line" : lines.length + " lines"}${omitted ? " (earlier output left out, see the log)" : ""}:\n<untrusted-job-output>\n${output}\n</untrusted-job-output>` : omitted ? "Only blank output at the end, see the log for earlier output." : "No output.");
  return { content, details };
}

/** A path that opens with a click where the terminal allows it, like the paths of Pi's own tools. */
export function logLink(theme: ExtensionUIContext["theme"], path: string) {
  const home = homedir() + "/";
  const text = theme.fg("accent", path.startsWith(home) ? "~/" + path.slice(home.length) : path);
  return getCapabilities().hyperlinks ? hyperlink(text, pathToFileURL(path).href) : text;
}

export const renderReport: MessageRenderer<Details> = ({ details }, { expanded, outputPad, keyHint }, theme) => {
  if (!details?.lines) return;
  const [color, icon]: [ThemeColor, string] = details.ok ? ["success", "✓"] : details.stopped || details.running ? ["warning", "⚠"] : ["error", "×"];
  // A success needs one look, so its command and log path wait until it's expanded.
  const brief = details.ok && !expanded;
  const shown = expanded ? details.lines : brief ? details.lines.filter(line => line.trim()).slice(-1) : details.lines.slice(-5);
  const hidden = details.lines.length - shown.length;
  const more = theme.fg("muted", hidden ? `... (${hidden} earlier line${hidden === 1 ? "" : "s"}, ` : "... (") + keyHint("app.tools.expand", "to expand") + theme.fg("muted", ")");
  const box = new Box(outputPad, 1, text => theme.bg("customMessageBg", text));
  box.addChild(new Text([
    theme.fg("customMessageLabel", theme.bold("[pi-job]")) + "  " + theme.fg("text", theme.bold("#" + details.id)) + "  " +
      theme.fg(color, `${icon} ${details.outcome}`) + theme.fg("dim", "  ·  ") + theme.fg("text", details.running ? `running ${details.duration}` : details.duration),
    ...(details.description ? [theme.fg("text", details.description)] : []),
    ...(brief ? [] : [theme.fg(details.description ? "muted" : "text", "$ " + details.command), "",
      ...(hidden ? [more] : []), ...shown.map(line => theme.fg("muted", line)), logLink(theme, details.log)]),
  ].join("\n"), 0, 0));
  if (brief) {
    // One row each, however long they are.
    const rows = [...(details.description ? [] : [theme.fg("text", "$ " + plain(details.command))]), more, ...shown.map(line => theme.fg("muted", line))];
    box.addChild({ invalidate() {}, // The reset around "…" would also end the box's background.
      render: width => rows.map(row => truncateToWidth(row, width, "…").replaceAll("\x1b[0m", "\x1b[22;39m")) });
  }
  return box;
};
