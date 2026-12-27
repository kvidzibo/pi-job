import type { MessageRenderer, ThemeColor } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import { clock, elapsed, outcome, result, tail, type Job } from "./jobs.ts";

interface Details { id: number; command: string; log: string; outcome: string; duration: string; ok: boolean; stopped: boolean; lines: string[] }

export function report(job: Job, count: number) {
  const lines = tail(job.log, count);
  const details: Details = { id: job.id, command: job.command, log: job.log, outcome: outcome(job),
    duration: clock(elapsed(job)), ok: result(job) === "completed", stopped: result(job) === "stopped", lines };
  // Pi sends custom messages as user text, so keep the log inside its boundary.
  const output = lines.join("\n").replace(/<(?=\/?untrusted-job-output\b)/gi, "&lt;");
  const content = `Background job #${job.id} ended: ${details.outcome} after ${details.duration}.\n` +
    `Command: ${job.command}\nLog: ${job.log}\n` + (lines.length
    ? `Last ${lines.length === 1 ? "line" : lines.length + " lines"}:\n<untrusted-job-output>\n${output}\n</untrusted-job-output>` : "No output.");
  return { content, details };
}

export const renderReport: MessageRenderer<Details> = ({ details }, { expanded, outputPad }, theme) => {
  if (!details?.lines) return;
  const [color, icon]: [ThemeColor, string] = details.ok ? ["success", "✓"] : details.stopped ? ["warning", "⚠"] : ["error", "×"];
  const shown = expanded ? details.lines : details.lines.slice(-5);
  const box = new Box(outputPad, 1, text => theme.bg("customMessageBg", text));
  box.addChild(new Text([
    theme.fg("customMessageLabel", theme.bold("[pi-job]")) + "  " + theme.fg("text", theme.bold("#" + details.id)) + "  " +
      theme.fg(color, `${icon} ${details.outcome}`) + theme.fg("dim", "  ·  ") + theme.fg("text", details.duration),
    theme.fg("text", "$ " + details.command),
    "",
    ...shown.map(line => theme.fg("muted", line)),
    theme.fg("dim", details.log),
  ].join("\n"), 0, 0));
  return box;
};
