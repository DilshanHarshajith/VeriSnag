"use strict";

/**
 * Store-build configuration.
 *
 * In the public repository these values are intentionally blank. Before signing
 * a release, copy `config.local.example.js` to `config.local.js`, fill in your
 * own Google OAuth client, and run `npm run stage`. The staging step injects
 * `config.local.js` as `lib/build-config.js` into `dist/`, so credentials never
 * end up in git or in the public source tree.
 *
 * Settings in `config.local.js` are merged over these defaults by the staged
 * `lib/build-config.js`. VeriSnag is completely free and has no account limits.
 */
(function (global) {
  const build = global.VeriSnagBuildConfig || {};

  global.VeriSnagConfig = Object.freeze({
    // Developer-owned Google OAuth client ("Desktop app", Gmail API enabled).
    clientId: typeof build.clientId === "string" ? build.clientId.trim() : "",
    clientSecret: typeof build.clientSecret === "string" ? build.clientSecret.trim() : ""
  });
})(typeof globalThis !== "undefined" ? globalThis : self);
