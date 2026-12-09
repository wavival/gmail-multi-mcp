// Probe: can this Gmail / Google Workspace account be read through the Gmail API?
// Read-only scope. Prints counts and the address, never message contents.
import { pkcePair, requireEnv, openBrowser, waitForRedirect, postForm, getJson, classifyError, report } from "./lib.mjs";

const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET } = requireEnv("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET");
const port = Number(process.env.PROBE_PORT ?? 53682);
const redirectUri = `http://127.0.0.1:${port}/callback`;
const { verifier, challenge } = pkcePair();

const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
authUrl.search = new URLSearchParams({
  client_id: GOOGLE_CLIENT_ID,
  redirect_uri: redirectUri,
  response_type: "code",
  scope: "https://www.googleapis.com/auth/gmail.readonly",
  access_type: "offline",
  prompt: "consent select_account",
  code_challenge: challenge,
  code_challenge_method: "S256",
}).toString();

openBrowser(authUrl.toString());
const params = await waitForRedirect(port);
if (params.error) {
  report("google", "?", classifyError("google", { status: 400, body: params }));
  process.exit(1);
}

const token = await postForm("https://oauth2.googleapis.com/token", {
  code: params.code,
  client_id: GOOGLE_CLIENT_ID,
  client_secret: GOOGLE_CLIENT_SECRET,
  redirect_uri: redirectUri,
  grant_type: "authorization_code",
  code_verifier: verifier,
});
if (token.status !== 200) {
  report("google", "?", classifyError("google", token));
  process.exit(1);
}

const auth = `Bearer ${token.body.access_token}`;
const profile = await getJson("https://gmail.googleapis.com/gmail/v1/users/me/profile", auth);
if (profile.status !== 200) {
  report("google", "?", classifyError("google", profile));
  process.exit(1);
}
const labels = await getJson("https://gmail.googleapis.com/gmail/v1/users/me/labels", auth);

report("google", profile.body.emailAddress, {
  verdict: "ok",
  reason: "Gmail API read access works.",
  messagesTotal: profile.body.messagesTotal,
  labels: labels.body.labels?.length ?? 0,
  refreshTokenIssued: Boolean(token.body.refresh_token),
});
