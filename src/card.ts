import { FooterComponent, type ExtensionUIContext, type ThemeColor } from "@earendil-works/pi-coding-agent";
import { Container, isKeyRelease, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi, type Component } from "@earendil-works/pi-tui";
import type { View } from "./config.ts";
import { clock, elapsed, outcome, plain, result, tail, type Job, type Jobs } from "./jobs.ts";

// Zero-width delimiter for hit testing. Pi Child uses U+2062 and Pi Context uses U+2063.
export const statusMark = "\u2064";
const key = "pi-job-card";

type Hit = { op: "open" | "close" | "cancel" | "expand"; id: number; y: number; x: number; end: number };
type Theme = ExtensionUIContext["theme"];

// A finished log no longer changes.
const tails = new WeakMap<Job, string[]>();
function lastLines(job: Job, count: number, live: boolean) {
  if (live) return tail(job.log, count, 8192);
  let lines = tails.get(job);
  if (!lines) tails.set(job, lines = tail(job.log, 5, 8192));
  return lines.slice(-count);
}

/** Dimmed when a description says what the job is for. */
const command = (theme: Theme, job: Job) => theme.fg(job.description ? "muted" : "text", "$ " + plain(job.command));

function state(job: Job, live: boolean): [ThemeColor, string] {
  if (live) return job.stop || job.endedAt !== undefined ? ["warning", "● stopping"] : ["accent", "● running"];
  switch (result(job)) {
    case "completed": return ["success", "✓ completed"];
    case "failed": return ["error", "× failed"];
    default: return ["warning", job.stop === "limit" ? "⚠ time limit" : "⚠ cancelled"];
  }
}

interface Options { view: View; expanded?: Set<number>; confirming?: number; offset?: number }

export function renderCard(theme: Theme, width: number, height: number, { running, finished }: Pick<Jobs, "running" | "finished">,
  { view, expanded, confirming, offset = 0 }: Options) {
  const lines: string[] = [];
  let hits: Hit[] = [];
  const space = width - 2;
  if (space < 24) return { lines, hits, offset: 0, maxOffset: 0 };
  /** Clicking `right`, or the whole row without it, triggers `hit`. */
  function row(left: string, right = "", hit?: Pick<Hit, "op" | "id">) {
    const x = space - visibleWidth(right);
    if (hit) hits.push({ ...hit, y: lines.length, x: right ? x + 1 : 0, end: space + 1 });
    lines.push(" " + truncateToWidth(left, right ? Math.max(0, x - 1) : space, "…", !!right) + (right && " " + right));
  }
  const rule = () => { lines.push(" " + theme.fg("dim", "─".repeat(space))); };
  const dot = theme.fg("dim", "  ·  ");
  const live = new Set(running);
  const all = [...running, ...finished].sort((a, b) => Number(live.has(b)) - Number(live.has(a)) || b.id - a.id);
  const idWidth = Math.max(...all.map(({ id }) => String(id).length)) + 1;
  const why = (job: Job) => !live.has(job) && result(job) === "failed" ? theme.fg("muted", outcome(job)) : "";
  function log(job: Job, count: number, indent = "    ") {
    for (const line of lastLines(job, count, live.has(job))) row(indent + theme.fg("dim", "│ ") + theme.fg("muted", line));
  }
  /** A row that ends with the job's cancel button, if it can be cancelled. */
  function cancellable(job: Job, left: string, name = "") {
    if (!live.has(job) || job.stop || job.endedAt !== undefined) return row(left);
    row(left, theme.fg("error", `[ ${confirming === job.id ? "Confirm cancel" : "Cancel"}${name} ]`), { op: "cancel", id: job.id });
  }
  function details(job: Job) {
    const [color, word] = state(job, live.has(job));
    cancellable(job, [theme.bold("#" + job.id) + "  " + theme.fg(color, word), theme.fg("text", clock(elapsed(job))),
      live.has(job) ? theme.fg("muted", `limit ${job.minutes}m`) : why(job)].filter(Boolean).join(dot));
    for (const line of job.description ? wrapTextWithAnsi(job.description, space - 4) : []) row("    " + theme.fg("text", line));
    row("    " + command(theme, job));
    log(job, live.has(job) || result(job) === "failed" ? 2 : 1);
  }
  function summary(job: Job, prefix = "", hit?: Pick<Hit, "op" | "id">, open = false) {
    const [color, word] = state(job, live.has(job));
    const left = prefix + theme.bold(("#" + job.id).padEnd(idWidth)) + "  " + theme.fg(color, word.padEnd(12)) + " " +
      theme.fg("text", clock(elapsed(job)).padStart(7)) + "   ";
    const reason = why(job) && "  " + why(job);
    const text = job.description ?? plain(job.command);
    if (open && job.description) {
      // Continue below at the indent of the other details, which leaves more room.
      const beside = space - visibleWidth(left);
      const first = beside < 8 ? "" : wrapTextWithAnsi(text, beside)[0];
      const lines = [left + theme.fg("text", first)];
      const rest = text.slice(first.length).trim();
      for (const line of rest ? wrapTextWithAnsi(rest, space - 6) : []) lines.push("      " + theme.fg("text", line));
      if (visibleWidth(lines.at(-1) + reason) <= space) lines.push(lines.pop() + reason);
      else lines.push("      " + why(job));
      return lines.forEach((line, i) => row(line, "", i ? undefined : hit));
    }
    // Shorten the text rather than the reason.
    const room = Math.max(8, space - visibleWidth(left) - visibleWidth(reason));
    row(left + theme.fg("text", truncateToWidth(text, room, "…")) + reason, "", hit);
  }

  for (const [i, job] of all.entries()) {
    if (view === "compact") {
      const open = expanded?.has(job.id);
      summary(job, theme.fg("dim", open ? "▾ " : "▸ "), { op: "expand", id: job.id }, open);
      if (!open) continue;
      if (job.description) row("      " + command(theme, job));
      log(job, 5, "      ");
      cancellable(job, theme.fg("dim", "      " + job.log), " #" + job.id);
    } else if (view === "detailed" || live.has(job)) {
      details(job);
      if (i < all.length - 1) rule();
    } else {
      summary(job);
      if (result(job) === "failed") log(job, 1);
    }
  }

  const body = lines.splice(0);
  const room = height - 2;
  const maxOffset = Math.max(0, body.length - room);
  offset = Math.min(offset, maxOffset);
  hits = hits.filter(({ y }) => y >= offset && y < offset + room).map(hit => ({ ...hit, y: hit.y - offset + 2 }));
  row(theme.bold("Jobs") + theme.fg("accent", `  ${all.length}${maxOffset ? " ↕" : ""}`) +
    (running.length ? theme.fg("muted", `   ${running.length} running · ${finished.length} finished`) : ""),
  theme.fg("muted", "Esc  close"), { op: "close", id: 0 });
  rule();
  return { lines: [...lines, ...body.slice(offset, offset + room)], hits, offset, maxOffset };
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
    const button = clickable && !job.stop && job.endedAt === undefined ? confirming === job.id ? "[ Confirm cancel ]" : "[ Cancel ]" : "";
    row();
    if (button) hits.push({ op: "cancel", id: job.id, y: lines.length, x: width - 1 - button.length, end: width - 1 });
    row(theme.fg("customMessageLabel", theme.bold("[job]")) + " " + theme.fg(color, theme.bold(word.replace(/[a-z]/, c => c.toUpperCase()))) +
      dot + theme.fg("text", "#" + job.id) + dot + theme.fg("text", clock(elapsed(job))) + dot + theme.fg("muted", `limit ${job.minutes}m`),
    button && theme.fg("error", button));
    for (const line of describe(job)) row(theme.fg("text", line));
    row(command(theme, job));
    row(theme.fg("muted", lastLines(job, 1, true)[0] ?? "No output yet"));
    row();
  }
  const more = running.length - shown.length;
  if (more) {
    hits.push({ op: "open", id: 0, y: lines.length, x: 0, end: width });
    lines.push(" " + theme.fg("muted", `+${more} more running`));
  }
  return { lines, hits };
}

