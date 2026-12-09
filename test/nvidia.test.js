"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Nvidia = require("../lib/nvidia.js");
const Coach = require("../public/coach.js");

test("lib/coach.js shim re-exports the canonical public/coach.js (single source of truth)", () => {
  assert.equal(require("../lib/coach.js"), Coach);
});

test("request targets the NVIDIA NIM endpoint with Bearer auth and a chat body", () => {
  const req = Nvidia.buildRequest({
    apiKey: "test-key-not-real",
    model: "nvidia/nemotron-3-ultra-550b-a55b",
    messages: [{ role: "user", content: "hello" }]
  });
  assert.equal(req.url, "https://integrate.api.nvidia.com/v1/chat/completions");
  assert.equal(req.options.headers.Authorization, "Bearer test-key-not-real");
  const body = JSON.parse(req.options.body);
  assert.equal(body.model, "nvidia/nemotron-3-ultra-550b-a55b");
  assert.equal(body.stream, false);
  assert.deepEqual(body.messages, [{ role: "user", content: "hello" }]);
  assert.ok(!req.options.body.includes("test-key-not-real") || body.model.includes("nemotron"));
  // Llama 3.1/3.3 were retired by NVIDIA (HTTP 410); default must be a live Nemotron 3.
  assert.equal(Nvidia.DEFAULT_MODEL, "nvidia/nemotron-3-ultra-550b-a55b");
});

test("reasoning (Nemotron 3) models get thinking disabled; other models don't", () => {
  const nemotron = JSON.parse(Nvidia.buildRequest({
    apiKey: "k", model: "nvidia/nemotron-3-ultra-550b-a55b", messages: []
  }).options.body);
  assert.deepEqual(nemotron.chat_template_kwargs, { enable_thinking: false });
  const other = JSON.parse(Nvidia.buildRequest({
    apiKey: "k", model: "some-other/chat-model", messages: []
  }).options.body);
  assert.equal(other.chat_template_kwargs, undefined);
  assert.equal(Nvidia.isReasoningModel("nvidia/nemotron-3.5-lightning-30b-a3b"), true);
  assert.equal(Nvidia.isReasoningModel("meta/llama-3.3-70b-instruct"), false);
});

test("parseModelOutput strips <think> blocks from replies", () => {
  const p = Nvidia.parseModelOutput("<think>hidden reasoning</think>Visible reply.");
  assert.equal(p.reply, "Visible reply.");
  const j = Nvidia.parseModelOutput('{"reply":"<think>x</think>JSON reply.","memory_updates":{}}');
  assert.equal(j.reply, "JSON reply.");
});

test("system prompt embeds persistent memory and the JSON output contract", () => {
  const mem = Coach.emptyMemory();
  mem.active_journey.primary_goal = "Generate income through appointment setting";
  const prompt = Nvidia.buildSystemPrompt(Coach.SYSTEM_PROMPT, mem);
  assert.match(prompt, /Generate income through appointment setting/);
  assert.match(prompt, /ONLY a JSON object/);
  assert.match(prompt, /memory_updates/);
  assert.match(prompt, /Never be a yes-man/);
});

test("parseModelOutput handles bare JSON, fenced JSON, and plain text", () => {
  let p = Nvidia.parseModelOutput('{"reply":"Do the thing.","memory_updates":{"current_constraint":"No prospects"}}');
  assert.equal(p.reply, "Do the thing.");
  assert.equal(p.patch.current_constraint, "No prospects");

  p = Nvidia.parseModelOutput('```json\n{"reply":"Fenced.","memory_updates":{}}\n```');
  assert.equal(p.reply, "Fenced.");

  p = Nvidia.parseModelOutput("Some preamble {\"reply\":\"Embedded.\",\"memory_updates\":{}} trailing");
  assert.equal(p.reply, "Embedded.");

  p = Nvidia.parseModelOutput("Plain text reply, no JSON at all.");
  assert.equal(p.reply, "Plain text reply, no JSON at all.");
  assert.equal(p.patch, null);
});

test("sanitizePatch drops unknown keys, bounds sizes, normalises shapes", () => {
  const dirty = {
    evil_key: "drop me",
    active_journey: { primary_goal: "Goal X", hacker: "drop" },
    goals: [{ text: "G1", kind: "primary", status: "bogus" }, { nope: true }],
    constraints: ["string item", { text: "object item" }, { text: 42 }],
    next_actions: [{ text: "Do it", due: "Friday", evidence_required: "a screenshot" }],
    claims: [{ text: "I sent 5", classification: "evidence" }]
  };
  const clean = Nvidia.sanitizePatch(dirty);
  assert.equal(clean.evil_key, undefined);
  assert.equal(clean.active_journey.primary_goal, "Goal X");
  assert.equal(clean.active_journey.hacker, undefined);
  assert.deepEqual(clean.goals, [{ text: "G1", kind: "primary", status: "active" }]);
  assert.deepEqual(clean.constraints.map((c) => c.text), ["string item", "object item"]);
  assert.equal(clean.next_actions[0].status, undefined); // status assigned at merge time as "open"
  assert.equal(clean.claims[0].classification, "evidence");
  assert.equal(Nvidia.sanitizePatch(null), null);
  assert.equal(Nvidia.sanitizePatch("nope"), null);
});

test("mergePatch dedupes, updates journey pointers, and accumulates pattern counts", () => {
  const mem = Coach.emptyMemory();
  const patch = Nvidia.sanitizePatch({
    active_journey: { primary_goal: "Generate income through appointment setting" },
    goals: [{ text: "Generate income through appointment setting", kind: "primary", status: "active" }],
    avoidance_patterns: [{ text: "Uses vague commitments", count: 2 }],
    constraints: [{ text: "No prospects yet" }]
  });
  Nvidia.mergePatch(mem, patch, "2026-12-08");
  Nvidia.mergePatch(mem, patch, "2026-12-08");
  assert.equal(mem.goals.length, 1);
  assert.equal(mem.constraints.length, 1);
  assert.equal(mem.avoidance_patterns[0].count, 4);
  assert.equal(mem.active_journey.primary_goal, "Generate income through appointment setting");
  assert.equal(mem.goals[0].created_at, "2026-12-08");
});

test("callNvidia sends one request and parses choices[0].message.content (mocked fetch)", async () => {
  let seen = null;
  const fakeFetch = async (url, options) => {
    seen = { url: url, options: options };
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: '{"reply":"Mocked NVIDIA reply.","memory_updates":{"current_constraint":"Mocked constraint"}}' } }]
      })
    };
  };
  const out = await Nvidia.callNvidia({
    apiKey: "k", model: Nvidia.DEFAULT_MODEL,
    messages: [{ role: "user", content: "hi" }], fetchImpl: fakeFetch
  });
  assert.equal(seen.url, Nvidia.ENDPOINT);
  assert.match(seen.options.headers.Authorization, /^Bearer k$/);
  assert.equal(out.reply, "Mocked NVIDIA reply.");
  assert.equal(out.patch.current_constraint, "Mocked constraint");
});

test("callNvidia surfaces HTTP failures without leaking the key", async () => {
  const fakeFetch = async () => ({ ok: false, status: 401, json: async () => ({}) });
  await assert.rejects(
    Nvidia.callNvidia({ apiKey: "super-secret", messages: [], fetchImpl: fakeFetch }),
    (err) => {
      assert.match(err.message, /401/);
      assert.doesNotMatch(err.message, /super-secret/);
      return true;
    }
  );
});
