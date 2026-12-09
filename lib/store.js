/*
 * Other Half — persistent state store.
 *
 * Backends, in priority order (selected per call from env, so tests and
 * Vercel env changes need no module reload):
 *  1. Redis REST (Upstash protocol, plain fetch — no SDK):
 *       UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN
 *         (injected automatically when you connect the Vercel Marketplace
 *          Redis/Upstash integration to the project)
 *       KV_REST_API_URL + KV_REST_API_TOKEN
 *         (legacy Vercel KV env names; still honoured for existing stores)
 *     Connection-name-prefixed variants of any pair above (e.g.
 *     DB1_UPSTASH_REDIS_REST_URL) are also matched: Vercel native
 *     integrations prefix injected vars when a connection name is set.
 *     Remember: vars added after a deployment require a NEW deployment.
 *     One key, "otherhalf:state:v1", holds the whole {chat, memory} JSON.
 *     Protocol: POST <url>  ["GET", key] / ["SET", key, value]
 *     with `Authorization: Bearer <token>`; response is { result }.
 *  2. Local file data/otherhalf.json (atomic tmp+rename) — used by the
 *     local `node server.js` dev server, or whenever OTHERHALF_DATA_FILE
 *     is set explicitly. Refused as a silent default on Vercel, where the
 *     filesystem is ephemeral/read-only.
 *  3. In-memory — Vercel with no Redis configured. Works per warm instance
 *     only; storageInfo().persistent === false so the UI/health can warn.
 *
 * Note: load→mutate→save is last-write-wins. Fine for this single-user,
 * single-thread app; concurrent turns could overwrite each other.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const engine = require("./engine.js");

const REDIS_KEY = "otherhalf:state:v1";
const ROOT = path.join(__dirname, "..");

let memoryState = null; // ephemeral backend only

/* Suffix pairs, in preference order. Vercel native integrations may inject
 * them with a connection-name prefix (e.g. DB1_UPSTASH_REDIS_REST_URL), so
 * prefixed variants are matched too. */
const REDIS_SUFFIXES = [
  ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"],
  ["KV_REST_API_URL", "KV_REST_API_TOKEN"],
  ["REDIS_REST_API_URL", "REDIS_REST_API_TOKEN"],
  ["REDIS_REST_URL", "REDIS_REST_TOKEN"]
];

function makePair(urlVar, tokenVar) {
  return {
    url: String(process.env[urlVar]).replace(/\/+$/, ""),
    token: String(process.env[tokenVar]),
    urlVar: urlVar,
    tokenVar: tokenVar
  };
}

function redisPair() {
  for (const [u, t] of REDIS_SUFFIXES) {
    if (process.env[u] && process.env[t]) return makePair(u, t);
  }
  const keys = Object.keys(process.env);
  for (const [u, t] of REDIS_SUFFIXES) {
    for (const key of keys) {
      if (key.length > u.length && key.endsWith(u)) {
        const tokenVar = key.slice(0, key.length - u.length) + t;
        if (process.env[key] && process.env[tokenVar]) return makePair(key, tokenVar);
      }
    }
  }
  return null;
}

/* Names (never values) of Redis-ish env vars present — for /api/health
 * diagnostics when a connected integration isn't being picked up, e.g.
 * vars added after the deployment was built, scoped to the wrong
 * environment, or only half of a pair present. */
function redisEnvDiagnostics() {
  const pair = redisPair();
  if (pair) return { urlVar: pair.urlVar, tokenVar: pair.tokenVar, partialVars: [] };
  const suffixes = REDIS_SUFFIXES.reduce((acc, [u, t]) => acc.concat([u, t]), []);
  const partialVars = Object.keys(process.env).filter((k) =>
    suffixes.some((s) => k === s || k.endsWith("_" + s)));
  return { urlVar: null, tokenVar: null, partialVars: partialVars.sort() };
}

function filePath() {
  return process.env.OTHERHALF_DATA_FILE
    ? path.resolve(process.env.OTHERHALF_DATA_FILE)
    : path.join(ROOT, "data", "otherhalf.json");
}

function backend() {
  if (redisPair()) return "redis";
  if (process.env.OTHERHALF_DATA_FILE || !process.env.VERCEL) return "file";
  return "memory";
}

function storageInfo() {
  const b = backend();
  return {
    backend: b,
    persistent: b !== "memory",
    env: redisEnvDiagnostics(),
    ...(b === "redis" ? { key: REDIS_KEY } : {}),
    ...(b === "file" ? { file: "data/otherhalf.json" } : {})
  };
}

async function redisCommand(pair, command, fetchImpl) {
  const doFetch = fetchImpl || fetch;
  const resp = await doFetch(pair.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + pair.token
    },
    body: JSON.stringify(command)
  });
  if (!resp.ok) throw new Error("Redis REST returned HTTP " + resp.status);
  const data = await resp.json();
  if (data && data.error) throw new Error("Redis REST error: " + data.error);
  return data ? data.result : null;
}

function parseStored(raw) {
  if (raw === null || raw === undefined) return engine.freshState();
  const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  return engine.normalizeState(parsed);
}

async function loadState(opts) {
  opts = opts || {};
  const b = backend();
  if (b === "redis") {
    const raw = await redisCommand(redisPair(), ["GET", REDIS_KEY], opts.fetchImpl);
    return parseStored(raw);
  }
  if (b === "memory") {
    return memoryState ? parseStored(JSON.stringify(memoryState)) : engine.freshState();
  }
  // file
  const file = filePath();
  let raw;
  try { raw = fs.readFileSync(file, "utf8"); }
  catch { return engine.freshState(); }
  try {
    return parseStored(raw);
  } catch (err) {
    const aside = file + ".corrupt-" + Date.now();
    try { fs.renameSync(file, aside); } catch { /* ignore */ }
    console.error(`[otherhalf] stored data was unreadable (${err.message}); moved to ${aside}, starting fresh`);
    return engine.freshState();
  }
}

async function saveState(state, opts) {
  opts = opts || {};
  state.updated_at = new Date().toISOString();
  const b = backend();
  if (b === "redis") {
    await redisCommand(redisPair(), ["SET", REDIS_KEY, JSON.stringify(state)], opts.fetchImpl);
    return;
  }
  if (b === "memory") {
    memoryState = JSON.parse(JSON.stringify(state));
    return;
  }
  const file = filePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

async function resetState(opts) {
  const state = engine.freshState();
  await saveState(state, opts);
  return state;
}

module.exports = {
  REDIS_KEY: REDIS_KEY,
  backend: backend,
  storageInfo: storageInfo,
  loadState: loadState,
  saveState: saveState,
  resetState: resetState,
  _internals: { redisPair: redisPair, redisEnvDiagnostics: redisEnvDiagnostics, filePath: filePath, redisCommand: redisCommand, parseStored: parseStored }
};
