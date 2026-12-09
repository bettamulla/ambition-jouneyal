"use strict";
const engine = require("../lib/engine.js");
const store = require("../lib/store.js");
const { sendJson, methodGuard } = require("../lib/respond.js");

module.exports = async (req, res) => {
  if (!methodGuard(req, res, ["GET"])) return;
  try {
    const state = await store.loadState();
    sendJson(res, 200, { ok: true, llm: engine.llmStatus(), storage: store.storageInfo(), turns: state.chat.length });
  } catch (err) {
    console.error("[otherhalf] health", err);
    sendJson(res, 500, { ok: false, error: "State store unavailable", llm: engine.llmStatus(), storage: store.storageInfo() });
  }
};
