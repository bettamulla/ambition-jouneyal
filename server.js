/*
 * Other Half — local dev server.
 * On Vercel you do NOT run this file: public/ is served statically and
 * api/*.js run as functions (same handlers this server delegates to, so
 * local and deployed behaviour match).
 *
 * Locally: serves public/ and /api/* using lib/store.js file backend
 * (data/otherhalf.json) unless Redis env vars are set.
 * Usage: node server.js [port]
 */
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");

/* tiny .env loader (real env vars win); Vercel injects env itself */
function loadDotEnv(file) {
  let raw;
  try { raw = fs.readFileSync(file, "utf8"); } catch { return; }
  raw.split(/\r?\n/).forEach((line) => {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) return;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  });
}
loadDotEnv(path.join(__dirname, ".env"));

const engine = require("./lib/engine.js");
const store = require("./lib/store.js");
const handlers = {
  "/api/health": require("./api/health.js"),
  "/api/state": require("./api/state.js"),
  "/api/chat": require("./api/chat.js"),
  "/api/reset": require("./api/reset.js")
};

const PORT = Number(process.argv[2] || process.env.PORT || 4173);
const HOST = process.env.HOST || "127.0.0.1";
const PUBLIC = path.join(__dirname, "public");
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/plain; charset=utf-8"
};
const ALLOW = new Set(["index.html", "style.css", "coach.js", "app.js"]);

const server = http.createServer(async (req, res) => {
  let urlPath;
  try { urlPath = decodeURIComponent(new URL(req.url, "http://localhost").pathname); }
  catch { res.writeHead(400); return res.end("Bad request"); }

  const handler = handlers[urlPath];
  if (handler) {
    try { await handler(req, res); }
    catch (err) { console.error("[otherhalf]", err); if (!res.headersSent) { res.writeHead(500); res.end("Internal server error"); } }
    return;
  }
  if (urlPath.startsWith("/api/")) { res.writeHead(404); return res.end("Not found"); }

  if (urlPath === "/") urlPath = "/index.html";
  const name = path.basename(urlPath);
  if (!ALLOW.has(name) || req.method !== "GET") { res.writeHead(404); return res.end("Not found"); }
  fs.readFile(path.join(PUBLIC, name), (err, data) => {
    if (err) { res.writeHead(500); return res.end("Server error"); }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(name)] || "application/octet-stream", "Cache-Control": "no-cache" });
    res.end(data);
  });
});

server.listen(PORT, HOST, () => {
  const llm = engine.llmStatus();
  const storage = store.storageInfo();
  console.log(`Other Half running at http://${HOST}:${PORT}`);
  console.log(`Persistent memory backend: ${storage.backend}${storage.file ? " (" + storage.file + ")" : ""}${storage.key ? " (key " + storage.key + ")" : ""}`);
  console.log(llm.configured ? `LLM: NVIDIA NIM model ${llm.model}` : "LLM: NVIDIA not configured (set NVIDIA_API_KEY in .env or env) — built-in coach only");
});
