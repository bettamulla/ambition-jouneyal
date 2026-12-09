"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const store = require("../lib/store.js");
const engine = require("../lib/engine.js");

const ENV_KEYS = [
  "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN",
  "KV_REST_API_URL", "KV_REST_API_TOKEN",
  "OTHERHALF_DATA_FILE", "VERCEL", "NVIDIA_API_KEY", "NVIDIA_MODEL"
];
const REDIS_ENV_RE = /(UPSTASH_REDIS_REST|KV_REST_API|REDIS_REST)/;
function redisEnvKeys() {
  return Object.keys(process.env).filter((k) => REDIS_ENV_RE.test(k));
}
function snapshotEnv() {
  const snap = {};
  ENV_KEYS.concat(redisEnvKeys()).forEach((k) => { snap[k] = process.env[k]; });
  return snap;
}
function restoreEnv(snap) {
  ENV_KEYS.concat(redisEnvKeys()).forEach((k) => delete process.env[k]);
  Object.keys(snap).forEach((k) => { if (snap[k] !== undefined) process.env[k] = snap[k]; });
}
function clearStoreEnv() {
  ENV_KEYS.concat(redisEnvKeys()).forEach((k) => delete process.env[k]);
}

test("backend selection: redis pair wins, then file, then ephemeral memory on Vercel", () => {
  const snap = snapshotEnv();
  try {
    clearStoreEnv();
    assert.equal(store.backend(), "file"); // local default
    assert.equal(store.storageInfo().persistent, true);

    process.env.VERCEL = "1";
    assert.equal(store.backend(), "memory");
    assert.equal(store.storageInfo().persistent, false);

    process.env.OTHERHALF_DATA_FILE = "/tmp/whatever.json";
    assert.equal(store.backend(), "file");

    process.env.KV_REST_API_URL = "https://legacy.example";
    process.env.KV_REST_API_TOKEN = "legacy-token";
    assert.equal(store.backend(), "redis");

    process.env.UPSTASH_REDIS_REST_URL = "https://upstash.example";
    process.env.UPSTASH_REDIS_REST_TOKEN = "upstash-token";
    assert.equal(store.backend(), "redis");
    assert.equal(store._internals.redisPair().url, "https://upstash.example"); // Upstash preferred
    assert.equal(store.storageInfo().key, "otherhalf:state:v1");
    assert.equal(store.storageInfo().env.urlVar, "UPSTASH_REDIS_REST_URL");
    assert.equal(store.storageInfo().env.tokenVar, "UPSTASH_REDIS_REST_TOKEN");
  } finally { restoreEnv(snap); }
});

test("connection-name-prefixed redis vars are detected; half-pairs are diagnosed, not used", () => {
  const snap = snapshotEnv();
  try {
    clearStoreEnv();
    process.env.VERCEL = "1";
    process.env.DB1_KV_REST_API_URL = "https://prefixed.example";
    process.env.DB1_KV_REST_API_TOKEN = "prefixed-token";
    assert.equal(store.backend(), "redis");
    const pair = store._internals.redisPair();
    assert.equal(pair.url, "https://prefixed.example");
    assert.equal(pair.urlVar, "DB1_KV_REST_API_URL");
    assert.equal(pair.tokenVar, "DB1_KV_REST_API_TOKEN");
    assert.deepEqual(store.storageInfo().env.partialVars, []);

    clearStoreEnv();
    process.env.VERCEL = "1";
    process.env.UPSTASH_REDIS_REST_URL = "https://only-url.example"; // token missing
    assert.equal(store.backend(), "memory");
    const env = store.storageInfo().env;
    assert.equal(env.urlVar, null);
    assert.deepEqual(env.partialVars, ["UPSTASH_REDIS_REST_URL"]);
  } finally { restoreEnv(snap); }
});

