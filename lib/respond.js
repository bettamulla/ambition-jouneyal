/* Shared HTTP helpers for api/* handlers (also used by local server.js). */
"use strict";

function sendJson(res, code, obj) {
  res.statusCode = code;
  if (typeof res.setHeader === "function") {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
  }
  res.end(JSON.stringify(obj));
}

/* Vercel pre-parses JSON bodies into req.body; raw Node requests need reading. */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    if (req.body !== undefined && req.body !== null) {
      if (typeof req.body === "string") {
        try { resolve(req.body ? JSON.parse(req.body) : {}); } catch (e) { reject(e); }
      } else {
        resolve(req.body);
      }
      return;
    }
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > 65536) { reject(new Error("body too large")); if (req.destroy) req.destroy(); }
      chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c)));
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      try { resolve(raw ? JSON.parse(raw) : {}); } catch (e) { reject(e); }
    });
    req.on("error", reject);
  });
}

function methodGuard(req, res, allowed) {
  if (allowed.indexOf(req.method || "GET") === -1) {
    sendJson(res, 405, { error: "Method not allowed" });
    return false;
  }
  return true;
}

module.exports = { sendJson: sendJson, readJsonBody: readJsonBody, methodGuard: methodGuard };
