// Probe: can this Microsoft account (personal or institutional) be read through Microsoft Graph?
// Device code flow: no redirect URI, works for personal and work/school accounts.
// Read-only scope. Prints counts and the address, never message contents.
import { requireEnv, postForm, getJson, classifyError, report } from "./lib.mjs";

const { MS_CLIENT_ID } = requireEnv("MS_CLIENT_ID");
const tenant = process.env.MS_TENANT ?? "common";
const base = `https://login.microsoftonline.com/${tenant}/oauth2/v2.0`;
const scope = "offline_access User.Read Mail.Read";

const device = await postForm(`${base}/devicecode`, { client_id: MS_CLIENT_ID, scope });
if (device.status !== 200) {
  report("microsoft", "?", classifyError("microsoft", device));
  process.exit(1);
}
console.log(`\n${device.body.message}\n`);

const deadline = Date.now() + device.body.expires_in * 1000;
let interval = (device.body.interval ?? 5) * 1000;
let token;
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, interval));
  const res = await postForm(`${base}/token`, {
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    client_id: MS_CLIENT_ID,
    device_code: device.body.device_code,
  });
  if (res.status === 200) {
    token = res.body;
    break;
  }
  if (res.body.error === "authorization_pending") continue;
  if (res.body.error === "slow_down") {
    interval += 5000;
    continue;
  }
  report("microsoft", "?", classifyError("microsoft", res));
  process.exit(1);
}
if (!token) {
  report("microsoft", "?", { verdict: "timeout", reason: "The device code expired before sign-in finished." });
  process.exit(1);
}

const auth = `Bearer ${token.access_token}`;
const me = await getJson("https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName", auth);
if (me.status !== 200) {
  report("microsoft", "?", classifyError("microsoft", me));
  process.exit(1);
}
const account = me.body.mail ?? me.body.userPrincipalName;
const inbox = await getJson(
  "https://graph.microsoft.com/v1.0/me/mailFolders/inbox?$select=totalItemCount,unreadItemCount",
  auth,
);
if (inbox.status !== 200) {
  report("microsoft", account, classifyError("microsoft", inbox));
  process.exit(1);
}

report("microsoft", account, {
  verdict: "ok",
  reason: "Microsoft Graph read access works.",
  inboxTotal: inbox.body.totalItemCount,
  inboxUnread: inbox.body.unreadItemCount,
  refreshTokenIssued: Boolean(token.refresh_token),
});
