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
    const { theme } = ui;
    function count(id: "completed" | "failed" | "stopped", color: ThemeColor, glyph: string) {
      const total = finished.filter(job => result(job) === id).length;
      return total && icon.render(color, glyph) + " " + theme.fg("text", String(total));
    }
    const values: Record<BarId, () => string | number | false> = {
      indicator: () => icon.render(running.length ? "accent" : "muted", "◷"),
      running: () => running.length && theme.fg("text", String(running.length)),
      elapsed: () => running.length && theme.fg("accent", clock(Math.max(...running.map(elapsed)))),
      totalTime: () => !running.length && theme.fg("text", clock(finished.reduce((sum, job) => sum + elapsed(job), 0))),
      completed: () => count("completed", "success", "✔"),
      failed: () => count("failed", "error", "✘"),
      stopped: () => count("stopped", "warning", "⚠"),
    };
    let line = "", previous: BarId | undefined;
    if (running.length + finished.length) for (const item of layout) {
      // Rendering an icon uploads it, so skip hidden ones.
      const value = item.format !== "off" && values[item.id]();
      if (!value) continue;
      line += (line && (previous === "indicator" ? " " : gap)) + formatItem(item, String(value));
      previous = item.id;
    }
    return line ? statusMark + line + statusMark : undefined;
  }

  function paint() {
    clearInterval(timer);
    if (jobs.running.length && layout.some(item => item.format !== "off")) timer = setInterval(paint, 1000).unref();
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
