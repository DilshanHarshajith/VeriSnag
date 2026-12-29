/**
 * Copy this file to `config.local.js` and fill in your own values before running
 * `npm run stage` / `npm run build`. `config.local.js` is git-ignored.
 *
 * Google OAuth (one project you own, used by all end users):
 *   1. Enable the Gmail API in Google Cloud Console.
 *   2. Create an OAuth client ID of type "Desktop app".
 *   3. Paste Client ID and Client secret here. The loopback redirect used by
 *      the extension is accepted by Desktop app clients without registering a
 *      domain; Google requires the client secret on the token exchange even
 *      when PKCE is used.
 *   4. Submit brand + gmail.readonly restricted-scope verification for the
 *      project; unverified apps are capped at 100 Google accounts.
 *
 * Mozilla OAuth notes:
 *   - unverified-app warning and 100-account cap apply until Google verification.
 *   - Choose "Advanced → Continue to VeriSnag" to grant read-only access.
 */
global.VeriSnagBuildConfig = {
  clientId: "",
  clientSecret: ""
};
