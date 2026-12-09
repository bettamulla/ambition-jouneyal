"use strict";
const store = require("../lib/store.js");
const { sendJson, methodGuard } = require("../lib/respond.js");

module.exports = async (req, res) => {
  if (!methodGuard(req, res, ["POST"])) return;
  try {
    const state = await store.resetState();
    sendJson(res, 200, { ok: true, chat: state.chat, memory: state.memory, storage: store.storageInfo() });
  } catch (err) {
    console.error("[otherhalf] reset", err);
    sendJson(res, 500, { error: "State store unavailable" });
  }
};
