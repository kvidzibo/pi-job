export const barLabels = {
  indicator: "Indicator",
  totalTime: "Total time",
  completed: "Completed",
  failed: "Failed",
  stopped: "Stopped",
};
export type BarId = keyof typeof barLabels;
export const formats = ["off", "short", "long"] as const;
export type BarItem = { id: BarId; format: typeof formats[number] };

const layout = (format: BarItem["format"]) => (Object.keys(barLabels) as BarId[]).map(id => ({ id, format }));
export const defaultBar: BarItem[] = layout("short");

export function readBar(value: unknown): BarItem[] {
  if (value === false) return layout("off"); // Version 0.1 had a single switch.
  if (!Array.isArray(value)) return defaultBar;
  const remaining = new Set(defaultBar.map(item => item.id));
  const items: BarItem[] = [];
  for (const item of value) {
    if (item?.id === "running" || item?.id === "elapsed") continue; // Shown until version 0.3.
    if (!remaining.delete(item?.id) || !formats.includes(item.format)) return defaultBar;
    items.push({ id: item.id, format: item.format });
  }
  return remaining.size ? defaultBar : items;
}

const long: Record<BarId, (value: string) => string> = {
  indicator: value => value + " Jobs",
  totalTime: value => "Total time " + value,
  completed: value => value + " completed",
  failed: value => value + " failed",
  stopped: value => value + " stopped",
};

export const gap = "\u00a0\u00a0"; // Pi collapses ASCII spaces in setStatus.

export function formatItem({ id, format }: BarItem, value: string, totalJobs: number) {
  if (format === "off") return "";
  const text = format === "long" ? long[id](value) : value;
  return id === "totalTime" ? totalJobs + gap + text : text;
}

const samples: Record<BarId, string> = {
  indicator: "◷", totalTime: "32:35", completed: "✔ 4", failed: "✘ 1", stopped: "⚠ 1",
};
export const example = (item: BarItem) => formatItem(item, samples[item.id], 6) || "—";
