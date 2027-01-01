import { FooterComponent, type ExtensionUIContext, type ThemeColor } from "@earendil-works/pi-coding-agent";
import { Container, truncateToWidth, visibleWidth, wrapTextWithAnsi, type Component } from "@earendil-works/pi-tui";
import { active, clock, elapsed, outcome, plain, quiet, result, tail, type Job, type Jobs } from "./jobs.ts";
import type { jobList } from "./list.ts";

// Zero-width delimiter for hit testing. Pi Child uses U+2062 and Pi Context uses U+2063.
export const statusMark = "\u2064";
const key = "pi-job-card";

type Hit = { op: "list" | "log" | "cancel"; id: number; y: number; x: number; end: number };
type Theme = ExtensionUIContext["theme"];

export function state(job: Job, live: boolean): [ThemeColor, string] {
  if (live) return active(job) ? ["accent", "● running"] : ["warning", "● stopping"];
  switch (result(job)) {
    case "completed": return ["success", "✓ completed"];
    case "failed": return ["error", "× failed"];
    default: return ["warning", job.stop === "limit" ? "⚠ time limit" : "⚠ cancelled"];
  }
}

/** Why a job failed, or how long a running one has printed nothing. */
export function remark(theme: Theme, job: Job, live: boolean) {
  if (!live) return result(job) === "failed" ? theme.fg("muted", outcome(job)) : "";
  const silence = active(job) ? quiet(job) : 0;
  return silence < 60_000 ? "" : theme.fg("warning", `no output for ${clock(silence)}`);
}

/** Cards for running jobs, oldest first so they keep their place when another starts. */
export function renderRunning(theme: Theme, width: number, height: number, running: Job[],
  { confirming, clickable = true }: { confirming?: number; clickable?: boolean } = {}) {
  const lines: string[] = [];
  const hits: Hit[] = [];
  const space = width - 2;
  if (space < 24) return { lines, hits };
  function describe({ description }: Job) {
    const [first, ...rest] = description ? wrapTextWithAnsi(description, space) : [];
    return rest.length ? [first, rest.join(" ")] : first ? [first] : [];
  }
  const shown = running.slice(0, 2);
  if (height < 12 + shown.flatMap(describe).length) shown.splice(1);
  const dot = theme.fg("muted", " · ");
  for (const job of shown) {
    if (lines.length) lines.push("");
    function row(left = "", right = "") {
      const room = space - (right ? visibleWidth(right) + 1 : 0);
      // The reset around "…" would also end the card's background.
      const text = truncateToWidth(left, room, "…", true).replaceAll("\x1b[0m", "\x1b[22;39m");
      lines.push(theme.bg("toolPendingBg", " " + text + (right && " " + right) + " "));
    }
    const [color, word] = state(job, true);
    const buttons: [Hit["op"], ThemeColor, string][] = !clickable || !active(job) ? [] : [
      ...(space > 50 ? [["log", "accent", "[ Log ]"] as [Hit["op"], ThemeColor, string]] : []),
      ["cancel", "error", confirming === job.id ? `[ Confirm cancel #${job.id} ]` : "[ Cancel ]"],
    ];
    row();
    let x = width + 1 - buttons.reduce((sum, [, , text]) => sum + text.length + 2, 0);
    for (const [op, , text] of buttons) {
      hits.push({ op, id: job.id, y: lines.length, x, end: x + text.length });
      x += text.length + 2;
    }
    row(theme.fg("customMessageLabel", theme.bold("[job]")) + " " + theme.fg(color, theme.bold(word.replace(/[a-z]/, c => c.toUpperCase()))) +
      dot + theme.fg("text", "#" + job.id) + dot + theme.fg("text", clock(elapsed(job))) + dot + theme.fg("muted", `limit ${job.minutes}m`),
    buttons.map(([, color, text]) => theme.fg(color, text)).join("  "));
    for (const line of describe(job)) row(theme.fg("text", line));
    // Dimmed when a description says what the job is for.
    row(theme.fg(job.description ? "muted" : "text", "$ " + plain(job.command)));
    const [last] = tail(job.log, 1, 8192);
    row(theme.fg("muted", last ?? "No output yet"), last && remark(theme, job, true));
    row();
  }
  const more = running.length - shown.length;
  if (more) {
    hits.push({ op: "list", id: 0, y: lines.length, x: 0, end: width });
    lines.push(" " + theme.fg("muted", `+${more} more running`));
  }
  return { lines, hits };
}

export function card(ui: ExtensionUIContext, jobs: Jobs, cancel: (id: number) => void, list: ReturnType<typeof jobList>) {
  let update = () => {}, stopped = () => false;
  ui.setWidget(key, tui => {
    // Quitting stops Pi's display before the session. A signal doesn't.
    stopped = () => (tui as unknown as { stopped?: boolean }).stopped === true;
    let disposed = false;
    let hits: Hit[] = [];
    let pressed: Hit | undefined;
    let confirming: number | undefined;
    let ticker: NodeJS.Timeout | undefined, reset: NodeJS.Timeout | undefined;
    update = () => {
      clearInterval(ticker);
      if (jobs.running.length) ticker = setInterval(() => tui.requestRender(), 1000).unref();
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
          list.toggle();
          return { handled: true };
        }
      }
      return previous?.call(dock, event);
    };
    if (dock) dock.handleMouse = click;
    return {
      invalidate() {},
      dispose() {
        disposed = true;
        clearInterval(ticker);
        clearTimeout(reset);
        if (dock?.handleMouse === click) dock.handleMouse = previous;
      },
      handleMouse(event) {
        if (event.button !== "left" || (event.type !== "press" && event.type !== "click")) return;
        const hit = hits.find(h => h.y === event.y && event.x >= h.x && event.x < h.end);
        if (event.type === "press") pressed = hit;
        // The cards can move under the pointer between press and click.
        else if (hit && pressed && hit.op === pressed.op && hit.id === pressed.id) {
          const { op, id } = hit;
          if (op === "list") list.open();
          else if (op === "log") list.open(id);
          else if (confirming !== id) {
            confirming = id;
            clearTimeout(reset);
            reset = setTimeout(() => { confirming = undefined; tui.requestRender(); }, 5000).unref();
          } else if ((event.clickCount ?? 1) < 2) {
            // The second half of a double click isn't an answer.
            confirming = undefined;
            cancel(id);
          }
          tui.requestRender();
        }
        if (hit) return { handled: true };
      },
      render(width) {
        // The list shows the running jobs itself.
        if (list.shown) return [];
        const cards = renderRunning(ui.theme, width, Math.max(8, Math.floor(tui.terminal.rows / 2)), jobs.running, { confirming, clickable: tui.mode !== "regular" });
        hits = cards.hits;
        return cards.lines;
      },
    };
  });
  return { update: () => update(), stopped: () => stopped(), clear: () => ui.setWidget(key, undefined) };
}
