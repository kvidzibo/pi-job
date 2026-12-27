import type { ExtensionUIContext, ThemeColor } from "@earendil-works/pi-coding-agent";
import { formatItem, type BarId, type BarItem } from "./bar.ts";
import { statusMark } from "./card.ts";
import { icons } from "./icons.ts";
import { clock, elapsed, result, type Jobs } from "./jobs.ts";

const key = "pi-job";
const gap = "\u00a0\u00a0"; // Pi collapses ASCII spaces in setStatus.

export function footer(ui: ExtensionUIContext, jobs: Jobs, layout: BarItem[]) {
  const icon = icons(ui);
  let status: string | undefined, timer: NodeJS.Timeout | undefined;

  function text() {
    const { running, finished } = jobs;
    if (!running.length && !finished.length) return;
    const { theme } = ui;
    const values: Partial<Record<BarId, string>> = { indicator: icon.render(running.length ? "accent" : "muted", "◷") };
    if (running.length) {
      values.running = theme.fg("text", String(running.length));
      values.elapsed = theme.fg("accent", clock(Math.max(...running.map(elapsed))));
    } else values.totalTime = theme.fg("text", clock(finished.reduce((sum, job) => sum + elapsed(job), 0)));
    for (const [id, color, glyph] of [["completed", "success", "✔"], ["failed", "error", "✘"], ["stopped", "warning", "⚠"]] satisfies [BarId, ThemeColor, string][]) {
      const count = finished.filter(job => result(job) === id).length;
      if (count) values[id] = icon.render(color, glyph) + " " + theme.fg("text", String(count));
    }
    let line = "", previous: BarId | undefined;
    for (const item of layout) {
      const part = values[item.id] && formatItem(item, values[item.id]!);
      if (!part) continue;
      line += (line && (previous === "indicator" ? " " : gap)) + part;
      previous = item.id;
    }
    return line ? statusMark + line + statusMark : undefined;
  }

  function paint() {
    clearInterval(timer);
    if (jobs.running.length) timer = setInterval(paint, 1000).unref();
    const next = text();
    if (next === status) return;
    status = next;
    ui.setStatus(key, next);
  }

  return {
    paint,
    setLayout(items: BarItem[]) {
      layout = items;
      paint();
    },
    clear() {
      clearInterval(timer);
      ui.setStatus(key, undefined);
      icon.clear();
    },
  };
}
