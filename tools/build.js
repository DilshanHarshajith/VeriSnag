"use strict";

/**
 * Stages a signing-ready add-on in `dist/`.
 *
 * The public repo has no OAuth credentials. Copy
 * `config.local.example.js` to `config.local.js`, fill it in, then run
 * `npm run stage` (or `npm run build`). That file is injected into the staged
 * copy only, as `lib/build-config.js`, and is never committed.
 *
 * Afterwards: `web-ext sign --source-dir dist` or `web-ext build --source-dir dist`.
 */

const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const dist = path.join(root, "dist");
const EXCLUDE = new Set([
  ".git", ".gitignore", ".web-extignore", "node_modules", "tools", "dist",
  "web-ext-artifacts", "config.local.js", "config.local.example.js", "package.json",
  "package-lock.json"
]);

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (EXCLUDE.has(entry.name)) continue;
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(source, target);
    else fs.copyFileSync(source, target);
  }
}

fs.rmSync(dist, { recursive: true, force: true });
copyDir(root, dist);

const localConfig = path.join(root, "config.local.js");
const buildConfig = path.join(dist, "lib", "build-config.js");
if (fs.existsSync(localConfig)) {
  // Strip instructional comments; only the assignment ships in the XPI.
  const source = fs.readFileSync(localConfig, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .trim();
  fs.writeFileSync(buildConfig, source + "\n");
} else {
  console.warn("Warning: config.local.js not found — staging with blank OAuth credentials.");
  fs.writeFileSync(buildConfig, "global.VeriSnagBuildConfig = {};\n");
}

const manifestPath = path.join(dist, "manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
if (!manifest.background.scripts.includes("lib/build-config.js")) {
  manifest.background.scripts.unshift("lib/build-config.js");
}
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");

console.log("Staged signing-ready add-on in dist/");