export function card(ui: ExtensionUIContext, jobs: Jobs, cancel: (id: number) => void, view: () => View) {
  let toggle = () => {}, update = () => {};
  ui.setWidget(key, tui => {
    let open = false, disposed = false;
    let offset = 0, maxOffset = 0;
    const expanded = new Set<number>();
    let hits: Hit[] = [];
    let pressed: Hit | undefined;
    let confirming: number | undefined;
    let ticker: NodeJS.Timeout | undefined, reset: NodeJS.Timeout | undefined;
    update = () => {
      clearInterval(ticker);
      if (open || jobs.running.length) ticker = setInterval(() => tui.requestRender(), 1000).unref();
      tui.requestRender();
    };
    toggle = () => {
      open = !open && jobs.running.length + jobs.finished.length > 0;
      confirming = undefined;
      offset = 0;
      expanded.clear();
      update();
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
    function scroll(rows: number) {
      offset = Math.max(0, Math.min(maxOffset, offset + rows));
      tui.requestRender();
    }
    // Dialogs replace the prompt, so leave their Esc alone.
    function prompting() {
      const slot = tui.children.at(-3);
      const prompt = slot instanceof Container && slot.children[0];
      return !tui.hasOverlay() && !!prompt && "onSubmit" in prompt &&
        !("isShowingAutocomplete" in prompt && typeof prompt.isShowingAutocomplete === "function" && prompt.isShowingAutocomplete());
    }
    const unsubscribe = ui.onTerminalInput(data => {
      if (!open || isKeyRelease(data)) return;
      const page = !maxOffset ? 0 : matchesKey(data, "pageUp") ? -1 : matchesKey(data, "pageDown") ? 1 : 0;
      if ((!page && !matchesKey(data, "escape")) || !prompting()) return;
      if (page) scroll(page * 5);
      else toggle();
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
        if (open && event.type === "wheel" && event.wheelDelta && maxOffset) {
          scroll(Math.sign(event.wheelDelta));
          return { handled: true };
        }
        if (event.button !== "left" || (event.type !== "press" && event.type !== "click")) return;
        const hit = hits.find(h => h.y === event.y && event.x >= h.x && event.x < h.end);
        if (event.type === "press") pressed = hit;
        // The list can move under the pointer between press and click.
        else if (hit && pressed && hit.op === pressed.op && hit.id === pressed.id) {
          const { op, id } = hit;
          if (op === "close" || op === "open") toggle();
          else if (op === "expand") {
            if (!expanded.delete(id)) expanded.add(id);
          } else if (confirming === id) {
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
        const height = Math.max(8, Math.floor(tui.terminal.rows / 2));
        if (!open) {
          const cards = renderRunning(ui.theme, width, height, jobs.running, { confirming, clickable: tui.mode !== "regular" });
          hits = cards.hits;
          return cards.lines;
        }
        const card = renderCard(ui.theme, width, height, jobs,
          { view: view(), expanded, confirming, offset });
        ({ hits, offset, maxOffset } = card);
        return card.lines;
      },
    };
  });
  return { toggle: () => toggle(), update: () => update(), clear: () => ui.setWidget(key, undefined) };
}
