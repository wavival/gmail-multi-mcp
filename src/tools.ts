import { z, ZodRawShape } from "zod";
import { gmailClientManager } from "./gmail-client";
import { CONFIG } from "./config";

type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
};

interface ToolDefinition<Shape extends ZodRawShape> {
  name: string;
  description: string;
  inputSchema: Shape;
  handler: (args: z.objectOutputType<Shape, z.ZodTypeAny>) => Promise<ToolResult>;
}

function ok(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function fail(context: string, err: unknown): ToolResult {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`gmail-multi-mcp: ${context} falló: ${message}`);
  return { content: [{ type: "text", text: `Error en ${context}: ${message}` }], isError: true };
}

const accountField = z.string().describe('Cuenta configurada en config.json, por nombre (ej. "personal") o email.');

function tool<Shape extends ZodRawShape>(def: ToolDefinition<Shape>): ToolDefinition<Shape> {
  return def;
}

export const TOOLS = [
  tool({
    name: "read_email",
    description: "Lee un email completo (remitente, asunto, cuerpo, fecha, labels) de una cuenta Gmail.",
    inputSchema: {
      account: accountField,
      messageId: z.string().describe("ID del mensaje en Gmail."),
    },
    handler: async ({ account, messageId }) => {
      try {
        const email = await gmailClientManager.readEmail(account, messageId);
        return ok(email);
      } catch (err) {
        return fail("read_email", err);
      }
    },
  }),

  tool({
    name: "list_inbox",
    description: "Lista los emails recientes de una cuenta (remitente, asunto, fecha, preview).",
    inputSchema: {
      account: accountField,
      limit: z.number().int().positive().max(200).default(20).describe("Máximo de emails a devolver."),
      daysBack: z.number().int().positive().default(1).describe("Cuántos días atrás buscar."),
    },
    handler: async ({ account, limit, daysBack }) => {
      try {
        const emails = await gmailClientManager.listEmails(account, `newer_than:${daysBack}d`, limit);
        return ok(emails);
      } catch (err) {
        return fail("list_inbox", err);
      }
    },
  }),

  tool({
    name: "search_emails",
    description: "Busca emails en una cuenta usando filtros (remitente, rango de fechas, carpeta, texto libre).",
    inputSchema: {
      account: accountField,
      sender: z.string().optional().describe('Filtra por remitente/dominio, ej. "github.com".'),
      dateFrom: z.string().optional().describe("Fecha ISO desde la cual buscar."),
      dateTo: z.string().optional().describe("Fecha ISO hasta la cual buscar."),
      folder: z.string().optional().describe('Carpeta/label, ej. "INBOX", "SENT", "DRAFT".'),
      query: z.string().optional().describe("Texto libre adicional para la búsqueda de Gmail."),
      limit: z.number().int().positive().max(200).default(20),
    },
    handler: async ({ account, sender, dateFrom, dateTo, folder, query, limit }) => {
      try {
        const emails = await gmailClientManager.searchEmails(account, {
          sender,
          dateFrom,
          dateTo,
          folder,
          query,
          limit,
        });
        return ok(emails);
      } catch (err) {
        return fail("search_emails", err);
      }
    },
  }),

  tool({
    name: "draft_response",
    description: "Crea un borrador de respuesta a un email existente.",
    inputSchema: {
      account: accountField,
      messageId: z.string().describe("ID del mensaje al cual responder."),
      body: z.string().describe("Cuerpo de la respuesta."),
    },
    handler: async ({ account, messageId, body }) => {
      try {
        const original = await gmailClientManager.readEmail(account, messageId);
        const subject = original.subject.toLowerCase().startsWith("re:")
          ? original.subject
          : `Re: ${original.subject}`;
        const draftId = await gmailClientManager.draftEmail(account, original.sender, subject, body);
        return ok({ draftId, to: original.sender, subject, preview: body.slice(0, 200) });
      } catch (err) {
        return fail("draft_response", err);
      }
    },
  }),

  tool({
    name: "send_email",
    description: "Envía un email desde una cuenta. Si replyTo se indica, lo envía como respuesta hilada.",
    inputSchema: {
      account: accountField,
      to: z.string().describe("Destinatario."),
      subject: z.string(),
      body: z.string(),
      replyTo: z.string().optional().describe("messageId del email al que se responde, si aplica."),
    },
    handler: async ({ account, to, subject, body, replyTo }) => {
      try {
        const messageId = await gmailClientManager.sendEmail(account, to, subject, body, replyTo);
        return ok({ messageId, to, subject, sent: true });
      } catch (err) {
        return fail("send_email", err);
      }
    },
  }),

  tool({
    name: "move_to_folder",
    description: "Mueve uno o más emails a un label/carpeta (saliendo de INBOX). Requiere revisar messageIds antes.",
    inputSchema: {
      account: accountField,
      messageIds: z.array(z.string()).min(1).describe("IDs de los mensajes a mover."),
      label: z.string().describe('Label destino, ej. "Archive", "TerraCore".'),
    },
    handler: async ({ account, messageIds, label }) => {
      console.error(
        `gmail-multi-mcp: move_to_folder va a mover ${messageIds.length} mensaje(s) en "${account}" al label "${label}": ${messageIds.join(", ")}`
      );
      try {
        let moved = 0;
        for (const messageId of messageIds) {
          await gmailClientManager.moveEmail(account, messageId, label);
          moved++;
        }
        return ok({ moved, label });
      } catch (err) {
        return fail("move_to_folder", err);
      }
    },
  }),

  tool({
    name: "apply_labels",
    description: "Aplica una o más etiquetas a uno o más emails.",
    inputSchema: {
      account: accountField,
      messageIds: z.array(z.string()).min(1),
      labels: z.array(z.string()).min(1),
    },
    handler: async ({ account, messageIds, labels }) => {
      try {
        let labeled = 0;
        for (const messageId of messageIds) {
          await gmailClientManager.labelEmail(account, messageId, labels);
          labeled++;
        }
        return ok({ labeled, labels });
      } catch (err) {
        return fail("apply_labels", err);
      }
    },
  }),

  tool({
    name: "delete_emails",
    description:
      "Elimina uno o más emails (a la papelera por defecto, o permanentemente si se indica). Confirma la lista de IDs antes de invocar esta tool.",
    inputSchema: {
      account: accountField,
      messageIds: z.array(z.string()).min(1),
      permanent: z.boolean().default(false).describe("true = borrado permanente, false = mover a papelera."),
    },
    handler: async ({ account, messageIds, permanent }) => {
      console.error(
        `gmail-multi-mcp: delete_emails va a ${permanent ? "BORRAR PERMANENTEMENTE" : "mover a papelera"} ${messageIds.length} mensaje(s) en "${account}": ${messageIds.join(", ")}`
      );
      try {
        let deleted = 0;
        for (const messageId of messageIds) {
          await gmailClientManager.deleteEmail(account, messageId, permanent);
          deleted++;
        }
        return ok({ deleted, permanent });
      } catch (err) {
        return fail("delete_emails", err);
      }
    },
  }),

  tool({
    name: "summarize_daily",
    description: "Genera un resumen del inbox de una cuenta, o de todas las cuentas si no se especifica.",
    inputSchema: {
      account: z.string().optional().describe("Cuenta a resumir; si se omite, resume todas las cuentas."),
      daysBack: z.number().int().positive().default(1),
    },
    handler: async ({ account, daysBack }) => {
      try {
        if (account) {
          return ok(await gmailClientManager.summarizeInbox(account, daysBack));
        }
        const summaries = await gmailClientManager.summarizeAllAccounts(daysBack);
        return ok(Object.fromEntries(summaries));
      } catch (err) {
        return fail("summarize_daily", err);
      }
    },
  }),

  tool({
    name: "auto_archive",
    description: "Archiva emails viejos del inbox (sin interacción reciente) de una cuenta o de todas.",
    inputSchema: {
      account: z.string().optional().describe("Cuenta a archivar; si se omite, aplica a todas las cuentas."),
      daysThreshold: z.number().int().positive().default(7),
    },
    handler: async ({ account, daysThreshold }) => {
      try {
        const accounts = account ? [account] : CONFIG.accounts.map((a) => a.name);
        const results = [];
        for (const acc of accounts) {
          const archived = await gmailClientManager.archiveOldEmails(acc, daysThreshold);
          results.push({
            account: acc,
            archived,
            criteria: `Sin interacción en ${daysThreshold} días, inbox clean`,
          });
        }
        return ok(account ? results[0] : results);
      } catch (err) {
        return fail("auto_archive", err);
      }
    },
  }),
];
