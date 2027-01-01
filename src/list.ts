import { statSync } from "node:fs";
import { DynamicBorder, type ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, isKeyRepeat, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi, type Component } from "@earendil-works/pi-tui";
import { remark, state } from "./card.ts";
import { active, clock, elapsed, plain, readTail, type Job, type Jobs } from "./jobs.ts";
import { logLink } from "./message.ts";

const maxBytes = 1 << 20;

/** The session's jobs in place of the prompt, with the log of each. */
export function jobList(ui: ExtensionUIContext, jobs: Jobs, cancel: (id: number) => void) {
  let close: (() => void) | undefined;

  /** Opens the list, or only the log of job `id`. */
  function open(id?: number) {
    void ui.custom<void>((tui, theme, _keys, done) => {
      const sorted = () => {
        const live = new Set(jobs.running);
        return [...jobs.running, ...jobs.finished].sort((a, b) => Number(live.has(b)) - Number(live.has(a)) || b.id - a.id);
      };
      let selected = id ?? sorted()[0]?.id, reading = id !== undefined;
      // The first visible row of the log. Without it, the view follows the end.
      let top: number | undefined, last = 0, page = 1, first = 0;
      let asking: number | undefined, expiry: NodeJS.Timeout | undefined;
      let rows = new Map<number, number>(), button: { x: number; y: number } | undefined;
      let log: { view: string; stamp: string; next: number; lines: string[]; omitted: boolean; rows: { n: number; text: string }[] } | undefined;
      const current = () => sorted().find(job => job.id === selected);
      const ticker = setInterval(() => tui.requestRender(), 1000).unref();
      const border = new DynamicBorder(text => theme.fg("border", text));
      const hint = (pairs: string[][]) => "  " + pairs.map(([key, text]) => theme.fg("dim", key) + " " + theme.fg("muted", text)).join("   ");

      function read(job: Job, width: number) {
        const view = `${job.id} ${width}`, started = performance.now();
        let stamp = "", cut = false;
        try {
          const { size, mtimeMs } = statSync(job.log);
          stamp = `${size} ${mtimeMs}`;
          cut = size > maxBytes;
        } catch { /* Shown as no output. */ }
        // New output would push the rows of a cut log away from under a reader who scrolled up.
        if (log?.view === view && (log.stamp === stamp || started < log.next || cut && top !== undefined)) return log;
        const { lines, omitted } = readTail(job.log, Infinity, maxBytes);
        const rows = lines.flatMap((line, i) =>
          (visibleWidth(line) > width ? wrapTextWithAnsi(line, width) : [line]).map(text => ({ n: i + 1, text })));
        // A large log can take a few hundred milliseconds, so spend at most a tenth of the time on it.
        const ended = performance.now();
        return log = { view, stamp, next: ended + 9 * (ended - started), lines, omitted, rows };
      }
      function ask(id?: number) {
        clearTimeout(expiry);
        asking = id;
        if (id !== undefined) expiry = setTimeout(() => { asking = undefined; tui.requestRender(); }, 5000).unref();
      }
      function stop(job = current()) {
        if (!job || !jobs.running.includes(job) || !active(job)) return;
        if (asking !== job.id) return ask(job.id);
        ask();
        cancel(job.id);
      }
      function move(step: number) {
        if (reading) {
          top = Math.max(0, Math.min(last, (top ?? last) + step));
          if (top === last) top = undefined;
          return;
        }
        const all = sorted(), at = all.findIndex(job => job.id === selected);
        selected = all[Math.max(0, Math.min(all.length - 1, at + step))]?.id;
        ask();
      }
      function show(open: boolean) {
        reading = open;
        top = undefined;
      }
      close = done;

      return {
        capturesViewportInput: true,
        invalidate() {},
        dispose() {
          close = undefined;
          clearInterval(ticker);
          clearTimeout(expiry);
        },
        handleInput(data) {
          if (isKeyRelease(data)) return;
          const keys = { up: -1, down: 1, pageUp: -page, pageDown: page, home: -Infinity, end: Infinity } as const;
          const step = Object.entries(keys).find(([key]) => matchesKey(data, key as keyof typeof keys))?.[1];
          if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
            if (asking !== undefined) ask();
            else if (reading && id === undefined) show(false);
            else return done();
          } else if (step !== undefined) move(step);
          else if (matchesKey(data, "x")) {
            // Holding the key isn't an answer.
            if (!isKeyRepeat(data)) stop();
          }
          else if (matchesKey(data, "enter") && !reading) show(true);
          tui.requestRender();
        },
        handleMouse(event) {
          const pressed = event.button === "left" && button && event.y === button.y && event.x >= button.x;
          // Without the press, Pi counts clicks per word, and asking changes the word under the pointer.
          if (event.type === "press" && pressed) return { handled: true };
          if (event.type === "wheel" && event.wheelDelta) move(reading ? event.wheelDelta : Math.sign(event.wheelDelta));
          else if (event.type !== "click" || event.button !== "left") return;
          else if (pressed) {
            if ((event.clickCount ?? 1) < 2) stop();
          } else {
            const row = rows.get(event.y);
            if (row === undefined) return;
            if (row === selected) show(true);
            else {
              selected = row;
              ask();
            }
          }
          tui.requestRender();
          return { handled: true };
        },
        render(width) {
          const space = width - 2, height = Math.max(8, Math.floor(tui.terminal.rows * 0.65));
          const all = sorted(), live = new Set(jobs.running), job = current();
          const out = [...border.render(width)];
          rows = new Map();
          button = undefined;
          function add(left = "", right = "") {
            right = truncateToWidth(right, space, "…");
            const room = Math.max(0, space - (right ? visibleWidth(right) + 1 : 0));
            out.push(" " + truncateToWidth(left, room, "…", !!right) + (right && " " + right));
          }
          if (!job) return [...out, " No jobs yet.", ...border.render(width)];
          const stoppable = live.has(job) && active(job), sure = asking === job.id;
          // In regular mode, the mouse belongs to the terminal.
          const label = stoppable && tui.mode !== "regular" ? theme.fg("error", sure ? `[ Confirm cancel #${job.id} ]` : "[ Cancel ]") : "";
          function withButton(left: string) {
            if (label) button = { x: width - 1 - visibleWidth(label), y: out.length };
            add(left, label);
          }
          const stopHint = stoppable ? [["x", sure ? `again to cancel #${job.id}` : "cancel job"]] : [];
          /** Leaves the rest in the last row, where `add` cuts it. */
          function wrapped(text: string, max: number) {
            const lines = wrapTextWithAnsi(text, space - 2);
            return lines.length > max ? [...lines.slice(0, max - 1), lines.slice(max - 1).join(" ")] : lines;
          }

          if (reading) {
            const [color, word] = state(job, live.has(job));
            withButton([theme.bold("#" + job.id), theme.fg(color, word), theme.fg("text", clock(elapsed(job))), remark(theme, job, live.has(job))].filter(Boolean).join("  "));
            for (const line of job.description ? wrapped(job.description, 3) : []) add(theme.fg("text", line));
            for (const line of wrapped("$ " + plain(job.command), 3)) add(theme.fg("muted", line));
            add(logLink(theme, job.log));
            const { lines, omitted, rows } = read(job, space - 2);
            page = Math.max(3, height - out.length - 2);
            last = Math.max(0, rows.length - page);
            const start = Math.min(top ?? last, last), shown = rows.slice(start, start + page);
            for (const { text } of shown) add(theme.fg("dim", "│ ") + theme.fg("text", text));
            if (!shown.length) add(theme.fg("muted", live.has(job) ? "No output yet" : "No output"));
            const range = shown.length ? `${shown[0].n}–${shown.at(-1)!.n} of ${omitted ? "the last " : ""}${lines.length}` : "";
            const keys = hint([["↑↓ PgUp/PgDn", "scroll"], ...stopHint, ["esc", id === undefined ? "back" : "close"]]);
            // The keys matter more, above all the one that confirms a cancellation.
            const right = [...live.has(job) && top === undefined && range ? [range + ", following"] : [], range].find(text => visibleWidth(keys) + text.length < space);
            add(keys, right && theme.fg("muted", right));
            return [...out, ...border.render(width)];
          }

          add(theme.bold("Jobs") + theme.fg("accent", `  ${all.length}`) + (live.size ? theme.fg("muted", `   ${live.size} running`) : ""));
          const idWidth = Math.max(...all.map(({ id }) => String(id).length)) + 1, at = all.indexOf(job);
          const details = Math.max(3, Math.min(8, height - 10)), room = Math.max(3, height - 7 - details);
          page = room;
          first = Math.max(at - room + 1, Math.min(first, at, Math.max(0, all.length - room)));
          let cut = false;
          for (const item of all.slice(first, first + room)) {
            const selected = item === job, [color, word] = state(item, live.has(item)), note = remark(theme, item, live.has(item));
            rows.set(out.length, item.id);
            const left = (selected ? theme.fg("accent", "→ ") : "  ") + theme.bold(("#" + item.id).padEnd(idWidth)) + "  " +
              theme.fg(color, word.padEnd(12)) + " " + theme.fg("text", clock(elapsed(item)).padStart(7)) + "   ";
            // Shorten the description rather than the note.
            const beside = Math.max(8, space - visibleWidth(left) - (note ? visibleWidth(note) + 3 : 0) - (selected && label ? visibleWidth(label) + 1 : 0));
            const text = item.description ?? plain(item.command);
            if (selected) cut = !!item.description && visibleWidth(text) > beside;
            const line = left + theme.fg(selected ? "accent" : "text", truncateToWidth(text, beside, "…")) + (note && "   " + note);
            if (selected) withButton(line);
            else add(line);
          }
          if (all.length > room) add(theme.fg("dim", `  ${at + 1} of ${all.length}`));
          add();
          const about = [...cut ? wrapped(job.description!, 2).map(line => theme.fg("text", line)) : [], ...wrapped("$ " + plain(job.command), 1).map(line => theme.fg("muted", line))];
          const tail = readTail(job.log, Infinity, 32768).lines.filter(line => line.trim()).slice(-Math.min(5, details - about.length));
          const preview = [...about, ...tail.length ? tail.map(line => theme.fg("dim", "│ ") + theme.fg("muted", line)) : [theme.fg("muted", live.has(job) ? "No output yet" : "No output")]];
          for (let i = 0; i < details; i++) add(preview[i] && "  " + preview[i]);
          add(hint([["↑↓", "select"], ["enter", "full log"], ...stopHint, ["esc", "close"]]));
          return [...out, ...border.render(width)];
        },
      } satisfies Component & { capturesViewportInput: boolean; dispose(): void };
    });
  }
  return { open, toggle: () => close ? close() : open(), get shown() { return !!close; } };
}
