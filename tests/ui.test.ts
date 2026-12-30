import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import test from "node:test";
import { FooterComponent, type ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { Container, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { defaultBar, readBar, type BarItem } from "../src/bar.ts";
import { barEditor } from "../src/bar-editor.ts";
import { card, renderCard, renderRunning, statusMark } from "../src/card.ts";
import { views, type View } from "../src/config.ts";
import { footer } from "../src/footer.ts";
import { upload } from "../src/icons.ts";
import type { Job, Jobs } from "../src/jobs.ts";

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
  assert.equal(text(), "✘ 1 failed  Total time 1:05:15");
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

test("every view fits, lists running jobs first, and matches its hit boxes", () => {
  const jobs = { running: [job(1, 784), job(4, 5), job(5, 1, { stop: "user" })],
    finished: [ended(3, 137, { code: 2, command: "x".repeat(200) }), ended(2, 9)] };
  for (const view of views) for (const width of [30, 60, 120]) {
    const { lines, hits } = renderCard(theme, width, 60, jobs, { view, confirming: 4, expanded: new Set([1, 4]) });
    for (const line of lines) assert.ok(visibleWidth(line) <= width, line);
    const ids = lines.flatMap(line => /^ (?:[▸▾] )?#(\d)/.exec(line)?.[1] ?? []);
    assert.deepEqual(ids, ["5", "4", "1", "3", "2"], view);
    const buttons = hits.filter(hit => hit.op !== "expand").map(({ op, id, y, x, end }) => [op, id, stripTerminalSequences(lines[y]).slice(x, end)]);
    const name = (id: number) => view === "compact" ? " #" + id : "";
    assert.deepEqual(buttons, [["cancel", 4, `[ Confirm cancel${name(4)} ]`], ["cancel", 1, `[ Cancel${name(1)} ]`], ["close", 0, "Esc  close"]], view);
    if (view === "compact") assert.equal(hits.length, 8);
    if (width >= 60) assert.ok(lines.some(line => /× failed.*exit 2/.test(line)), "a long command can't hide the reason");
  }
});

test("a description leads in every view, and only cards cut it", () => {
  const description = "Unit tests for the checkout fix, mainly parallel carrier quotes and stock locks, before the slower browser and Electron suites";
  const jobs = { running: [job(4, 5, { description })], finished: [ended(2, 9, { code: 1, description })] };
  for (const width of [30, 60, 150]) {
    for (const view of views) {
      const { lines, hits } = renderCard(theme, width, 60, jobs, { view, expanded: new Set([4, 2]) });
      for (const line of lines) assert.ok(visibleWidth(line) <= width, line);
      const text = lines.join(" ").replace(/\s+/g, " ");
      if (view !== "mixed") assert.equal(text.split(/Unit tests .*?Electron suites/).length, 3, view);
      assert.match(text, /Unit.*\$ npm run test/, view);
      if (view === "compact") {
        const { y, x, end } = hits.find(hit => hit.op === "cancel")!;
        assert.equal(stripTerminalSequences(lines[y]).slice(x, end), "[ Cancel #4 ]");
        if (width > 30) assert.match(text, /Electron suites exit 1/);
      }
    }
    const { lines, hits } = renderRunning(theme, width, 20, jobs.running);
    assert.equal(lines.length, width === 150 ? 6 : 7);
    for (const line of lines) assert.ok(visibleWidth(line) <= width, line);
    assert.equal(hits[0].y, 1);
  }
  const three = [1, 2, 3].map(id => job(id, 5, { description }));
  assert.equal(renderRunning(theme, 80, 16, three).lines.length, 16);
  assert.equal(renderRunning(theme, 80, 15, three).lines.length, 8, "two cards don't fit");
});

test("a long list scrolls to its last job", () => {
  const jobs = { running: Array.from({ length: 12 }, (_, i) => job(i + 1, 1)), finished: [] };
  const top = renderCard(theme, 80, 12, jobs, { view: "mixed" });
  assert.equal(top.lines.length, 12);
  assert.match(top.lines[0], /Jobs  12 ↕/);
  const end = renderCard(theme, 80, 12, jobs, { view: "mixed", offset: 999 });
  assert.equal(end.offset, end.maxOffset);
  assert.match(end.lines.at(-1)!, /npm run test/);
  const last = end.hits.find(hit => hit.id === 1)!;
  assert.match(end.lines[last.y], /#1 .*Cancel/);
  assert.ok(end.hits.every(hit => hit.y < 12));
});

test("running cards fit, stay below the limit and match their buttons", () => {
  const running = [job(1, 784, { command: "x".repeat(200) }), job(2, 5, { stop: "user" }), job(3, 1, { command: "a \x1b[8mb\x1b[0m\x07" })];
  for (const width of [30, 60, 120]) {
    const { lines, hits } = renderRunning(theme, width, 20, running, { confirming: 1 });
    assert.equal(lines.length, 12);
    for (const line of lines) assert.ok(visibleWidth(line) <= width, line);
    assert.deepEqual(hits.map(({ op, id, y, x, end }) => [op, id, stripTerminalSequences(lines[y]).slice(x, end).trim()]),
      [["cancel", 1, "[ Confirm cancel ]"], ["open", 0, "+1 more running"]]);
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

test("clicking the footer opens the list, and two clicks cancel a job", t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  // Pi Context publishes its own marked status before Pi Job.
  const row = `\u2063ctx\u2063 ${statusMark}1 job${statusMark} y`;
  const bar = Object.assign(Object.create(FooterComponent.prototype), { render: () => ["~/app", row] });
  const dock = new Container(), slot = new Container();
  dock.addChild(bar);
  slot.addChild({ onSubmit() {}, render: () => [], invalidate() {} } as never);
  const tui = { children: [slot, new Container(), dock], terminal: { rows: 40 }, requestRender() {}, hasOverlay: () => false };
  let widget: any, input!: (data: string) => unknown;
  const cancelled: number[] = [];
  const jobs = { running: [job(4, 10)], finished: [] as Job[] };
  let view: View = "mixed";
  const ui = { theme, onTerminalInput(handler: typeof input) { input = handler; return () => {}; },
    setWidget(_: string, factory?: (tui: unknown) => unknown) { widget?.dispose(); widget = factory?.(tui); } };
  const list = card(ui as unknown as ExtensionUIContext, jobs as unknown as Jobs, id => cancelled.push(id), () => view);
  const at = (type: string, x: number, y: number) => ({ type, x, y, button: "left", width: 80 }) as never;
  const click = (x: number, y: number) => { for (const type of ["press", "click"]) widget.handleMouse(at(type, x, y)); };
  const open = () => /^ Jobs /.test(widget.render(80)[0] ?? "");
  const button = () => {
    const y = widget.render(80).findIndex((line: string) => /ancel \]/.test(line));
    click(76, y);
  };

  assert.match(widget.render(80)[1], /● Running · #4/);
  button();
  button();
  assert.deepEqual(cancelled.splice(0), [4], "a card can cancel its job");
  jobs.running = [job(4, 10), job(5, 1), job(6, 1)];
  widget.render(80);
  click(3, 11); // +1 more running
  assert.equal(open(), true);
  list.toggle();
  jobs.running = [job(4, 10)];

  dock.handleMouse!(at("click", 1, 1)); // Pi Context.
  assert.equal(open(), false);
  dock.handleMouse!(at("click", 5, 0)); // Another footer line.
  assert.equal(open(), false);
  dock.handleMouse!(at("click", 5, 1));
  assert.equal(open(), true);
  button();
  assert.deepEqual(cancelled, []);
  t.mock.timers.tick(5000); // The confirmation expires.
  button();
  assert.deepEqual(cancelled, []);
  button();
  assert.deepEqual(cancelled, [4]);

  assert.deepEqual(input("\x1b"), { consume: true });
  assert.equal(open(), false);
  assert.equal(input("\x1b"), undefined, "a closed list leaves Esc to Pi");
  list.toggle();
  jobs.running = [];
  list.toggle();
  assert.deepEqual(widget.render(80), [], "nothing shows once no job runs");
  jobs.finished = Array.from({ length: 40 }, (_, i) => ended(i + 1, 1));
  list.toggle();
  view = "compact";
  assert.match(widget.render(80)[2], /▸ #40/, "finished jobs stay, and the view can change");
  click(10, 2);
  assert.match(widget.render(80)[2], /▾ #40/);
  widget.handleMouse({ type: "wheel", wheelDelta: 1, x: 1, y: 3, width: 80 });
  assert.match(widget.render(80)[2], /40\.log/);
  assert.deepEqual(input("\x1b[6~"), { consume: true });
  assert.match(widget.render(80)[2], /#35/);
  const hooked = dock.handleMouse;
  list.clear();
  assert.notEqual(dock.handleMouse, hooked);
});
