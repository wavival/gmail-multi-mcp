import fs from "fs";
import path from "path";
import dotenv from "dotenv";

dotenv.config();

export interface AccountConfig {
  email: string;
  name: string;
  tokenFile: string;
}

export interface RateLimitingConfig {
  maxRequestsPerSecond: number;
  batchSize: number;
}

export interface AutoArchiveConfig {
  enabled: boolean;
  daysInInbox: number;
}

export interface AppConfig {
  credentialsPath: string;
  tokenDir: string;
  redirectUri: string;
  accounts: AccountConfig[];
  rateLimiting: RateLimitingConfig;
  autoArchive: AutoArchiveConfig;
}

function loadConfig(): AppConfig {
  const configPath = path.resolve(process.env.GMAIL_MCP_CONFIG_PATH || "./config.json");
  if (!fs.existsSync(configPath)) {
    throw new Error(
      `Config file not found at ${configPath}. Copy config.json.example to config.json and fill in your accounts.`
    );
  }

  let raw: any;
  try {
    raw = JSON.parse(fs.readFileSync(configPath, "utf-8"));
  } catch (err) {
    throw new Error(`Failed to parse ${configPath}: ${(err as Error).message}`);
  }

  if (!Array.isArray(raw.accounts) || raw.accounts.length === 0) {
    throw new Error(`${configPath} must define at least one account under "accounts".`);
  }
  for (const account of raw.accounts) {
    if (!account.email || !account.name || !account.tokenFile) {
      throw new Error(
        `Invalid account entry in ${configPath}: each account needs "email", "name" and "tokenFile". Got ${JSON.stringify(account)}`
      );
    }
  }

  const credentialsPath = path.resolve(process.env.GMAIL_CREDENTIALS_PATH || "./credentials.json");
  if (!fs.existsSync(credentialsPath)) {
    throw new Error(
      `OAuth credentials file not found at ${credentialsPath}. Download it from Google Cloud Console and set GMAIL_CREDENTIALS_PATH in .env.`
    );
  }

  const tokenDir = path.resolve(process.env.GMAIL_TOKEN_PATH || "./tokens/");
  if (!fs.existsSync(tokenDir)) {
    fs.mkdirSync(tokenDir, { recursive: true });
  }

  return {
    credentialsPath,
    tokenDir,
    redirectUri: process.env.GMAIL_OAUTH_REDIRECT_URI || "http://localhost:53682/oauth2callback",
    accounts: raw.accounts,
    rateLimiting: raw.rateLimiting ?? { maxRequestsPerSecond: 5, batchSize: 10 },
    autoArchive: raw.autoArchive ?? { enabled: false, daysInInbox: 7 },
  };
}

export const CONFIG: AppConfig = loadConfig();

export function accountByKey(key: string): AccountConfig {
  const account = CONFIG.accounts.find(
    (a) => a.name.toLowerCase() === key.toLowerCase() || a.email.toLowerCase() === key.toLowerCase()
  );
  if (!account) {
    const known = CONFIG.accounts.map((a) => a.name).join(", ");
    throw new Error(`Unknown Gmail account "${key}". Configured accounts: ${known}`);
  }
  return account;
}
