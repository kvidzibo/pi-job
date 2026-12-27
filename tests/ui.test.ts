import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import test from "node:test";
import { FooterComponent, type ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { Container, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { card, renderCard, statusMark } from "../src/card.ts";
import { footer, span, upload } from "../src/footer.ts";
import type { Job, Jobs } from "../src/jobs.ts";

const theme = { fg: (_: string, text: string) => text, bold: (text: string) => text, getFgAnsi: () => "" } as unknown as ExtensionUIContext["theme"];
const job = (id: number, seconds: number, extra?: Partial<Job>): Job =>
  ({ id, command: "npm  run\ntest", log: `/missing/${id}.log`, minutes: 60, startedAt: performance.now() - seconds * 1000, ...extra });

test("the footer shows the count and longest time, and disappears without jobs", () => {
  const shown: (string | undefined)[] = [];
  const jobs = { running: [] as Job[] };
  const bar = footer({ theme, setStatus: (_: string, text?: string) => shown.push(text), setWidget() {} } as unknown as ExtensionUIContext, jobs as unknown as Jobs);
  bar.paint(true);
  jobs.running = [job(1, 13 * 60)];
  bar.paint(true);
  jobs.running.push(job(2, 3840));
  bar.paint(true);
  bar.paint(false);
  bar.clear();
  assert.deepEqual(shown.map(text => text?.replaceAll("\u2063", "")), ["◷ 1 job · 13m", "◷ 2 jobs · 1h 04m", undefined]);
  assert.equal(span(59_999), "59s");
});

test("the clock icon is a complete tinted two-cell image", () => {
  const rgba = inflateSync(Buffer.from(upload(70000, [1, 2, 3]).split(";")[1].slice(0, -2), "base64"));
  assert.equal(rgba.length, 36 * 36 * 4);
  assert.deepEqual([...rgba.subarray(0, 4)], [1, 2, 3, 0]);
  assert.ok(rgba.some((value, i) => i % 4 === 3 && value === 255));
});

test("card rows fit, and each button matches its hit box", () => {
  const jobs = [job(1, 784), job(2, 5), job(3, 1, { stop: "user" })];
  for (const width of [30, 60, 120]) {
    const { lines, hits } = renderCard(theme, width, 40, jobs, 2);
    for (const line of lines) assert.ok(visibleWidth(line) <= width, line);
    const labels = hits.map(({ id, y, x, end }) => [id, stripTerminalSequences(lines[y]).slice(x, end)]);
    assert.deepEqual(labels, [[undefined, "Esc  close"], [1, "[ Cancel ]"], [2, "[ Confirm cancel ]"]]);
  }
  const many = Array.from({ length: 12 }, (_, i) => job(i + 1, 1));
  for (const [count, height] of [[2, 12], [3, 12], [6, 12], [10, 12]]) {
    const { lines, hits } = renderCard(theme, 80, height, many.slice(0, count));
    assert.ok(lines.length <= height, `${count} jobs take ${lines.length} rows`);
    assert.equal(hits.length, count + 1, "every job can be cancelled");
  }
  const { lines } = renderCard(theme, 30, 12, [...many, job(13, 1), job(14, 1), job(15, 1)]);
  assert.match(lines.slice(11).join(" ").replace(/\s+/g, " "), /Also running: #10 #11 #12 #13 #14 #15/);
});

test("clicking the footer opens the list, and two clicks cancel a job", t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const bar = Object.assign(Object.create(FooterComponent.prototype), { render: () => ["~/app", `x ${statusMark}1 job${statusMark} y`] });
  const dock = new Container(), slot = new Container();
  dock.addChild(bar);
  slot.addChild({ onSubmit() {}, render: () => [], invalidate() {} } as never);
  const tui = { children: [slot, new Container(), dock], terminal: { rows: 40 }, requestRender() {}, hasOverlay: () => false };
  let widget: any, input!: (data: string) => unknown;
  const cancelled: number[] = [];
  const jobs = { running: [job(4, 10)] };
  const ui = { theme, onTerminalInput(handler: typeof input) { input = handler; return () => {}; },
    setWidget(_: string, factory?: (tui: unknown) => unknown) { widget?.dispose(); widget = factory?.(tui); } };
  const list = card(ui as unknown as ExtensionUIContext, jobs as unknown as Jobs, id => cancelled.push(id));
  const at = (type: string, x: number, y: number) => ({ type, x, y, button: "left", width: 80 }) as never;
  const click = (x: number, y: number) => { for (const type of ["press", "click"]) widget.handleMouse(at(type, x, y)); };
  const open = () => widget.render(80).length > 0;
  const button = () => {
    const y = widget.render(80).findIndex((line: string) => /ancel \]/.test(line));
    click(76, y);
  };

  dock.handleMouse!(at("click", 1, 1)); // Beside our item.
  dock.handleMouse!(at("click", 3, 0)); // Another footer line.
  assert.equal(open(), false);
  dock.handleMouse!(at("click", 3, 1));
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
  assert.equal(open(), false);
  assert.equal(input("\x1b"), undefined, "so does an empty one");
  const hooked = dock.handleMouse;
  list.clear();
  assert.notEqual(dock.handleMouse, hooked);
});
