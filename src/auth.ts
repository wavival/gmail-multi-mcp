import fs from "fs";
import path from "path";
import http from "http";
import { URL } from "url";
import { exec } from "child_process";
import { google } from "googleapis";
import type { OAuth2Client } from "google-auth-library";
import { CONFIG, accountByKey } from "./config";

const SCOPES = [
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.readonly",
];

interface InstalledCredentials {
  client_id: string;
  client_secret: string;
}

function loadCredentials(): InstalledCredentials {
  const raw = JSON.parse(fs.readFileSync(CONFIG.credentialsPath, "utf-8"));
  const creds = raw.installed ?? raw.web;
  if (!creds?.client_id || !creds?.client_secret) {
    throw new Error(
      `${CONFIG.credentialsPath} must contain an "installed" or "web" OAuth client with client_id/client_secret.`
    );
  }
  return creds;
}

function openBrowser(url: string): void {
  const platform = process.platform;
  const command =
    platform === "darwin" ? `open "${url}"` : platform === "win32" ? `start "" "${url}"` : `xdg-open "${url}"`;
  exec(command, (err) => {
    if (err) {
      console.log("No se pudo abrir el navegador automáticamente. Abre esta URL manualmente:");
      console.log(url);
    }
  });
}

export class OAuth2ClientManager {
  private clients = new Map<string, OAuth2Client>();

  private tokenPath(accountKey: string): string {
    const account = accountByKey(accountKey);
    return path.join(CONFIG.tokenDir, account.tokenFile);
  }

  private newClient(): OAuth2Client {
    const creds = loadCredentials();
    return new google.auth.OAuth2(creds.client_id, creds.client_secret, CONFIG.redirectUri);
  }

  saveToken(accountEmail: string, token: Record<string, unknown>): void {
    const tokenPath = this.tokenPath(accountEmail);
    fs.mkdirSync(path.dirname(tokenPath), { recursive: true });
    fs.writeFileSync(tokenPath, JSON.stringify(token, null, 2));
  }

  private readStoredToken(accountKey: string): Record<string, unknown> | null {
    const tokenPath = this.tokenPath(accountKey);
    if (!fs.existsSync(tokenPath)) return null;
    return JSON.parse(fs.readFileSync(tokenPath, "utf-8"));
  }

  /** Returns an authenticated OAuth2 client for the account, refreshing tokens automatically. */
  async getClient(accountKey: string): Promise<OAuth2Client> {
    const cached = this.clients.get(accountKey);
    if (cached) return cached;

    const token = this.readStoredToken(accountKey);
    if (!token) {
      throw new Error(
        `No hay token guardado para la cuenta "${accountKey}". Ejecuta "npm run setup -- ${accountKey}" para autenticarla.`
      );
    }

    const client = this.newClient();
    client.setCredentials(token);
    // Persist refreshed access/refresh tokens whenever the googleapis library rotates them.
    client.on("tokens", (fresh) => {
      this.saveToken(accountKey, { ...token, ...fresh });
    });

    this.clients.set(accountKey, client);
    return client;
  }

  /** Returns a currently valid access token string for the account, refreshing if needed. */
  async loadToken(accountEmail: string): Promise<string> {
    const client = await this.getClient(accountEmail);
    const { token } = await client.getAccessToken();
    if (!token) {
      throw new Error(`No se pudo obtener un access token válido para la cuenta "${accountEmail}".`);
    }
    return token;
  }

  /** Runs the OAuth consent flow for a single account and persists its token. */
  async setupNewAccount(accountKey: string): Promise<void> {
    const account = accountByKey(accountKey);
    const client = this.newClient();
    const authUrl = client.generateAuthUrl({
      access_type: "offline",
      prompt: "consent",
      scope: SCOPES,
      login_hint: account.email,
    });

    console.log(`\nAutorizando cuenta "${account.name}" (${account.email}):`);
    console.log(authUrl);

    const code = await this.waitForAuthCode(authUrl);
    const { tokens } = await client.getToken(code);
    client.setCredentials(tokens);
    this.saveToken(accountKey, tokens as Record<string, unknown>);
    this.clients.set(accountKey, client);
    console.log(`Token guardado para "${account.name}" en ${this.tokenPath(accountKey)}`);
  }

  private waitForAuthCode(authUrl: string): Promise<string> {
    const redirect = new URL(CONFIG.redirectUri);
    const port = Number(redirect.port) || 80;

    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        const url = new URL(req.url ?? "", `http://${req.headers.host}`);
        if (url.pathname !== redirect.pathname) {
          res.writeHead(404).end();
          return;
        }

        const code = url.searchParams.get("code");
        const error = url.searchParams.get("error");

        if (error) {
          res.end("Autorización fallida. Puedes cerrar esta pestaña.");
          server.close();
          reject(new Error(`OAuth error: ${error}`));
          return;
        }
        if (code) {
          res.end("Autorización exitosa. Puedes cerrar esta pestaña.");
          server.close();
          resolve(code);
          return;
        }
        res.writeHead(400).end();
      });

      server.on("error", reject);
      server.listen(port, () => openBrowser(authUrl));
    });
  }
}

export const oauthManager = new OAuth2ClientManager();
