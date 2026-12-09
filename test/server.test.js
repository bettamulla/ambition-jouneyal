"use strict";
/* Integration test: spawns the real server, talks to it, kills it,
 * respawns it against the same data file, and proves memory persisted.
 * Runs with NO NVIDIA_API_KEY, so replies come from the built-in coach
 * (source: builtin) — the persistence path is identical either way. */
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

async function waitForHealth(base, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 10000);
  while (Date.now() < deadline) {
    try {
      const r = await fetch(base + "/api/health");
      if (r.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("server did not become healthy at " + base);
}

function startServer(port, dataFile) {
  const env = Object.assign({}, process.env, {
    OTHERHALF_DATA_FILE: dataFile,
    NVIDIA_API_KEY: "" // force built-in path; empty string means unconfigured
  });
  delete env.NVIDIA_API_KEY;
  const child = spawn(process.execPath, ["server.js", String(port)], { cwd: ROOT, env: env, stdio: ["ignore", "pipe", "pipe"] });
  child.stderr.on("data", () => {});
  return child;
}

async function stop(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise((r) => {
    child.once("exit", r);
    setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* done */ } r(); }, 3000);
  });
}

const SPEC_OPENING =
  "I'm currently broke with £0 to my name. Plan is to start appointment setting. This will fund my physical business venture being jewellery.";

test("persistent memory: survives a full server restart via the data file (no NVIDIA key)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "otherhalf-test-"));
  const dataFile = path.join(dir, "otherhalf.json");
  const port = await freePort();
  const base = "http://127.0.0.1:" + port;
  let child = startServer(port, dataFile);
  try {
    await waitForHealth(base);
    let health = await (await fetch(base + "/api/health")).json();
    assert.equal(health.ok, true);
    assert.equal(health.llm.provider, "NVIDIA NIM");
    assert.equal(health.llm.configured, false);

    const res = await fetch(base + "/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: SPEC_OPENING })
    });
    assert.equal(res.status, 200);
    const turn1 = await res.json();
    assert.match(turn1.reply, /£0 changes the priority/);
    assert.equal(turn1.source, "builtin"); // no key configured
    assert.match(turn1.note, /NVIDIA_API_KEY/);
    assert.equal(turn1.memory.active_journey.primary_goal, "Generate income through appointment setting");
    assert.equal(turn1.memory.active_journey.secondary_goal, "Fund and build a jewellery business");
    assert.ok(fs.existsSync(dataFile), "data file written to disk");

    // crisis turn: local override, resources, no NVIDIA involvement
    const crisis = await (await fetch(base + "/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "I feel suicidal and want to die." })
    })).json();
    assert.equal(crisis.crisis, true);
    assert.match(crisis.reply, /116 123/);
  } finally {
    await stop(child);
  }

  // --- restart against the same data file: memory and chat must be back ---
  child = startServer(port, dataFile);
  try {
    await waitForHealth(base);
    const stateResp = await fetch(base + "/api/state");
    assert.equal(stateResp.status, 200);
    const state = await stateResp.json();
    assert.equal(state.memory.active_journey.primary_goal, "Generate income through appointment setting");
    assert.ok(state.chat.some((m) => m.role === "user" && /appointment setting/.test(m.text)));
    assert.ok(state.chat.length >= 5); // greeting + opening exchange + crisis exchange

    // memory query answered from persisted state in a fresh process
    const q = await (await fetch(base + "/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "What do you know about me?" })
    })).json();
    assert.match(q.reply, /jewellery/i);

    // reset clears persisted state
    const reset = await (await fetch(base + "/api/reset", { method: "POST" })).json();
    assert.equal(reset.chat.length, 1);
    assert.equal(reset.memory.active_journey.primary_goal, null);
    const onDisk = JSON.parse(fs.readFileSync(dataFile, "utf8"));
    assert.equal(onDisk.chat.length, 1);
  } finally {
    await stop(child);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("api validation: empty text and bad JSON are rejected, unknown api routes 404", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "otherhalf-test2-"));
  const dataFile = path.join(dir, "otherhalf.json");
  const port = await freePort();
  const base = "http://127.0.0.1:" + port;
  const child = startServer(port, dataFile);
  try {
    await waitForHealth(base);
    const empty = await fetch(base + "/api/chat", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "   " })
    });
    assert.equal(empty.status, 400);
    const bad = await fetch(base + "/api/chat", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{not json"
    });
    assert.equal(bad.status, 400);
    const nf = await fetch(base + "/api/nope");
    assert.equal(nf.status, 404);
    const home = await fetch(base + "/");
    assert.equal(home.status, 200);
    assert.match(await home.text(), /Other Half/);
  } finally {
    await stop(child);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
