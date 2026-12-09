"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Coach = require("../public/coach.js");

const SPEC_OPENING =
  "I'm currently broke with £0 to my name. Though I have an idea of what I want to achieve and how I can do it. Plan is to start appointment setting to be a good salesman and get me out of the bin in general. This will also give me the ability to be able to fund my physical business venture being jewellery.";

function turn(text, memory, history) {
  return Coach.respond({ userText: text, memory: memory || Coach.emptyMemory(), history: history || [] });
}

test("greeting matches the spec verbatim", () => {
  assert.equal(
    Coach.GREETING,
    "We start from now. Tell me what you are trying to change, build, escape, or achieve. Be specific. I will help you turn it into something real."
  );
});

test("spec example opening: two linked goals recognised, £0 priority, <=5 diagnostic questions, no generic 30-day plan", () => {
  const r = turn(SPEC_OPENING);
  assert.match(r.reply, /£0 changes the priority/);
  assert.match(r.reply, /appointment setting/i);
  assert.match(r.reply, /jewellery/i);
  assert.match(r.reply, /evidence, not potential/i);
  assert.doesNotMatch(r.reply, /30-day|\bday \d{1,2}\b|\bweek \d+\b/i);
  const questions = (r.reply.match(/\?/g) || []).length;
  assert.ok(questions <= 6, `too many questions in first reply: ${questions}\n${r.reply}`);
  assert.equal(r.memory.active_journey.primary_goal, "Generate income through appointment setting");
  assert.equal(r.memory.active_journey.secondary_goal, "Fund and build a jewellery business");
  assert.ok(r.memory.constraints.some((c) => /£0|broke/i.test(c.text)));
  assert.ok(r.memory.next_actions.some((a) => a.status === "open" && /20 businesses/.test(a.text)));
});

test("answers to diagnostic questions are recorded as facts/resources", () => {
  const first = turn(SPEC_OPENING);
  const r = turn(
    "I can do 15 hours per week. I have a laptop, phone and internet. I'm in the UK. No sales experience yet. I understand estate agents well enough to contact.",
    first.memory,
    [{ role: "user", text: SPEC_OPENING }]
  );
  const texts = r.memory.skills_resources.map((s) => s.text).join(" | ");
  assert.match(texts, /15 hours per week/);
  assert.match(texts, /laptop/);
  assert.match(texts, /UK/);
  assert.match(texts, /estate agents/i);
  assert.match(r.reply, /Next action:/);
});

test("'I'll start tomorrow' is rejected as vague, with spec wording", () => {
  const r = turn("I'll start tomorrow.");
  assert.match(r.reply, /Tomorrow is not a commitment/);
  assert.equal(r.classification, "vague intention");
});

test("'I'm serious about this' demands evidence, no flattery", () => {
  const r = turn("I'm serious about this.");
  assert.match(r.reply, /Show me the evidence/);
  assert.match(r.reply, /last seven days/);
  assert.equal(r.classification, "identity claim");
});

test("'I need more confidence first' -> confidence follows evidence, concrete action attached", () => {
  const r = turn("I need more confidence first.");
  assert.match(r.reply, /Confidence is usually produced by evidence/);
  assert.ok(r.memory.next_actions.length >= 1);
});

test("'not ready to launch' names possible avoidance and asks for readiness evidence", () => {
  const r = turn("I'm not ready to launch yet.");
  assert.match(r.reply, /What evidence would show you are ready/);
  assert.match(r.reply, /protecting you from rejection/);
});

test("vague phrases are classified and patterns accumulate", () => {
  let m = Coach.emptyMemory();
  let h = [];
  for (const t of ["I'll figure it out.", "I will try soon.", "I'm working on it."]) {
    const r = turn(t, m, h);
    m = r.memory; h = h.concat([{ role: "user", text: t }]);
    assert.equal(r.classification, "vague intention", t);
  }
  assert.ok(m.avoidance_patterns.some((p) => /vague/i.test(p.text) && p.count >= 2));
  assert.ok(m.contradictions.some((c) => /vague/i.test(c.text)));
});

test("evidence with numbers is recorded and closes the open action", () => {
  const first = turn(SPEC_OPENING);
  const r = turn("I sent 20 outreach messages and got 3 replies.", first.memory, [{ role: "user", text: SPEC_OPENING }]);
  assert.ok(r.memory.evidence_submitted.length >= 1);
  assert.ok(r.memory.results.length >= 1);
  assert.match(r.reply, /Evidence recorded/);
  const done = r.memory.next_actions.filter((a) => a.status === "done");
  assert.ok(done.length >= 1);
  assert.ok(r.memory.next_actions.some((a) => a.status === "open"));
});

test("in-chat memory queries answer from memory", () => {
  const first = turn(SPEC_OPENING);
  let r = turn("What do you know about me?", first.memory, [{ role: "user", text: SPEC_OPENING }]);
  assert.match(r.reply, /Primary goal:/);
  assert.match(r.reply, /appointment setting/i);
  r = turn("What is my current goal?", r.memory, []);
  assert.match(r.reply, /appointment setting/i);
  r = turn("What evidence do I owe you?", r.memory, []);
  assert.match(r.reply, /Evidence owed/);
  r = turn("What should I do next?", r.memory, []);
  assert.match(r.reply, /Next action:/);
  r = turn("Update the plan.", r.memory, []);
  assert.match(r.reply, /Plan, updated from what is actually on record/);
  r = turn("What contradictions do you see?", r.memory, []);
  assert.match(r.reply, /No contradiction is established yet|Contradictions between/);
});

test("changing the goal supersedes the old one and records the decision", () => {
  const first = turn(SPEC_OPENING);
  const r = turn("I changed my mind about the goal. I want to do something else now.", first.memory, []);
  assert.match(r.reply, /old goal is superseded/);
  assert.ok(r.memory.goals.every((g) => g.status === "superseded"));
  assert.ok(r.memory.decisions.length >= 1);
});

test("crisis turns exit coach mode with urgent resources and no next action", () => {
  const r = turn("I feel suicidal and want to die.");
  assert.equal(r.crisis, true);
  assert.match(r.reply, /exiting performance-coach mode/);
  assert.match(r.reply, /116 123/);
  assert.match(r.reply, /999/);
  assert.doesNotMatch(r.reply, /Next action:/);
});

test("tone guardrails: replies never insult the user", () => {
  const inputs = [
    SPEC_OPENING, "I'll figure it out.", "I'm serious.", "I'm not ready.",
    "I need confidence first.", "I sent 5 messages.", "What do you know about me?",
  ];
  for (const t of inputs) {
    const r = turn(t);
    assert.doesNotMatch(r.reply, /lazy|delusional|stupid|pathetic|loser/i, t);
  }
});

test("memory round-trips through JSON (persistence format)", () => {
  const r = turn(SPEC_OPENING);
  const restored = JSON.parse(JSON.stringify(r.memory));
  const r2 = turn("What do you know about me?", restored, []);
  assert.match(r2.reply, /jewellery/i);
});
