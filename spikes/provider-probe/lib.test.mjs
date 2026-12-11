import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { pkcePair, classifyError } from "./lib.mjs";

test("pkcePair returns an S256 challenge of its verifier", () => {
  const { verifier, challenge } = pkcePair();
  assert.match(verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(challenge, crypto.createHash("sha256").update(verifier).digest("base64url"));
});

test("microsoft admin consent errors need an administrator", () => {
  const r = classifyError("microsoft", {
    status: 400,
    body: { error: "invalid_grant", error_description: "AADSTS65001: The user or administrator has not consented" },
  });
  assert.equal(r.verdict, "needs-admin");
});

test("microsoft admin approval page (AADSTS90094) needs an administrator", () => {
  const r = classifyError("microsoft", { status: 400, body: { error_description: "AADSTS90094: admin approval required" } });
  assert.equal(r.verdict, "needs-admin");
});

test("microsoft conditional access is blocked", () => {
  const r = classifyError("microsoft", { status: 400, body: { error_description: "AADSTS53003: Access has been blocked" } });
  assert.equal(r.verdict, "blocked");
});

test("zoho plan refusal needs a paid plan", () => {
  const r = classifyError("zoho", {
    status: 400,
    body: { status: { code: 400, description: "This feature is not available for your plan. Upgrade" } },
  });
  assert.equal(r.verdict, "needs-paid-plan");
});

test("zoho expired grant code is a setup error", () => {
  const r = classifyError("zoho", { status: 200, body: { error: "invalid_code" } });
  assert.equal(r.verdict, "setup-error");
});

test("google workspace policy needs an administrator", () => {
  const r = classifyError("google", { status: 400, body: { error: "admin_policy_enforced" } });
  assert.equal(r.verdict, "needs-admin");
});

test("google disabled api is a setup error", () => {
  const r = classifyError("google", {
    status: 403,
    body: { error: { message: "Gmail API has not been used in project 123 before or it is disabled", status: "PERMISSION_DENIED" } },
  });
  assert.equal(r.verdict, "setup-error");
});

test("unrecognised 403 is reported as blocked", () => {
  assert.equal(classifyError("google", { status: 403, body: {} }).verdict, "blocked");
});

test("anything else is unknown and keeps the status", () => {
  const r = classifyError("zoho", { status: 500, body: { oops: true } });
  assert.equal(r.verdict, "unknown");
  assert.match(r.reason, /HTTP 500/);
});
