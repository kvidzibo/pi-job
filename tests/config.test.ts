import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";
import { defaultBar, example, readBar } from "../src/bar.ts";
import { defaults, loadSettings, saveSettings } from "../src/config.ts";

async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "pi-job-config-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  return { dir, file: join(dir, "pi-job.json") };
}

test("settings fall back per field, keep unknown fields, and never replace a broken file", async t => {
  const { file } = await setup(t);
  assert.deepEqual(await loadSettings(), defaults);
  await writeFile(file, '{"timeoutMinutes": -1, "logLines": 50, "other": 1}');
  assert.deepEqual(await loadSettings(), { ...defaults, logLines: 50 });
  await saveSettings({ jobList: "compact" });
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { timeoutMinutes: -1, logLines: 50, other: 1, jobList: "compact" });
  assert.equal((await loadSettings()).jobList, "compact");
  for (const [value, expected] of [[5, 5], [0, 0], [-1, 20], [0.5, 20]]) {
    await saveSettings({ quietMinutes: value });
    await saveSettings({ descriptionWords: value });
    assert.equal((await loadSettings()).quietMinutes, expected);
    assert.equal((await loadSettings()).descriptionWords, expected);
  }
  await writeFile(file, "{broken");
  await assert.rejects(loadSettings(), /Invalid pi-job\.json/);
  await assert.rejects(saveSettings({ logLines: 10 }), /Invalid pi-job\.json/);
  assert.equal(await readFile(file, "utf8"), "{broken");
});

test("Pi processes saving at once keep each other's settings, and never take over a lock", { timeout: 20000 }, async t => {
  const { dir, file } = await setup(t);
  const config = new URL("../src/config.ts", import.meta.url).href;
  const names = ["a", "b", "c", "d"];
  await Promise.all(names.map(name => promisify(execFile)(process.execPath, ["--input-type=module", "-e",
    `import { saveSettings } from "${config}"; for (let i = 1; i <= 25; i++) await saveSettings({ ["${name}" + i]: i });`])));
  assert.equal(Object.keys(JSON.parse(await readFile(file, "utf8"))).length, 100);
  assert.deepEqual(await readdir(dir), ["pi-job.json"]);
  await mkdir(file + ".lock");
  await assert.rejects(saveSettings({ logLines: 10 }), /pi-job\.json is locked/);
  assert.deepEqual(await readdir(dir), ["pi-job.json", "pi-job.json.lock"]);
});

test("a saved bar keeps its order, and an invalid one falls back", () => {
  const moved = [...defaultBar.slice(1), { ...defaultBar[0], format: "long" as const }];
  assert.deepEqual(readBar(moved), moved);
  assert.deepEqual(readBar([{ id: "running", format: "short" }, ...moved, { id: "elapsed", format: "off" }]), moved, "0.3 had two more items");
  for (const value of [undefined, true, moved.slice(1), [...moved, moved[0]], moved.with(0, { id: "totalTime", format: "huge" } as never)]) {
    assert.equal(readBar(value), defaultBar);
  }
  assert.ok(readBar(false).every(item => item.format === "off"), "the old switch still hides the bar");
  assert.equal(example({ id: "totalTime", format: "short" }), "6\u00a0\u00a032:35");
});
