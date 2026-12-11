// Probe: does the Zoho Mail REST API work on this account's plan (the free plan has no IMAP)?
// Uses a "Self Client" grant code from https://api-console.zoho.com, valid for a few minutes.
// Read-only scopes. Prints counts and the address, never message contents.
import { requireEnv, postForm, getJson, classifyError, report } from "./lib.mjs";

const { ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, ZOHO_CODE } = requireEnv(
  "ZOHO_CLIENT_ID",
  "ZOHO_CLIENT_SECRET",
  "ZOHO_CODE",
);
const dc = process.env.ZOHO_DC ?? "com";

const token = await postForm(`https://accounts.zoho.${dc}/oauth/v2/token`, {
  grant_type: "authorization_code",
  client_id: ZOHO_CLIENT_ID,
  client_secret: ZOHO_CLIENT_SECRET,
  code: ZOHO_CODE,
});
if (token.status !== 200 || token.body.error) {
  report("zoho", "?", classifyError("zoho", token));
  process.exit(1);
}

const apiDomain = token.body.api_domain ? token.body.api_domain.replace("www.zohoapis", "mail.zoho") : `https://mail.zoho.${dc}`;
const auth = `Zoho-oauthtoken ${token.body.access_token}`;
const accounts = await getJson(`${apiDomain}/api/accounts`, auth);
if (accounts.status !== 200) {
  report("zoho", "?", classifyError("zoho", accounts));
  process.exit(1);
}

const first = accounts.body.data?.[0];
if (!first) {
  report("zoho", "?", { verdict: "unknown", reason: "The API answered but returned no mail account." });
  process.exit(1);
}
const folders = await getJson(`${apiDomain}/api/accounts/${first.accountId}/folders`, auth);
if (folders.status !== 200) {
  report("zoho", first.primaryEmailAddress, classifyError("zoho", folders));
  process.exit(1);
}

report("zoho", first.primaryEmailAddress, {
  verdict: "ok",
  reason: "Zoho Mail API read access works on this plan.",
  mailAccounts: accounts.body.data.length,
  folders: folders.body.data?.length ?? 0,
  refreshTokenIssued: Boolean(token.body.refresh_token),
});
