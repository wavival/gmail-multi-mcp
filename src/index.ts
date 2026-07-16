#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { TOOLS } from "./tools";

async function main() {
  const server = new McpServer({ name: "gmail-multi-mcp", version: "0.1.0" });

  for (const tool of TOOLS) {
    server.tool(tool.name, tool.description, tool.inputSchema, tool.handler as any);
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("gmail-multi-mcp: Server started on stdio");

  const shutdown = async (signal: string) => {
    console.error(`gmail-multi-mcp: recibida señal ${signal}, cerrando...`);
    await server.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("gmail-multi-mcp: error fatal en el arranque:", err);
  process.exit(1);
});
