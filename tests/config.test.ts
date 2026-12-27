import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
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
  await saveSettings({ bottomBar: false });
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { timeoutMinutes: -1, logLines: 50, other: 1, bottomBar: false });
  await writeFile(file, "{broken");
  await assert.rejects(loadSettings(), /Invalid pi-job\.json/);
  await assert.rejects(saveSettings({ logLines: 10 }), /Invalid pi-job\.json/);
  assert.equal(await readFile(file, "utf8"), "{broken");
});
