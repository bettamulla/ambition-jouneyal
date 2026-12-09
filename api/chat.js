"use strict";
const engine = require("../lib/engine.js");
const store = require("../lib/store.js");
const { sendJson, readJsonBody, methodGuard } = require("../lib/respond.js");

module.exports = async (req, res) => {
  if (!methodGuard(req, res, ["POST"])) return;
  let body;
  try { body = await readJsonBody(req); }
  catch { return sendJson(res, 400, { error: "Invalid JSON body" }); }
  const text = body && typeof body.text === "string" ? body.text.trim() : "";
  if (!text) return sendJson(res, 400, { error: "text is required" });
  try {
    const state = await store.loadState();
    const result = await engine.handleTurn(text, state);
    await store.saveState(state);
    sendJson(res, 200, Object.assign({}, result, { llm: engine.llmStatus(), storage: store.storageInfo() }));
  } catch (err) {
    console.error("[otherhalf] chat", err);
    sendJson(res, 500, { error: "Internal server error" });
  }
};
