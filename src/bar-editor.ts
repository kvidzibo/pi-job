import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, matchesKey, truncateToWidth, wrapTextWithAnsi, type Component } from "@earendil-works/pi-tui";
import { barLabels, example, formats, type BarItem } from "./bar.ts";

const names = { off: "Off", short: "Short", long: "Long" };

/** Works like Pi Child's bottom bar editor. */
export function barEditor(theme: ExtensionUIContext["theme"], current: BarItem[], preview: (items: BarItem[]) => void,
  done: (items?: BarItem[]) => void): Component {
  let items = current;
  let selected = 0;
  return {
    invalidate() {},
    handleInput(data) {
      if (isKeyRelease(data)) return;
      if (matchesKey(data, "enter")) return done(items);
      if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) return done();
      const move = matchesKey(data, "alt+up") || matchesKey(data, "-") ? -1 : matchesKey(data, "alt+down") || matchesKey(data, "+") ? 1 : 0;
      const step = move || (matchesKey(data, "up") ? -1 : matchesKey(data, "down") ? 1 : 0);
      const change = matchesKey(data, "left") ? -1 : matchesKey(data, "right") ? 1 : 0;
      const item = items[selected];
      if (step) {
        const next = selected + step;
        if (!items[next]) return;
        if (move) items = items.with(selected, items[next]).with(next, item);
        selected = next;
      } else {
        const format = change && formats[formats.indexOf(item.format) + change];
        if (!format) return;
        items = items.with(selected, { ...item, format });
      }
      if (move || change) preview(items);
    },
    render(width) {
      const rows = items.map((item, i) => {
        const active = i === selected;
        const choices = formats.map(format => {
          const cell = ` ${names[format]} `;
          return item.format === format ? theme.bg("selectedBg", theme.fg("accent", theme.bold(cell))) : theme.fg("muted", cell);
        }).join(" ");
        return theme.fg(active ? "accent" : "text", (active ? "→ " : "  ") + barLabels[item.id].padEnd(14)) + choices +
          "  " + theme.fg("muted", example(item));
      });
      const help = "↑↓ item  ←→ format  Alt+↑↓ (-/+) move  Enter save  Esc cancel";
      return [...rows, "", ...wrapTextWithAnsi(theme.fg("dim", help), Math.max(1, width - 2)).map(line => "  " + line)]
        .map(line => truncateToWidth(line, width, "…"));
    },
  };
}
