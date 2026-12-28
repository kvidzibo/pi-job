import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { defaultBar, example, readBar } from "../src/bar.ts";
import { defaults, loadSettings, saveSettings } from "../src/config.ts";

test("settings fall back per field, keep unknown fields, and never replace a broken file", async t => {
  const dir = await mkdtemp(join(tmpdir(), "pi-job-config-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  const file = join(dir, "pi-job.json");
  assert.deepEqual(await loadSettings(), defaults);
  await writeFile(file, '{"timeoutMinutes": -1, "logLines": 50, "other": 1}');
  assert.deepEqual(await loadSettings(), { ...defaults, logLines: 50 });
  await saveSettings({ jobList: "compact" });
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { timeoutMinutes: -1, logLines: 50, other: 1, jobList: "compact" });
  assert.equal((await loadSettings()).jobList, "compact");
  for (const [value, expected] of [[5, 5], [0, 0], [-1, 10], [0.5, 10]]) {
    await saveSettings({ quietMinutes: value });
    assert.equal((await loadSettings()).quietMinutes, expected);
  }
  await writeFile(file, "{broken");
  await assert.rejects(loadSettings(), /Invalid pi-job\.json/);
  await assert.rejects(saveSettings({ logLines: 10 }), /Invalid pi-job\.json/);
  assert.equal(await readFile(file, "utf8"), "{broken");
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
