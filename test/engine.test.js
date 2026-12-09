"use strict";
/* Engine-level NVIDIA behaviour with a mocked fetch: the HTTP 410 path is
 * the regression test for "NVIDIA unavailable (HTTP 410)" — retired model
 * IDs (Llama 3.1/3.3, retired Aug 2026) must retry on the current default
 * instead of silently falling back to the built-in coach forever. */
const test = require("node:test");
const assert = require("node:assert/strict");
const engine = require("../lib/engine.js");
const Nvidia = require("../lib/nvidia.js");

const ENV_KEYS = ["NVIDIA_API_KEY", "NVIDIA_MODEL"];
const snap = {};
ENV_KEYS.forEach((k) => { snap[k] = process.env[k]; });
test.after(() => {
  ENV_KEYS.forEach((k) => {
    if (snap[k] === undefined) delete process.env[k]; else process.env[k] = snap[k];
  });
});

function okJson(reply, patch) {
  return {
    ok: true,
    json: async () => ({
      choices: [{ message: { content: JSON.stringify({ reply: reply, memory_updates: patch || {} }) } }]
    })
  };
}

test("410 on a retired configured model retries once on the current default and merges memory", async () => {
  process.env.NVIDIA_API_KEY = "dummy-key";
  process.env.NVIDIA_MODEL = "meta/llama-3.1-70b-instruct"; // retired Aug 2026
  const modelsCalled = [];
  const fakeFetch = async (url, options) => {
    const body = JSON.parse(options.body);
    modelsCalled.push(body.model);
    assert.equal(body.chat_template_kwargs ? body.chat_template_kwargs.enable_thinking : undefined,
      body.model === Nvidia.DEFAULT_MODEL ? false : undefined);
    if (body.model === "meta/llama-3.1-70b-instruct") {
      return { ok: false, status: 410, json: async () => ({}) };
    }
    return okJson("Retry reply from current model.", { current_constraint: "merged via retry" });
  };
  const state = engine.freshState();
  const result = await engine.handleTurn("I am broke with £0. Plan is appointment setting.", state, { fetchImpl: fakeFetch });
  assert.deepEqual(modelsCalled, ["meta/llama-3.1-70b-instruct", Nvidia.DEFAULT_MODEL]);
  assert.equal(result.source, "nvidia");
  assert.equal(result.reply, "Retry reply from current model.");
  assert.match(result.note, /410/);
  assert.match(result.note, /Update NVIDIA_MODEL/);
  assert.equal(state.memory.current_constraint, "merged via retry");
});

test("410 on the default model itself falls back with an actionable note (no retry loop)", async () => {
  process.env.NVIDIA_API_KEY = "dummy-key";
  delete process.env.NVIDIA_MODEL;
  let calls = 0;
  const fakeFetch = async () => { calls++; return { ok: false, status: 410, json: async () => ({}) }; };
  const state = engine.freshState();
  const result = await engine.handleTurn("Tell me what to do next.", state, { fetchImpl: fakeFetch });
  assert.equal(calls, 1);
  assert.equal(result.source, "builtin-fallback");
  assert.match(result.note, /410/);
  assert.match(result.note, /v1\/models/);
  assert.ok(result.reply.length > 0); // built-in coach answered
});

test("healthy NVIDIA reply: single call, no note, source nvidia", async () => {
  process.env.NVIDIA_API_KEY = "dummy-key";
  delete process.env.NVIDIA_MODEL;
  let calls = 0;
  const fakeFetch = async () => { calls++; return okJson("Healthy reply.", {}); };
  const state = engine.freshState();
  const result = await engine.handleTurn("What should I do next?", state, { fetchImpl: fakeFetch });
  assert.equal(calls, 1);
  assert.equal(result.source, "nvidia");
  assert.equal(result.note, null);
  assert.equal(result.reply, "Healthy reply.");
});

test("crisis turns never call NVIDIA even when configured", async () => {
  process.env.NVIDIA_API_KEY = "dummy-key";
  delete process.env.NVIDIA_MODEL;
  let calls = 0;
  const fakeFetch = async () => { calls++; return okJson("should not happen", {}); };
  const state = engine.freshState();
  const result = await engine.handleTurn("I feel suicidal and want to die.", state, { fetchImpl: fakeFetch });
  assert.equal(calls, 0);
  assert.equal(result.crisis, true);
  assert.equal(result.source, "builtin-crisis");
});
