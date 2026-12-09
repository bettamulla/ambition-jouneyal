/*
 * Other Half — NVIDIA NIM client (server-side only).
 * The ONLY external API this app needs.
 *
 * Endpoint (per NVIDIA API docs): POST https://integrate.api.nvidia.com/v1/chat/completions
 * OpenAI-compatible: { model, messages, temperature, top_p, max_tokens, stream }
 * Auth: Authorization: Bearer <NVIDIA_API_KEY>
 *
 * The model is asked to reply with ONLY a JSON object:
 *   { "reply": "...", "memory_updates": { ...validated patch... } }
 * parseModelOutput() tolerates plain-text replies (falls back to local
 * extraction) and sanitizePatch()/mergePatch() ensure the model can never
 * write arbitrary shapes into persistent memory.
 */
"use strict";

const ENDPOINT = "https://integrate.api.nvidia.com/v1/chat/completions";
/* meta/llama-3.1-70b-instruct (and 3.3) were retired by NVIDIA on
 * 2026-08-26 and now return HTTP 410 Gone. Current live default:
 * a Nemotron 3 reasoning model (thinking disabled in buildRequest). */
const DEFAULT_MODEL = "nvidia/nemotron-3-ultra-550b-a55b";

const LIST_CATEGORIES = [
  "actions_taken", "evidence_submitted", "results", "claims", "contradictions",
  "avoidance_patterns", "excuses", "skills_resources", "constraints", "decisions",
  "open_questions", "user_preferences", "communication_boundaries", "important_dates"
];

function buildSystemPrompt(coachSystemPrompt, memory) {
  return [
    coachSystemPrompt,
    "",
    "PERSISTENT MEMORY (JSON). This is the user\u2019s stored memory from previous sessions. Treat facts already recorded here as known. Do not contradict it without naming the contradiction. If the user\u2019s new message changes a fact, record the change in memory_updates.",
    JSON.stringify(memory),
    "",
    "OUTPUT CONTRACT — follow exactly:",
    "Respond with ONLY a JSON object, no markdown fences, no commentary outside it:",
    '{ "reply": "<your reply to the user, plain text, following all personality rules above>", '
      + '"memory_updates": { '
      + '"active_journey": {"primary_goal": null|string, "secondary_goal": null|string, "summary": null|string}, '
      + '"current_constraint": null|string, '
      + '"goals": [{"text": string, "kind": "primary"|"secondary"|"goal", "status": "active"|"superseded"}], '
      + '"actions_taken": [{"text": string}], "evidence_submitted": [{"text": string}], "results": [{"text": string}], '
      + '"claims": [{"text": string, "classification": string}], "contradictions": [{"text": string}], '
      + '"avoidance_patterns": [{"text": string, "count": number}], "excuses": [{"text": string}], '
      + '"skills_resources": [{"text": string}], "constraints": [{"text": string}], "decisions": [{"text": string}], '
      + '"open_questions": [{"text": string}], '
      + '"next_actions": [{"text": string, "due": string|null, "evidence_required": string|null}], '
      + '"user_preferences": [{"text": string}], "communication_boundaries": [{"text": string}], "important_dates": [{"text": string}] '
      + "} }",
    "memory_updates contains ONLY new or changed items from this latest exchange. Use empty arrays / nulls for unchanged categories. Never invent evidence the user did not report. Never write insults, diagnoses, or speculation as facts into memory."
  ].join("\n");
}

function isReasoningModel(model) {
  return typeof model === "string" && model.toLowerCase().indexOf("nemotron-3") > -1;
}

function buildRequest(opts) {
  var model = opts.model || DEFAULT_MODEL;
  var body = {
    model: model,
    messages: opts.messages,
    temperature: 0.5,
    top_p: 0.9,
    max_tokens: 2048,
    stream: false
  };
  /* Nemotron 3 models reason by default; undisabled thinking can consume
   * the whole token budget (empty content) and makes replies very slow. */
  if (isReasoningModel(model)) body.chat_template_kwargs = { enable_thinking: false };
  return {
    url: ENDPOINT,
    options: {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Authorization": "Bearer " + opts.apiKey
      },
      body: JSON.stringify(body)
    }
  };
}

function stripThinking(text) {
  return String(text || "").replace(/<think>[\s\S]*?<\/think>\s*/gi, "").trim();
}

function extractJsonObject(text) {
  if (typeof text !== "string") return null;
  var fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  var candidate = fenced ? fenced[1] : text;
  try { return JSON.parse(candidate); } catch (e) { /* fall through */ }
  var start = candidate.indexOf("{");
  var end = candidate.lastIndexOf("}");
  if (start > -1 && end > start) {
    try { return JSON.parse(candidate.slice(start, end + 1)); } catch (e) { return null; }
  }
  return null;
}

function parseModelOutput(content) {
  var text = typeof content === "string" ? content.trim() : "";
  if (!text) return { reply: "", patch: null };
  var obj = extractJsonObject(text);
  if (obj && typeof obj === "object") {
    var reply = obj.reply || obj.response || obj.message || obj.text || "";
    if (typeof reply === "string" && reply.trim()) {
      return { reply: stripThinking(reply), patch: sanitizePatch(obj.memory_updates || obj.memory || null) };
    }
  }
  return { reply: stripThinking(text), patch: null };
}

