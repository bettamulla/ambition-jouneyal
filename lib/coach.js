/*
 * Canonical coach logic lives in public/coach.js (it must be a static
 * file for the browser). This shim re-exports it for Node (server,
 * Vercel functions, tests) so there is exactly one implementation.
 */
"use strict";
module.exports = require("../public/coach.js");
