# Provider probe (phase 0)

Throwaway scripts that answer one question before the multi-provider MCP is built: **which of
the owner's mail accounts can this server reach, and through which API?** Each probe signs in to
one account with a read-only scope, reads the address and a few counts, and prints one `RESULT`
line. Nothing is written to disk: tokens live in memory for one run.

| Provider | API | Why this one |
|---|---|---|
| Gmail and Google Workspace | Gmail API, OAuth with PKCE and a loopback redirect | What the current server already uses |
| Microsoft (personal and institutional) | Microsoft Graph, device code flow | Outlook.com dropped password IMAP; Graph covers both account types |
| Zoho Mail, including custom domains | Zoho Mail REST API, Self Client grant code | The free plan has no IMAP, POP or SMTP; the API is the only path left |

Requirements: Node 20 or newer. No `npm install`.

## Verdicts

| Verdict | Meaning | Next step |
|---|---|---|
| `ok` | The account can be read through this API | Nothing |
| `needs-admin` | An administrator (university or company IT) must approve the app | Ask IT for consent, or plan a forwarding rule |
| `needs-paid-plan` | Zoho refuses API access on the free plan | Upgrade the plan, or plan a forwarding rule |
| `blocked` | A policy refuses access and no consent fixes it | Forwarding rule, if the provider allows it |
| `setup-error` | The app registration or the code is wrong or expired | Redo the setup step |
| `timeout`, `unknown` | See the `reason` field | Share the line |

## 1. Google (Gmail)

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project, for example
   `mail-multi-mcp`.
2. **APIs and services, Library**: enable the **Gmail API**.
3. **Google Auth Platform, Branding / Audience**: user type **External**. Add each Gmail address
   you will probe as a **test user**. While the app stays in *Testing*, Google expires its
   refresh tokens after 7 days; that is fine for the probe and is solved later by publishing it.
4. **Clients, Create client**: type **Desktop app**. Copy the client ID and the client secret.
5. Run, once per Google account:

   ```bash
   GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... node spikes/provider-probe/google.mjs
   ```

   The browser opens; choose the account and accept. Port `53682` must be free
   (`PROBE_PORT=...` changes it).

## 2. Microsoft (personal and institutional)

1. In [Microsoft Entra admin center](https://entra.microsoft.com/), sign in with the
   **personal** account (outlook.com / hotmail). **App registrations, New registration**.
2. Supported account types: **Accounts in any organizational directory and personal Microsoft
   accounts**. No redirect URI.
3. **Authentication**: set **Allow public client flows** to **Yes**.
4. **API permissions**: add Microsoft Graph delegated `User.Read`, `Mail.Read` and
   `offline_access`. Do not click "Grant admin consent".
5. Copy the **Application (client) ID** from **Overview**. Run, once per Microsoft account:

   ```bash
   MS_CLIENT_ID=... node spikes/provider-probe/microsoft.mjs
   ```

   It prints a code and a URL; open the URL, enter the code and sign in with the account to
   probe. On an institutional account, a screen saying the app "needs admin approval" means
   `needs-admin`; the probe reports it.

## 3. Zoho Mail (free plan, custom domain included)

1. Sign in to [Zoho API Console](https://api-console.zoho.com/) with the Zoho account to probe
   and create a **Self Client**. Copy its client ID and client secret.
2. **Generate Code** tab: scope `ZohoMail.accounts.READ,ZohoMail.folders.READ`, time duration
   10 minutes, any description. Copy the code: it expires in minutes.
3. Run right away (use `ZOHO_DC=eu`, `in` or another data center if the account is not on
   `zoho.com`):

   ```bash
   ZOHO_CLIENT_ID=... ZOHO_CLIENT_SECRET=... ZOHO_CODE=... node spikes/provider-probe/zoho.mjs
   ```

A Self Client belongs to the Zoho account that created it: repeat steps 1 to 3 for each Zoho
account, including the custom domain one.

## 4. Record the results

Paste each `RESULT` line into [results.md](results.md), one per account. That table decides
what the real server supports and which accounts need IT, a paid plan or a forwarding rule.

## Tests

```bash
node --test spikes/provider-probe/
```

Covers the PKCE helper and the error classification, without network access.
