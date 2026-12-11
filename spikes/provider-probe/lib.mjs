// Shared helpers for the provider probes. No dependencies: Node 20+ only.
// Tokens live in memory for the length of one run and are never written to disk.
import crypto from "node:crypto";
import http from "node:http";
import { exec } from "node:child_process";

export function pkcePair() {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function requireEnv(...names) {
  const missing = names.filter((n) => !process.env[n]);
  if (missing.length) {
    console.error(`Missing environment variables: ${missing.join(", ")}`);
    console.error("See spikes/provider-probe/README.md for how to obtain them.");
    process.exit(2);
  }
  return Object.fromEntries(names.map((n) => [n, process.env[n]]));
}

export function openBrowser(url) {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? 'start ""' : "xdg-open";
  exec(`${cmd} "${url}"`, () => {});
  console.log(`\nIf the browser did not open, visit:\n${url}\n`);
}

/** Waits for one OAuth redirect on 127.0.0.1:<port><path> and resolves with its query params. */
export function waitForRedirect(port, path = "/callback", timeoutMs = 300_000) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, `http://127.0.0.1:${port}`);
      if (url.pathname !== path) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Probe received the authorization. You can close this tab.");
      clearTimeout(timer);
      server.close();
      resolve(Object.fromEntries(url.searchParams));
    });
    const timer = setTimeout(() => {
      server.close();
      reject(new Error("Timed out waiting for the OAuth redirect"));
    }, timeoutMs);
    server.listen(port, "127.0.0.1");
  });
}

export async function postForm(url, fields) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

export async function getJson(url, accessToken, extraHeaders = {}) {
  const res = await fetch(url, { headers: { Authorization: accessToken, ...extraHeaders } });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

/**
 * Maps a provider error to a verdict the owner can act on. Kept pure so it can be tested
 * without network access.
 */
export function classifyError(provider, { status, body }) {
  const text = JSON.stringify(body ?? {});
  if (provider === "microsoft") {
    if (/AADSTS65001|AADSTS90094|AADSTS90095|admin_consent|consent_required/i.test(text)) {
      return { verdict: "needs-admin", reason: "The tenant requires an administrator to approve the app." };
    }
    if (/AADSTS53003|AADSTS50105|AADSTS7000112/i.test(text)) {
      return { verdict: "blocked", reason: "Conditional access or tenant policy blocks this app." };
    }
    if (/MailboxNotEnabledForRESTAPI|MailboxNotSupported/i.test(text)) {
      return { verdict: "blocked", reason: "The mailbox does not allow REST API access." };
    }
  }
  if (provider === "zoho") {
    if (/(not|un)available.*(plan|edition)|upgrade|paid plan|EXTRA_FEATURE|not allowed for/i.test(text)) {
      return { verdict: "needs-paid-plan", reason: "Zoho refuses API access on this plan." };
    }
    if (/invalid_code|invalid_client|INVALID_OAUTHTOKEN/i.test(text)) {
      return { verdict: "setup-error", reason: "OAuth code, client or token is wrong or expired; redo the setup step." };
    }
  }
  if (provider === "google") {
    if (/admin_policy_enforced|org_internal|access_denied.*admin/i.test(text)) {
      return { verdict: "needs-admin", reason: "The Workspace administrator blocks third-party apps." };
    }
    if (/access_not_configured|SERVICE_DISABLED|has not been used in project/i.test(text)) {
      return { verdict: "setup-error", reason: "Enable the Gmail API in the Google Cloud project." };
    }
  }
  if (status === 401 || status === 403) {
    return { verdict: "blocked", reason: `HTTP ${status}: access refused.` };
  }
  return { verdict: "unknown", reason: `HTTP ${status}: ${text.slice(0, 300)}` };
}

export function report(provider, account, result) {
  const line = { provider, account, ...result };
  console.log("\nRESULT " + JSON.stringify(line));
  return line;
}
