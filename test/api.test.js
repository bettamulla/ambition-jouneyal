"use strict";
/* Invokes the Vercel function handlers directly with mock req/res objects,
 * using the file backend pointed at a temp file. This is the exact code
 * path Vercel runs for /api/*. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");

const ENV_KEYS = ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "KV_REST_API_URL", "KV_REST_API_TOKEN", "VERCEL", "NVIDIA_API_KEY", "NVIDIA_MODEL"];
const snap = {};
ENV_KEYS.forEach((k) => { snap[k] = process.env[k]; });
ENV_KEYS.forEach((k) => delete process.env[k]);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "otherhalf-api-"));
process.env.OTHERHALF_DATA_FILE = path.join(dir, "state.json");

const health = require("../api/health.js");
const stateFn = require("../api/state.js");
const chat = require("../api/chat.js");
const reset = require("../api/reset.js");

const SPEC_OPENING =
  "I'm currently broke with £0 to my name. Plan is to start appointment setting. This will fund my physical business venture being jewellery.";

function mockRes() {
  return {
    statusCode: 0,
    headers: {},
    body: "",
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(b) { this.body = b || ""; },
    json() { return JSON.parse(this.body); }
  };
}
function mockReq(method, bodyObj) {
  const req = Readable.from(bodyObj === undefined ? [] : [JSON.stringify(bodyObj)]);
  req.method = method;
  req.headers = { "content-type": "application/json" };
  req.body = undefined; // force stream parsing path
  return req;
}

test.after(() => {
  ENV_KEYS.forEach((k) => {
    if (snap[k] === undefined) delete process.env[k]; else process.env[k] = snap[k];
  });
  delete process.env.OTHERHALF_DATA_FILE;
  fs.rmSync(dir, { recursive: true, force: true });
});

test("api handlers: health -> chat -> state -> reset over the store", async () => {
  let res = mockRes();
  await health(mockReq("GET"), res);
  assert.equal(res.statusCode, 200);
  let j = res.json();
  assert.equal(j.llm.provider, "NVIDIA NIM");
  assert.equal(j.llm.configured, false);
  assert.equal(j.storage.backend, "file");

  res = mockRes();
  await chat(mockReq("POST", { text: SPEC_OPENING }), res);
  assert.equal(res.statusCode, 200);
  j = res.json();
  assert.match(j.reply, /£0 changes the priority/);
  assert.equal(j.source, "builtin");
  assert.equal(j.memory.active_journey.secondary_goal, "Fund and build a jewellery business");

  res = mockRes();
  await stateFn(mockReq("GET"), res);
  assert.equal(res.statusCode, 200);
  j = res.json();
  assert.equal(j.memory.active_journey.primary_goal, "Generate income through appointment setting");
  assert.ok(j.chat.length >= 3);

  res = mockRes();
  await reset(mockReq("POST", {}), res);
  assert.equal(res.statusCode, 200);
  j = res.json();
  assert.equal(j.chat.length, 1);
  assert.equal(j.memory.active_journey.primary_goal, null);
});

test("api handlers: method guards and validation", async () => {
  let res = mockRes();
  await chat(mockReq("GET"), res);
  assert.equal(res.statusCode, 405);

  res = mockRes();
  await chat(mockReq("POST", { text: "   " }), res);
  assert.equal(res.statusCode, 400);

  const badReq = Readable.from(["{not json"]);
  badReq.method = "POST";
  badReq.headers = {};
  badReq.body = undefined;
  res = mockRes();
  await chat(badReq, res);
  assert.equal(res.statusCode, 400);
});

test("vercel.json and package.json are valid and declare the functions config", () => {
  const root = path.join(__dirname, "..");
  const vc = JSON.parse(fs.readFileSync(path.join(root, "vercel.json"), "utf8"));
  assert.equal(vc.functions["api/*.js"].maxDuration, 60);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.scripts.start, "node server.js");
  assert.ok(fs.existsSync(path.join(root, "public", "index.html")));
  assert.ok(fs.existsSync(path.join(root, "api", "chat.js")));
});