function cleanStr(v, max) {
  if (typeof v !== "string") return null;
  var s = v.replace(/\s+/g, " ").trim();
  if (!s) return null;
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

function sanitizeListItems(list, maxItems, withClassification) {
  if (!Array.isArray(list)) return [];
  var out = [];
  for (var i = 0; i < list.length && out.length < maxItems; i++) {
    var item = list[i];
    var text = cleanStr(typeof item === "string" ? item : item && item.text, 200);
    if (!text) continue;
    var clean = { text: text };
    if (withClassification && item && typeof item.classification === "string") {
      clean.classification = cleanStr(item.classification, 40);
    }
    if (item && typeof item.count === "number" && isFinite(item.count)) {
      clean.count = Math.max(1, Math.min(99, Math.floor(item.count)));
    }
    out.push(clean);
  }
  return out;
}

/* Only known categories, only known sub-fields, bounded sizes. */
function sanitizePatch(patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return null;
  var out = {};

  if (patch.active_journey && typeof patch.active_journey === "object") {
    var aj = {};
    ["primary_goal", "secondary_goal", "summary"].forEach(function (k) {
      var v = cleanStr(patch.active_journey[k], 200);
      if (v !== null) aj[k] = v;
    });
    if (Object.keys(aj).length) out.active_journey = aj;
  }
  if (typeof patch.current_constraint === "string") {
    var cc = cleanStr(patch.current_constraint, 200);
    if (cc) out.current_constraint = cc;
  }
  if (Array.isArray(patch.goals)) {
    out.goals = [];
    patch.goals.slice(0, 20).forEach(function (g) {
      if (!g || typeof g !== "object") return;
      var text = cleanStr(g.text, 160);
      if (!text) return;
      out.goals.push({
        text: text,
        kind: ["primary", "secondary", "goal"].indexOf(g.kind) > -1 ? g.kind : "goal",
        status: g.status === "superseded" ? "superseded" : "active"
      });
    });
  }
  LIST_CATEGORIES.forEach(function (cat) {
    if (patch[cat] === undefined) return;
    var items = sanitizeListItems(patch[cat], 20, cat === "claims");
    if (items.length) out[cat] = items;
  });
  if (Array.isArray(patch.next_actions)) {
    var acts = [];
    patch.next_actions.slice(0, 5).forEach(function (a) {
      if (!a || typeof a !== "object") return;
      var text = cleanStr(a.text, 240);
      if (!text) return;
      acts.push({
        text: text,
        due: cleanStr(a.due, 60),
        evidence_required: cleanStr(a.evidence_required, 240)
      });
    });
    if (acts.length) out.next_actions = acts;
  }
  return Object.keys(out).length ? out : null;
}

function sameText(a, b) {
  return String(a || "").toLowerCase().replace(/\s+/g, " ").trim()
    === String(b || "").toLowerCase().replace(/\s+/g, " ").trim();
}

function mergePatch(memory, patch, atISO) {
  if (!patch) return memory;
  var at = (atISO || new Date().toISOString()).slice(0, 10);

  if (patch.active_journey) {
    ["primary_goal", "secondary_goal", "summary"].forEach(function (k) {
      if (patch.active_journey[k]) memory.active_journey[k] = patch.active_journey[k];
    });
  }
  if (patch.current_constraint) memory.current_constraint = patch.current_constraint;

  if (patch.goals) {
    patch.goals.forEach(function (g) {
      var existing = memory.goals.filter(function (x) { return sameText(x.text, g.text); })[0];
      if (existing) {
        existing.status = g.status;
        if (g.kind && g.kind !== "goal") existing.kind = g.kind;
      } else {
        memory.goals.push({ text: g.text, kind: g.kind, status: g.status, created_at: at });
      }
      if (g.status === "active" && g.kind === "primary") memory.active_journey.primary_goal = g.text;
      if (g.status === "active" && g.kind === "secondary") memory.active_journey.secondary_goal = g.text;
    });
  }

  LIST_CATEGORIES.forEach(function (cat) {
    if (!patch[cat]) return;
    patch[cat].forEach(function (item) {
      var existing = memory[cat].filter(function (x) { return sameText(x.text, item.text); })[0];
      if (existing) {
        if (cat === "avoidance_patterns" && typeof item.count === "number") {
          existing.count = Math.min(999, (existing.count || 1) + item.count);
        }
        return;
      }
      var entry = { text: item.text, at: at };
      if (item.classification) entry.classification = item.classification;
      if (typeof item.count === "number") entry.count = item.count;
      memory[cat].push(entry);
    });
  });

  if (patch.next_actions) {
    patch.next_actions.forEach(function (a) {
      var exists = memory.next_actions.some(function (x) { return sameText(x.text, a.text) && x.status === "open"; });
      if (exists) return;
      memory.next_actions.push({
        text: a.text, due: a.due || null,
        evidence_required: a.evidence_required || null, status: "open", at: at
      });
    });
  }
  memory.updated_at = new Date().toISOString();
  return memory;
}

async function callNvidia(opts) {
  var fetchImpl = opts.fetchImpl || fetch;
  var req = buildRequest(opts);
  var resp = await fetchImpl(req.url, req.options);
  if (!resp.ok) {
    var err = new Error("NVIDIA endpoint returned HTTP " + resp.status);
    err.status = resp.status;
    throw err;
  }
  var data = await resp.json();
  var content = data && data.choices && data.choices[0] && data.choices[0].message
    ? data.choices[0].message.content : "";
  if (Array.isArray(content)) {
    content = content.map(function (p) { return p && p.text ? p.text : ""; }).join("");
  }
  var parsed = parseModelOutput(typeof content === "string" ? content : "");
  if (!parsed.reply) throw new Error("NVIDIA endpoint returned an empty reply");
  return parsed;
}

module.exports = {
  ENDPOINT: ENDPOINT,
  DEFAULT_MODEL: DEFAULT_MODEL,
  isReasoningModel: isReasoningModel,
  stripThinking: stripThinking,
  buildSystemPrompt: buildSystemPrompt,
  buildRequest: buildRequest,
  parseModelOutput: parseModelOutput,
  sanitizePatch: sanitizePatch,
  mergePatch: mergePatch,
  callNvidia: callNvidia
};
