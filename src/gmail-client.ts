import { google, gmail_v1 } from "googleapis";
import { CONFIG, AppConfig, accountByKey } from "./config";
import { oauthManager } from "./auth";

export interface Email {
  id: string;
  threadId: string;
  account: string;
  sender: string;
  to: string;
  subject: string;
  body: string;
  snippet: string;
  date: string;
  labels: string[];
  unread: boolean;
}

export interface DailySummary {
  account: string;
  date: string;
  stats: {
    total: number;
    unread: number;
    byCategory: Record<string, number>;
  };
  summary: string;
  actionItems: string[];
}

export interface SearchFilters {
  sender?: string;
  dateFrom?: string | Date;
  dateTo?: string | Date;
  folder?: string;
  query?: string;
  limit?: number;
}

/** Simple concurrency-limited queue so we stay under the Gmail API rate limit. */
class RateLimiter {
  private queue: Array<() => void> = [];
  private active = 0;

  constructor(private maxConcurrent: number) {}

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

const SYSTEM_LABELS = new Set(["INBOX", "SENT", "DRAFT", "TRASH", "SPAM", "UNREAD", "STARRED", "IMPORTANT"]);

function decodeBase64Url(data: string): string {
  return Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf-8");
}

function encodeBase64Url(data: string): string {
  return Buffer.from(data).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function encodeHeaderValue(value: string): string {
  // eslint-disable-next-line no-control-regex
  return /[^\x00-\x7F]/.test(value) ? `=?UTF-8?B?${Buffer.from(value).toString("base64")}?=` : value;
}

function header(headers: gmail_v1.Schema$MessagePartHeader[] | undefined, name: string): string {
  return headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? "";
}

function extractBody(payload?: gmail_v1.Schema$MessagePart): string {
  if (!payload) return "";
  if (payload.body?.data) {
    return decodeBase64Url(payload.body.data);
  }
  if (payload.parts) {
    const plain = payload.parts.find((p) => p.mimeType === "text/plain");
    if (plain?.body?.data) return decodeBase64Url(plain.body.data);
    for (const part of payload.parts) {
      const nested = extractBody(part);
      if (nested) return nested;
    }
  }
  return "";
}

function toEmail(account: string, message: gmail_v1.Schema$Message): Email {
  const headers = message.payload?.headers;
  const labels = message.labelIds ?? [];
  return {
    id: message.id ?? "",
    threadId: message.threadId ?? "",
    account,
    sender: header(headers, "From"),
    to: header(headers, "To"),
    subject: header(headers, "Subject"),
    body: extractBody(message.payload),
    snippet: message.snippet ?? "",
    date: header(headers, "Date"),
    labels,
    unread: labels.includes("UNREAD"),
  };
}

function toDateStamp(value: string | Date): string {
  const date = typeof value === "string" ? new Date(value) : value;
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}

function buildSearchQuery(filters: SearchFilters): string {
  const parts: string[] = [];
  if (filters.sender) parts.push(`from:${filters.sender}`);
  if (filters.dateFrom) parts.push(`after:${toDateStamp(filters.dateFrom)}`);
  if (filters.dateTo) parts.push(`before:${toDateStamp(filters.dateTo)}`);
  if (filters.folder) {
    const folder = filters.folder.toUpperCase();
    if (folder === "INBOX") parts.push("in:inbox");
    else if (folder === "SENT") parts.push("in:sent");
    else if (folder === "DRAFT" || folder === "DRAFTS") parts.push("in:drafts");
    else parts.push(`label:${filters.folder}`);
  }
  if (filters.query) parts.push(filters.query);
  return parts.join(" ");
}

interface RawMessageParams {
  from: string;
  to: string;
  subject: string;
  body: string;
  inReplyTo?: string;
  references?: string;
}

function buildRawMessage(params: RawMessageParams): string {
  const headers = [
    `From: ${params.from}`,
    `To: ${params.to}`,
    `Subject: ${encodeHeaderValue(params.subject)}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
  ];
  if (params.inReplyTo) headers.push(`In-Reply-To: ${params.inReplyTo}`);
  if (params.references) headers.push(`References: ${params.references}`);

  const message = `${headers.join("\r\n")}\r\n\r\n${params.body}`;
  return encodeBase64Url(message);
}

const CATEGORY_RULES: Array<{ category: string; test: (email: Email) => boolean }> = [
  {
    category: "GitHub",
    test: (e) => /github\.com/i.test(e.sender) || /\bpull request\b|\bPR\b|\bissue\b/i.test(e.subject),
  },
  {
    category: "Deploy",
    test: (e) => /vercel\.com|railway\.app|netlify\.com|render\.com/i.test(e.sender) || /deploy/i.test(e.subject),
  },
  {
    category: "Facturas",
    test: (e) => /factura|invoice|payment|receipt|recibo/i.test(e.subject),
  },
  {
    category: "Spam",
    test: (e) => e.labels.includes("SPAM"),
  },
];

function categorize(email: Email): string {
  for (const rule of CATEGORY_RULES) {
    if (rule.test(email)) return rule.category;
  }
  return "Other";
}

const ACTION_KEYWORDS = /pull request|action required|respond|responder|pendiente|factura|invoice|urgente/i;

export class GmailClientManager {
  private gmailClients = new Map<string, gmail_v1.Gmail>();
  private labelCache = new Map<string, string>();
  private rateLimiter: RateLimiter;

  constructor(private config: AppConfig = CONFIG) {
    this.rateLimiter = new RateLimiter(config.rateLimiting.maxRequestsPerSecond);
  }

  private call<T>(fn: () => Promise<T>): Promise<T> {
    return this.rateLimiter.execute(fn);
  }

  private async gmailFor(accountKey: string): Promise<gmail_v1.Gmail> {
    const account = accountByKey(accountKey);
    const cached = this.gmailClients.get(account.email);
    if (cached) return cached;

    const auth = await oauthManager.getClient(accountKey);
    const client = google.gmail({ version: "v1", auth });
    this.gmailClients.set(account.email, client);
    return client;
  }

  private async resolveOrCreateLabelId(account: string, gmail: gmail_v1.Gmail, name: string): Promise<string> {
    const upper = name.toUpperCase();
    if (SYSTEM_LABELS.has(upper)) return upper;

    const cacheKey = `${account}::${name.toLowerCase()}`;
    const cached = this.labelCache.get(cacheKey);
    if (cached) return cached;

    const list = await this.call(() => gmail.users.labels.list({ userId: "me" }));
    const existing = list.data.labels?.find((l) => l.name?.toLowerCase() === name.toLowerCase());
    if (existing?.id) {
      this.labelCache.set(cacheKey, existing.id);
      return existing.id;
    }

    const created = await this.call(() =>
      gmail.users.labels.create({
        userId: "me",
        requestBody: { name, labelListVisibility: "labelShow", messageListVisibility: "show" },
      })
    );
    const id = created.data.id;
    if (!id) throw new Error(`No se pudo crear la etiqueta "${name}".`);
    this.labelCache.set(cacheKey, id);
    return id;
  }

  private async getMessageIdHeader(
    gmail: gmail_v1.Gmail,
    messageId: string
  ): Promise<{ messageIdHeader: string; threadId: string }> {
    const res = await this.call(() =>
      gmail.users.messages.get({ userId: "me", id: messageId, format: "metadata", metadataHeaders: ["Message-ID"] })
    );
    return {
      messageIdHeader: header(res.data.payload?.headers, "Message-ID"),
      threadId: res.data.threadId ?? "",
    };
  }

  // ---- Lectura ----

  async readEmail(account: string, messageId: string): Promise<Email> {
    const gmail = await this.gmailFor(account);
    const res = await this.call(() => gmail.users.messages.get({ userId: "me", id: messageId, format: "full" }));
    return toEmail(account, res.data);
  }

  async listEmails(account: string, query: string, limit = 20): Promise<Email[]> {
    const gmail = await this.gmailFor(account);
    const list = await this.call(() => gmail.users.messages.list({ userId: "me", q: query, maxResults: limit }));
    const refs = list.data.messages ?? [];

    return Promise.all(
      refs.map((ref) =>
        this.call(() =>
          gmail.users.messages.get({
            userId: "me",
            id: ref.id!,
            format: "metadata",
            metadataHeaders: ["From", "To", "Subject", "Date"],
          })
        ).then((res) => toEmail(account, res.data))
      )
    );
  }

  async searchEmails(account: string, filters: SearchFilters): Promise<Email[]> {
    const query = buildSearchQuery(filters);
    return this.listEmails(account, query, filters.limit ?? 20);
  }

  // ---- Escritura ----

  async draftEmail(account: string, to: string, subject: string, body: string): Promise<string> {
    const gmail = await this.gmailFor(account);
    const accountConfig = accountByKey(account);
    const raw = buildRawMessage({ from: accountConfig.email, to, subject, body });

    const res = await this.call(() =>
      gmail.users.drafts.create({ userId: "me", requestBody: { message: { raw } } })
    );
    const draftId = res.data.id;
    if (!draftId) throw new Error("Gmail no devolvió un draftId.");
    return draftId;
  }

  async sendEmail(account: string, to: string, subject: string, body: string, replyTo?: string): Promise<string> {
    const gmail = await this.gmailFor(account);
    const accountConfig = accountByKey(account);

    let inReplyTo: string | undefined;
    let references: string | undefined;
    let threadId: string | undefined;

    if (replyTo) {
      const meta = await this.getMessageIdHeader(gmail, replyTo);
      inReplyTo = meta.messageIdHeader || undefined;
      references = meta.messageIdHeader || undefined;
      threadId = meta.threadId || undefined;
    }

    const raw = buildRawMessage({ from: accountConfig.email, to, subject, body, inReplyTo, references });
    const res = await this.call(() =>
      gmail.users.messages.send({ userId: "me", requestBody: { raw, threadId } })
    );
    const messageId = res.data.id;
    if (!messageId) throw new Error("Gmail no devolvió un messageId.");
    return messageId;
  }

  async sendDraft(account: string, draftId: string): Promise<string> {
    const gmail = await this.gmailFor(account);
    const res = await this.call(() => gmail.users.drafts.send({ userId: "me", requestBody: { id: draftId } }));
    const messageId = res.data.id;
    if (!messageId) throw new Error("Gmail no devolvió un messageId al enviar el draft.");
    return messageId;
  }

  // ---- Organización ----

  async moveEmail(account: string, messageId: string, label: string): Promise<void> {
    const gmail = await this.gmailFor(account);
    const labelId = await this.resolveOrCreateLabelId(account, gmail, label);
    await this.call(() =>
      gmail.users.messages.modify({
        userId: "me",
        id: messageId,
        requestBody: { addLabelIds: [labelId], removeLabelIds: ["INBOX"] },
      })
    );
  }

  async labelEmail(account: string, messageId: string, labels: string[]): Promise<void> {
    const gmail = await this.gmailFor(account);
    const labelIds = await Promise.all(labels.map((l) => this.resolveOrCreateLabelId(account, gmail, l)));
    await this.call(() =>
      gmail.users.messages.modify({ userId: "me", id: messageId, requestBody: { addLabelIds: labelIds } })
    );
  }

  async deleteEmail(account: string, messageId: string, permanent = false): Promise<void> {
    const gmail = await this.gmailFor(account);
    if (permanent) {
      await this.call(() => gmail.users.messages.delete({ userId: "me", id: messageId }));
    } else {
      await this.call(() => gmail.users.messages.trash({ userId: "me", id: messageId }));
    }
  }

  // ---- Resúmenes ----

  async summarizeInbox(account: string, daysBack = 1): Promise<DailySummary> {
    const accountConfig = accountByKey(account);
    const emails = await this.listEmails(account, `newer_than:${daysBack}d`, 100);

    const byCategory: Record<string, number> = {};
    let unread = 0;
    for (const email of emails) {
      const category = categorize(email);
      byCategory[category] = (byCategory[category] ?? 0) + 1;
      if (email.unread) unread++;
    }

    const bySenderDomain = new Map<string, number>();
    for (const email of emails) {
      const domain = email.sender.match(/@([\w.-]+)/)?.[1] ?? email.sender;
      bySenderDomain.set(domain, (bySenderDomain.get(domain) ?? 0) + 1);
    }
    const topDomains = [...bySenderDomain.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);

    const categoryList = Object.entries(byCategory)
      .map(([category, count]) => `${count} de ${category}`)
      .join(", ");
    const domainList = topDomains.map(([domain, count]) => `${domain} (${count})`).join(", ");

    const summary =
      emails.length === 0
        ? `Sin correos nuevos en ${accountConfig.name} en los últimos ${daysBack} día(s).`
        : [
            `${emails.length} correos nuevos en ${accountConfig.name} (${unread} sin leer).`,
            categoryList && `Por categoría: ${categoryList}.`,
            domainList && `Remitentes frecuentes: ${domainList}.`,
          ]
            .filter(Boolean)
            .join(" ");

    const actionItems = emails
      .filter((e) => e.unread && ACTION_KEYWORDS.test(`${e.subject} ${e.snippet}`))
      .slice(0, 5)
      .map((e) => `Revisar: "${e.subject}" de ${e.sender}`);

    return {
      account: accountConfig.name,
      date: new Date().toISOString().slice(0, 10),
      stats: { total: emails.length, unread, byCategory },
      summary,
      actionItems,
    };
  }

  async summarizeAllAccounts(daysBack = 1): Promise<Map<string, DailySummary>> {
    const result = new Map<string, DailySummary>();
    for (const account of this.config.accounts) {
      result.set(account.name, await this.summarizeInbox(account.name, daysBack));
    }
    return result;
  }

  // ---- Automatización ----

  async archiveOldEmails(account: string, daysThreshold: number): Promise<number> {
    const gmail = await this.gmailFor(account);
    const query = `in:inbox older_than:${daysThreshold}d`;
    const list = await this.call(() => gmail.users.messages.list({ userId: "me", q: query, maxResults: 500 }));
    const ids = (list.data.messages ?? []).map((m) => m.id).filter((id): id is string => Boolean(id));
    if (ids.length === 0) return 0;

    const archiveLabelId = await this.resolveOrCreateLabelId(account, gmail, "Archive");
    await this.call(() =>
      gmail.users.messages.batchModify({
        userId: "me",
        requestBody: { ids, addLabelIds: [archiveLabelId], removeLabelIds: ["INBOX"] },
      })
    );
    return ids.length;
  }
}

export const gmailClientManager = new GmailClientManager();
