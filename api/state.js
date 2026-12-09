"use strict";
const engine = require("../lib/engine.js");
const store = require("../lib/store.js");
const { sendJson, methodGuard } = require("../lib/respond.js");

module.exports = async (req, res) => {
  if (!methodGuard(req, res, ["GET"])) return;
  try {
    const state = await store.loadState();
    sendJson(res, 200, { chat: state.chat, memory: state.memory, llm: engine.llmStatus(), storage: store.storageInfo() });
  } catch (err) {
    console.error("[otherhalf] state", err);
    sendJson(res, 500, { error: "State store unavailable" });
  }
};
