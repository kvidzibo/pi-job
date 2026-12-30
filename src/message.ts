import type { MessageRenderer, ThemeColor } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import { clock, elapsed, outcome, readTail, result, shorten, type Job } from "./jobs.ts";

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

export const renderReport: MessageRenderer<Details> = ({ details }, { expanded, outputPad }, theme) => {
  if (!details?.lines) return;
  const [color, icon]: [ThemeColor, string] = details.ok ? ["success", "✓"] : details.stopped || details.running ? ["warning", "⚠"] : ["error", "×"];
  const shown = expanded ? details.lines : details.lines.slice(-5);
  const box = new Box(outputPad, 1, text => theme.bg("customMessageBg", text));
  box.addChild(new Text([
    theme.fg("customMessageLabel", theme.bold("[pi-job]")) + "  " + theme.fg("text", theme.bold("#" + details.id)) + "  " +
      theme.fg(color, `${icon} ${details.outcome}`) + theme.fg("dim", "  ·  ") + theme.fg("text", details.running ? `running ${details.duration}` : details.duration),
    ...(details.description ? [theme.fg("text", details.description)] : []),
    theme.fg(details.description ? "muted" : "text", "$ " + details.command),
    "",
    ...shown.map(line => theme.fg("muted", line)),
    theme.fg("dim", details.log),
  ].join("\n"), 0, 0));
  return box;
};
