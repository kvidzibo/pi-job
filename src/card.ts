import { FooterComponent, type ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { Container, isKeyRelease, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi, type Component } from "@earendil-works/pi-tui";
import { clock, elapsed, tail, type Job, type Jobs } from "./jobs.ts";

// Zero-width delimiter to find our status in the footer. Pi Child uses U+2062.
export const statusMark = "\u2063";
const key = "pi-job-card";

type Hit = { id?: number; y: number; x: number; end: number };

export function renderCard(theme: ExtensionUIContext["theme"], width: number, height: number, jobs: Job[], confirming?: number) {
  const lines: string[] = [];
  const hits: Hit[] = [];
  const space = width - 2;
  function row(left: string, right = "", id?: number) {
    const x = space - visibleWidth(right);
    if (right) hits.push({ id, y: lines.length, x: x + 1, end: space + 1 });
    lines.push(" " + truncateToWidth(left, right ? Math.max(0, x - 1) : space, "…", !!right) + (right && " " + right));
  }
  const rule = () => { lines.push(" " + theme.fg("dim", "─".repeat(space))); };
  if (space < 24) return { lines, hits };
  const dot = theme.fg("dim", "  ·  ");
  row(theme.bold("Jobs") + theme.fg("accent", "  " + jobs.length), theme.fg("muted", "Esc  close"));
  rule();
  // Drop detail rather than jobs when space runs out.
  const room = Math.floor((height - 2) / jobs.length);
  const count = Math.max(0, Math.min(3, room - 4));
  for (const [i, job] of jobs.entries()) {
    if (room < 1 && lines.length === height - 1 && i < jobs.length - 1) {
      // These need `/pi-job cancel ID`, so never cut an ID off.
      const rest = "Also running: " + jobs.slice(i).map(({ id }) => "#" + id).join(" ");
      for (const line of wrapTextWithAnsi(rest, space)) row(theme.fg("muted", line));
      break;
    }
    const button = job.stop || job.endedAt !== undefined ? "" : theme.fg("error", confirming === job.id ? "[ Confirm cancel ]" : "[ Cancel ]");
    row(theme.bold("#" + job.id) + "  " + (button ? theme.fg("accent", "● running") : theme.fg("warning", "● stopping")) + dot +
      theme.fg("text", clock(elapsed(job))) + dot + theme.fg("muted", `limit ${job.minutes}m`), button, job.id);
    if (room < 2) continue;
    row("    " + theme.fg("text", "$ " + job.command.replace(/\s+/g, " ")));
    if (room < 4) continue;
    for (const line of count ? tail(job.log, count, 8192) : []) row(theme.fg("dim", "    │ ") + theme.fg("muted", line));
    row(theme.fg("dim", "    " + job.log));
    rule();
  }
  return { lines, hits };
}

export function card(ui: ExtensionUIContext, jobs: Jobs, cancel: (id: number) => void) {
  let toggle = () => {};
  ui.setWidget(key, tui => {
    let open = false, disposed = false;
    let hits: Hit[] = [];
    let pressed: Hit | undefined;
    let confirming: number | undefined;
    let ticker: NodeJS.Timeout | undefined, reset: NodeJS.Timeout | undefined;
    toggle = () => {
      open = !open && jobs.running.length > 0;
      confirming = undefined;
      clearInterval(ticker);
      if (open) ticker = setInterval(() => tui.requestRender(), 1000).unref();
      tui.requestRender();
    };
    // setStatus is text-only, so listen on the container around Pi's footer.
    const dock = tui.children.at(-1);
    const previous = dock?.handleMouse;
    const click: Component["handleMouse"] = function (event) {
      if (!disposed && dock instanceof Container && dock.children[0] instanceof FooterComponent && !tui.hasOverlay() &&
          event.type === "click" && event.button === "left") {
        const [before, status] = dock.render(event.width)[event.y]?.split(statusMark) ?? [];
        const start = visibleWidth(before ?? "");
        if (status && event.x >= start && event.x < start + visibleWidth(status)) {
          toggle();
          return { handled: true };
        }
      }
      return previous?.call(dock, event);
    };
    if (dock) dock.handleMouse = click;
    // Dialogs replace the prompt, so leave their Esc alone.
    function prompting() {
      const slot = tui.children.at(-3);
      const prompt = slot instanceof Container && slot.children[0];
      return !tui.hasOverlay() && !!prompt && "onSubmit" in prompt &&
        !("isShowingAutocomplete" in prompt && typeof prompt.isShowingAutocomplete === "function" && prompt.isShowingAutocomplete());
    }
    const unsubscribe = ui.onTerminalInput(data => {
      if (!open || isKeyRelease(data) || !matchesKey(data, "escape") || !prompting()) return;
      toggle();
      return { consume: true };
    });
    return {
      invalidate() {},
      dispose() {
        disposed = true;
        clearInterval(ticker);
        clearTimeout(reset);
        unsubscribe();
        if (dock?.handleMouse === click) dock.handleMouse = previous;
      },
      handleMouse(event) {
        if (!open || event.button !== "left" || (event.type !== "press" && event.type !== "click")) return;
        const hit = hits.find(h => h.y === event.y && event.x >= h.x && event.x < h.end);
        if (event.type === "press") pressed = hit;
        // The list can move under the pointer between press and click.
        else if (hit && pressed && hit.id === pressed.id) {
          const { id } = hit;
          if (id === undefined) toggle();
          else if (confirming === id) {
            confirming = undefined;
            cancel(id);
          } else {
            confirming = id;
            clearTimeout(reset);
            reset = setTimeout(() => { confirming = undefined; tui.requestRender(); }, 5000).unref();
          }
          tui.requestRender();
        }
        if (hit) return { handled: true };
      },
      render(width) {
        // An empty list would only swallow the next Esc.
        if (open && !jobs.running.length) toggle();
        if (!open) return [];
        const result = renderCard(ui.theme, width, Math.max(8, Math.floor(tui.terminal.rows / 2)), jobs.running, confirming);
        hits = result.hits;
        return result.lines;
      },
    };
  });
  return { toggle: () => toggle(), clear: () => ui.setWidget(key, undefined) };
}