test("redis backend: load parses GET result, save issues SET with JSON body (mocked fetch)", async () => {
  const snap = snapshotEnv();
  const calls = [];
  let stored = null;
  const fakeFetch = async (url, options) => {
    const cmd = JSON.parse(options.body);
    calls.push({ url: url, auth: options.headers.Authorization, cmd: cmd });
    if (cmd[0] === "SET") {
      stored = cmd[2];
      return { ok: true, json: async () => ({ result: "OK" }) };
    }
    return { ok: true, json: async () => ({ result: stored }) };
  };
  try {
    clearStoreEnv();
    process.env.UPSTASH_REDIS_REST_URL = "https://unit-redis.example/";
    process.env.UPSTASH_REDIS_REST_TOKEN = "tok123";

    let state = await store.loadState({ fetchImpl: fakeFetch });
    assert.equal(state.chat.length, 1); // fresh greeting when key missing
    assert.deepEqual(calls[0].cmd, ["GET", "otherhalf:state:v1"]);
    assert.equal(calls[0].url, "https://unit-redis.example"); // trailing slash trimmed
    assert.equal(calls[0].auth, "Bearer tok123");

    state.memory.active_journey.primary_goal = "Persist me";
    state.chat.push({ role: "user", text: "hello redis", at: "2026-12-08" });
    await store.saveState(state, { fetchImpl: fakeFetch });
    const setCall = calls[calls.length - 1];
    assert.equal(setCall.cmd[0], "SET");
    assert.equal(setCall.cmd[1], "otherhalf:state:v1");
    assert.equal(JSON.parse(setCall.cmd[2]).memory.active_journey.primary_goal, "Persist me");

    const reloaded = await store.loadState({ fetchImpl: fakeFetch });
    assert.equal(reloaded.memory.active_journey.primary_goal, "Persist me");
    assert.ok(reloaded.chat.some((m) => m.text === "hello redis"));
  } finally { restoreEnv(snap); }
});

test("redis errors surface instead of silently losing memory", async () => {
  const snap = snapshotEnv();
  try {
    clearStoreEnv();
    process.env.UPSTASH_REDIS_REST_URL = "https://x.example";
    process.env.UPSTASH_REDIS_REST_TOKEN = "tok";
    const fakeFetch = async () => ({ ok: true, json: async () => ({ error: "WRONGPASS invalid password" }) });
    await assert.rejects(store.loadState({ fetchImpl: fakeFetch }), /WRONGPASS/);
    const failing = async () => ({ ok: false, status: 401, json: async () => ({}) });
    await assert.rejects(store.loadState({ fetchImpl: failing }), /401/);
  } finally { restoreEnv(snap); }
});

test("memory backend (Vercel without Redis): works in-instance but reports non-persistent", async () => {
  const snap = snapshotEnv();
  try {
    clearStoreEnv();
    process.env.VERCEL = "1";
    assert.equal(store.storageInfo().persistent, false);
    const s1 = await store.loadState();
    s1.memory.current_constraint = "ephemeral test";
    await store.saveState(s1);
    const s2 = await store.loadState();
    assert.equal(s2.memory.current_constraint, "ephemeral test");
    await store.resetState();
    const s3 = await store.loadState();
    assert.equal(s3.memory.current_constraint, null);
  } finally { restoreEnv(snap); }
});

test("file backend round-trips through OTHERHALF_DATA_FILE", async () => {
  const snap = snapshotEnv();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "otherhalf-store-"));
  try {
    clearStoreEnv();
    process.env.OTHERHALF_DATA_FILE = path.join(dir, "state.json");
    const s1 = await store.loadState();
    s1.memory.active_journey.primary_goal = "File goal";
    await store.saveState(s1);
    assert.ok(fs.existsSync(process.env.OTHERHALF_DATA_FILE));
    const s2 = await store.loadState();
    assert.equal(s2.memory.active_journey.primary_goal, "File goal");
    assert.equal(engine.normalizeState({ chat: "bad", memory: { goals: "bad" } }).memory.goals.length, 0);
  } finally {
    restoreEnv(snap);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
