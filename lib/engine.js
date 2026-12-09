/*
 * Other Half — turn engine (shared by local server.js and Vercel api/*).
 *
 * One turn:
 *  1. Deterministic local extraction/classification (coach.js) always runs
 *     and updates structured memory. Crisis turns return local resources
 *     immediately and NEVER call NVIDIA.
 *  2. Otherwise, if NVIDIA_API_KEY is configured, NVIDIA generates the reply
 *     from system prompt + persistent memory + recent history, and its
 *     validated memory_updates merge into memory (lib/nvidia.js).
 *  3. If NVIDIA is unconfigured or fails, the built-in coach reply is used
 *     and `source`/`note` say so.
 * Persistence itself is lib/store.js; this module only mutates `state`.
 */
"use strict";
const Coach = require("./coach.js");
const Nvidia = require("./nvidia.js");

const ARRAY_CATEGORIES = [
  "goals", "actions_taken", "evidence_submitted", "results", "claims",
  "contradictions", "avoidance_patterns", "excuses", "skills_resources",
  "constraints", "decisions", "open_questions", "next_actions",
  "user_preferences", "communication_boundaries", "important_dates"
];

function freshState() {
  return {
    chat: [{ role: "assistant", text: Coach.GREETING, at: new Date().toISOString() }],
    memory: Coach.emptyMemory(),
    updated_at: new Date().toISOString()
  };
}

/* Coerce any stored/foreign shape into a safe state. */
function normalizeState(parsed) {
  if (!parsed || typeof parsed !== "object") return freshState();
  const memory = Object.assign(Coach.emptyMemory(), parsed.memory && typeof parsed.memory === "object" ? parsed.memory : {});
  memory.active_journey = Object.assign(
    { primary_goal: null, secondary_goal: null, summary: null },
    memory.active_journey && typeof memory.active_journey === "object" ? memory.active_journey : {}
  );
  ARRAY_CATEGORIES.forEach((cat) => {
    if (!Array.isArray(memory[cat])) memory[cat] = [];
  });
  let chat = Array.isArray(parsed.chat)
    ? parsed.chat.filter((m) => m && typeof m.text === "string" && (m.role === "user" || m.role === "assistant"))
    : [];
  if (!chat.length) chat = freshState().chat;
  return { chat: chat, memory: memory, updated_at: parsed.updated_at || null };
}

function llmConfig() {
  return {
    apiKey: process.env.NVIDIA_API_KEY || "",
    model: process.env.NVIDIA_MODEL || Nvidia.DEFAULT_MODEL
  };
}
function llmStatus() {
  const c = llmConfig();
  return { configured: Boolean(c.apiKey), model: c.model, provider: "NVIDIA NIM" };
}

async function handleTurn(text, state, opts) {
  opts = opts || {};
  const historyBefore = state.chat.slice();
  state.chat.push({ role: "user", text: text, at: new Date().toISOString() });

  const local = Coach.respond({ userText: text, memory: state.memory, history: historyBefore });
  state.memory = local.memory;

  let reply = local.reply;
  let source = local.crisis ? "builtin-crisis" : "builtin";
  let note = null;
  const cfg = llmConfig();

  if (!local.crisis && cfg.apiKey) {
    const messages = [{
      role: "system",
      content: Nvidia.buildSystemPrompt(Coach.SYSTEM_PROMPT, state.memory)
    }];
    state.chat.slice(-25).forEach((m) => messages.push({ role: m.role, content: m.text }));
    const callModel = (model) => Nvidia.callNvidia({
      apiKey: cfg.apiKey, model: model, messages: messages, fetchImpl: opts.fetchImpl
    });
    const applyParsed = (parsed) => {
      reply = parsed.reply;
      if (parsed.patch) Nvidia.mergePatch(state.memory, parsed.patch);
      source = "nvidia";
    };
    try {
      applyParsed(await callModel(cfg.model));
    } catch (err) {
      if (err.status === 410 && cfg.model !== Nvidia.DEFAULT_MODEL) {
        /* Configured model is retired (410 = permanently gone, e.g. the old
         * Llama 3.1/3.3 IDs). Retry once on the current default so a stale
         * NVIDIA_MODEL env var on Vercel doesn't silently break every turn. */
        try {
          applyParsed(await callModel(Nvidia.DEFAULT_MODEL));
          note = "Configured model " + cfg.model + " returned HTTP 410 (retired on NVIDIA). "
            + "Used current default " + Nvidia.DEFAULT_MODEL + ". Update NVIDIA_MODEL in your env to remove this notice.";
        } catch (retryErr) {
          note = "NVIDIA unavailable (" + retryErr.message + ") — answered with the built-in coach. Memory is still saved.";
          source = "builtin-fallback";
        }
      } else if (err.status === 410) {
        note = "NVIDIA returned HTTP 410 for model " + cfg.model + " (retired, or this API key's account lacks Public API Endpoints permission). "
          + "Pick a live model from GET https://integrate.api.nvidia.com/v1/models with your key and set NVIDIA_MODEL. "
          + "Answered with the built-in coach; memory is still saved.";
        source = "builtin-fallback";
      } else {
        note = "NVIDIA unavailable (" + err.message + ") — answered with the built-in coach. Memory is still saved.";
        source = "builtin-fallback";
      }
    }
  } else if (!local.crisis && !cfg.apiKey) {
    note = "NVIDIA is not configured on the server (set NVIDIA_API_KEY). Answered with the built-in coach; memory is still saved.";
  }

  state.chat.push({ role: "assistant", text: reply, at: new Date().toISOString() });
  state.memory.updated_at = new Date().toISOString();
  state.updated_at = new Date().toISOString();
  return {
    reply: reply, note: note, source: source,
    classification: local.classification, crisis: Boolean(local.crisis),
    memory: state.memory
  };
}

module.exports = {
  freshState: freshState,
  normalizeState: normalizeState,
  llmConfig: llmConfig,
  llmStatus: llmStatus,
  handleTurn: handleTurn
};
