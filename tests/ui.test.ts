import assert from "node:assert/strict";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import test from "node:test";
import { FooterComponent, type ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { Container, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { defaultBar, readBar, type BarItem } from "../src/bar.ts";
import { barEditor } from "../src/bar-editor.ts";
import { card, renderRunning, statusMark } from "../src/card.ts";
import { footer } from "../src/footer.ts";
import { upload } from "../src/icons.ts";
import type { Job, Jobs } from "../src/jobs.ts";
import { jobList } from "../src/list.ts";
import { renderReport } from "../src/message.ts";

const theme = { fg: (_: string, text: string) => text, bg: (_: string, text: string) => text, bold: (text: string) => text, getFgAnsi: () => "" } as unknown as ExtensionUIContext["theme"];
const job = (id: number, seconds: number, extra?: Partial<Job>): Job =>
  ({ id, command: "npm  run\ntest", log: `/missing/${id}.log`, minutes: 60, startedAt: performance.now() - seconds * 1000, ...extra });

const ended = (id: number, seconds: number, extra: Partial<Job> = { code: 0 }) => {
  const result = job(id, seconds, extra);
  return { ...result, endedAt: result.startedAt + seconds * 1000 };
};

test("the footer always shows the total job count and time, with outcomes", () => {
  let shown: string | undefined;
  const jobs = { running: [] as Job[], finished: [] as Job[] };
  const bar = footer({ theme, setStatus: (_: string, text?: string) => { shown = text; }, setWidget() {} } as unknown as ExtensionUIContext,
    jobs as unknown as Jobs, defaultBar);
  const text = () => {
    bar.paint();
    return shown?.replaceAll(statusMark, "").replaceAll("\u00a0", " ");
  };
  assert.equal(text(), undefined);
  jobs.running = [job(1, 784), job(2, 3840)];
  assert.equal(text(), "◷ 2  1:17:04");
  jobs.running = [job(1, 784)];
  jobs.finished = [ended(2, 3840), ended(3, 5, { code: 1 }), ended(4, 60, { stop: "limit" }), ended(5, 10, { stop: "agent" })];
  assert.equal(text(), "◷ 5  1:18:19  ✔ 1  ✘ 1  ⚠ 2");
  jobs.running = [];
  assert.equal(text(), "◷ 4  1:05:15  ✔ 1  ✘ 1  ⚠ 2");
  bar.setLayout([{ id: "failed", format: "long" }, { id: "totalTime", format: "long" }, { id: "completed", format: "off" }]);
  assert.equal(text(), "✘ 1 failed  4  Total time 1:05:15");
  bar.setLayout(readBar(false));
  assert.equal(text(), undefined);
  bar.clear();
});

test("icons are complete tinted images", () => {
  for (const [glyph, cols] of [["◷", 2], ["✔", 3], ["✘", 2], ["⚠", 2]] as const) {
    const image = upload(70000, glyph, [1, 2, 3]);
    const rgba = inflateSync(Buffer.from(image.data.split(";")[1].slice(0, -2), "base64"));
    assert.equal(image.cols, cols);
    assert.equal(rgba.length, cols * 18 * 36 * 4);
    assert.deepEqual([...rgba.subarray(0, 4)], [1, 2, 3, 0]);
    assert.ok(rgba.some((value, i) => i % 4 === 3 && value > 200), glyph);
  }
});

test("the bar editor previews changes, and only Enter keeps them", () => {
  const previews: BarItem[][] = [], results: (BarItem[] | undefined)[] = [];
  const editor = barEditor(theme, defaultBar,
    items => previews.push(items), items => results.push(items));
  const press = (...keys: string[]) => keys.forEach(key => editor.handleInput!(key));
  press("\x1b[A", "\x1b[C", "\x1b[C"); // Up at the top and Right after Long do nothing.
  assert.equal(previews.length, 1);
  press("\x1b[1;3B", "\x1b[D", "\x1b[D");
  const expected = [defaultBar[1], { id: "indicator", format: "off" }, ...defaultBar.slice(2)];
  assert.deepEqual(previews.at(-1), expected);
  assert.match(editor.render(80)[1], /^→ Indicator +Off   Short   Long +—$/);
  for (const line of editor.render(30)) assert.ok(visibleWidth(line) <= 30, line);
  press("\r", "\x1b");
  assert.deepEqual(results, [expected, undefined]);
  assert.equal(defaultBar[0].id, "indicator");
});

test("cards cut a long description to two rows", () => {
  const description = "Unit tests for the checkout fix, mainly parallel carrier quotes and stock locks, before the slower browser and Electron suites";
  for (const width of [30, 60, 150]) {
    const { lines, hits } = renderRunning(theme, width, 20, [job(4, 5, { description })]);
    assert.equal(lines.length, width === 150 ? 6 : 7);
    for (const line of lines) assert.ok(visibleWidth(line) <= width, line);
    assert.equal(hits[0].y, 1);
  }
  const three = [1, 2, 3].map(id => job(id, 5, { description }));
  assert.equal(renderRunning(theme, 80, 16, three).lines.length, 16);
  assert.equal(renderRunning(theme, 80, 15, three).lines.length, 8, "two cards don't fit");
});

test("running cards fit, stay below the limit and match their buttons", () => {
  const running = [job(1, 784, { command: "x".repeat(200) }), job(2, 5, { stop: "user" }), job(3, 1, { command: "a \x1b[8mb\x1b[0m\x07" })];
  for (const width of [30, 60, 120]) {
    const { lines, hits } = renderRunning(theme, width, 20, running, { confirming: 1 });
    assert.equal(lines.length, 12);
    for (const line of lines) assert.ok(visibleWidth(line) <= width, line);
    assert.deepEqual(hits.map(({ op, id, y, x, end }) => [op, id, stripTerminalSequences(lines[y]).slice(x, end).trim()]),
      [...width > 52 ? [["log", 1, "[ Log ]"]] : [], ["cancel", 1, "[ Confirm cancel #1 ]"], ["list", 0, "+1 more running"]]);
  }
  const { lines } = renderRunning(theme, 80, 20, running);
  assert.match(lines[1], /\[job\] ● Running · #1 · 13:04 · limit 60m/);
  assert.match(lines[3], /No output yet/);
  assert.match(lines[7], /● Stopping · #2/);
  assert.equal(renderRunning(theme, 80, 20, [running[2]]).lines[2].trim(), "$ a b", "a command can't hide its text");
  const regular = renderRunning(theme, 80, 8, running, { clickable: false });
  assert.equal(regular.lines.length, 6, "a short terminal gets one card");
  assert.doesNotMatch(regular.lines.join(), /Cancel/);
});

function setup(jobs: { running: Job[]; finished: Job[] }) {
  // Pi Context publishes its own marked status before Pi Job.
  const row = `\u2063ctx\u2063 ${statusMark}1 job${statusMark} y`;
  const bar = Object.assign(Object.create(FooterComponent.prototype), { render: () => ["~/app", row] });
  const dock = new Container();
  dock.addChild(bar);
  const tui = { children: [new Container(), dock], terminal: { rows: 40 }, requestRender() {}, hasOverlay: () => false };
  const cancelled: number[] = [];
  let widget: any, dialog: any;
  const ui = { theme,
    setWidget(_: string, factory?: (tui: unknown) => unknown) { widget?.dispose(); widget = factory?.(tui); },
    async custom(factory: (...args: unknown[]) => unknown) {
      dialog = factory(tui, theme, undefined, () => { dialog?.dispose(); dialog = undefined; });
    } } as unknown as ExtensionUIContext;
  const cancel = (id: number) => { cancelled.push(id); };
  const list = jobList(ui, jobs as unknown as Jobs, cancel);
  const cards = card(ui, jobs as unknown as Jobs, cancel, list);
  const click = (target: any, x: number, y: number, clickCount = 1) => {
    const [press] = ["press", "click"].map(type => target.handleMouse({ type, x, y, button: "left", width: 80, clickCount }));
    return press?.handled as boolean | undefined;
  };
  return { dock, cards, cancelled, click, list,
    card: () => widget.render(80) as string[], clickCard: (x: number, y: number, count?: number) => click(widget, x, y, count),
    shown: (width = 80) => (dialog?.render(width) as string[] | undefined)?.map(stripTerminalSequences), clickList: (x: number, y: number, count?: number) => click(dialog, x, y, count),
    press: (...keys: string[]) => { for (const key of keys) dialog.handleInput(key); } };
}

test("a success is brief until it's expanded, and other results say what they leave out", () => {
  const show = (ok: boolean, expanded: boolean, description?: string) => {
    const details = { id: 1, command: "npm test", description, log: "/logs/1.log", outcome: ok ? "exit 0" : "exit 1", duration: "0:05", ok, stopped: false,
      lines: [...Array.from({ length: 20 }, (_, i) => `line ${i + 1}`), "x".repeat(200)] };
    const options = { expanded, outputPad: 1, keyHint: (_: string, text: string) => "ctrl+o " + text };
    const lines = renderReport({ details } as never, options as never, theme as never)!.render(60);
    for (const line of lines) assert.ok(visibleWidth(line) <= 60, line);
    return lines.map(line => stripTerminalSequences(line).trim()).filter(Boolean);
  };
  const head = "[pi-job]  #1  ✓ exit 0  ·  0:05", more = "... (20 earlier lines, ctrl+o to expand)", last = "x".repeat(57) + "…";
  assert.deepEqual(show(true, false, "Unit tests"), [head, "Unit tests", more, last]);
  assert.deepEqual(show(true, false), [head, "$ npm test", more, last], "the command stands in for the description");
  const failed = show(false, false, "Unit tests");
  assert.deepEqual(failed.slice(1, 8), ["Unit tests", "$ npm test", "... (16 earlier lines, ctrl+o to expand)", "line 17", "line 18", "line 19", "line 20"]);
  assert.equal(failed.at(-1), "/logs/1.log");
  const full = show(true, true, "Unit tests");
  assert.deepEqual([full[2], full[3], full.at(-1)], ["$ npm test", "line 1", "/logs/1.log"]);
});

test("the footer and the cards open the list, which replaces the cards", () => {
  const s = setup({ running: [job(4, 10), job(5, 1), job(6, 1)], finished: [] });
  const hooked = s.dock.handleMouse;
  s.click(s.dock, 1, 1); // Pi Context.
  s.click(s.dock, 5, 0); // Another footer line.
  assert.equal(s.shown(), undefined);
  assert.match(s.card()[1], /● Running · #4/);
  s.click(s.dock, 5, 1);
  assert.match(s.shown()![1], /^ Jobs  3   3 running/);
  assert.deepEqual(s.card(), []);
  s.click(s.dock, 5, 1);
  assert.equal(s.shown(), undefined);
  s.card();
  s.clickCard(3, 11); // +1 more running
  assert.match(s.shown()![1], /^ Jobs /);
  s.press("\x1b");
  s.card();
  s.clickCard(61, 1); // [ Log ]
  assert.match(s.shown()![1], /^ #4 .*● running/);
  s.press("\x1b");
  assert.equal(s.shown(), undefined, "a log opened from a card closes at once");
  s.cards.clear();
  assert.notEqual(s.dock.handleMouse, hooked);
});

test("a double click doesn't cancel a job, two separate clicks do", t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const s = setup({ running: [job(4, 10)], finished: [] });
  s.card();
  s.clickCard(76, 1);
  s.clickCard(76, 1, 2);
  assert.match(s.card()[1], /\[ Confirm cancel #4 \]/);
  assert.deepEqual(s.cancelled, []);
  t.mock.timers.tick(5000); // The confirmation expires.
  s.card();
  s.clickCard(76, 1);
  assert.deepEqual(s.cancelled, []);
  s.clickCard(76, 1);
  assert.deepEqual(s.cancelled.splice(0), [4]);

  s.list.open();
  s.shown();
  assert.equal(s.clickList(76, 2), true, "Pi counts the clicks of a button only if it takes the press");
  s.clickList(76, 2, 2);
  assert.match(s.shown()![2], /\[ Confirm cancel #4 \]/);
  assert.deepEqual(s.cancelled, []);
  s.clickList(76, 2);
  assert.deepEqual(s.cancelled, [4]);
});

test("the keys select a job, scroll its log, cancel it and close the list", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const now = performance.now.bind(performance);
  let waited = 0;
  t.mock.method(performance, "now", () => now() + waited);
  const dir = await mkdtemp(join(tmpdir(), "pi-job-list-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const log = join(dir, "1.log");
  await writeFile(log, Array.from({ length: 100 }, (_, i) => `line ${i + 1}\n\n`).join(""));
  const s = setup({ running: [job(1, 784, { log }), job(4, 5)], finished: [ended(3, 137, { code: 2, command: "x".repeat(200) }), ended(2, 9)] });
  const text = () => s.shown()!.join("\n");
  s.list.open();
  for (const line of s.shown()!) assert.ok(visibleWidth(line) <= 80, line);
  assert.deepEqual(s.shown()!.flatMap(line => /^ [→ ] #(\d)/.exec(line)?.[1] ?? []), ["4", "1", "3", "2"], "running jobs first, then the newest");
  assert.match(text(), /→ #4/);
  assert.match(text(), /#3 .*… +exit 2/, "a long command can't hide the reason");
  s.press("\x1b[B");
  assert.match(text(), /→ #1[^]*│ line 96\n[^]*│ line 100\n/, "the preview skips blank lines");
  s.press("\x1b[F");
  assert.match(text(), /→ #2/);
  s.press("\x1b[H", "\x1b[B", "\r");
  assert.match(text(), /│ line 100\n[^]*of 199, following/);
  s.press("\x1b[A");
  const top = s.shown()!.find(line => line.includes("│ line"));
  await appendFile(log, "more\n".repeat(50));
  waited = 10_000; // A changed log isn't read again at once.
  assert.match(text(), / of 250\n/);
  assert.equal(s.shown()!.find(line => line.includes("│ line")), top, "new output doesn't move the log once scrolled up");
  s.press("\x1b[H");
  assert.match(text(), /│ line 1\n/);
  await appendFile(log, "more\n".repeat(300_000));
  waited += 10_000;
  assert.match(text(), /│ line 1\n/, "nor does a log that outgrows the part Pi reads");
  s.press("\x1b[F");
  assert.match(s.shown(120)!.join("\n"), /│ more\n[^]* of the last \d+, following/);
  for (const width of [20, 30, 50]) for (const line of s.shown(width)!) assert.ok(visibleWidth(line) <= width, line);
  waited += 10_000;

  s.press("x");
  assert.match(text(), /again to cancel #1/);
  t.mock.timers.tick(5000);
  s.press("x");
  assert.deepEqual(s.cancelled, []);
  s.press("x");
  assert.deepEqual(s.cancelled, [1]);
  s.press("\x1b");
  assert.match(text(), /^ Jobs  4/m, "Esc goes back to the list first");
  s.press("\x1b");
  assert.equal(s.shown(), undefined);
});
