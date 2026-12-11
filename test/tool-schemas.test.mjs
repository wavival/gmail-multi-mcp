import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("the server publishes required inputs and defaults for list_inbox", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "gmail-mcp-test-"));
  const client = new Client({ name: "schema-test", version: "1.0.0" });

  try {
    await writeFile(join(cwd, "config.json"), JSON.stringify({
      accounts: [{ email: "test@example.com", name: "test", tokenFile: "test.json" }],
    }));
    await writeFile(join(cwd, "credentials.json"), "{}");

    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL("../dist/index.js", import.meta.url))],
      cwd,
    }));

    const { tools } = await client.listTools();
    const inbox = tools.find(({ name }) => name === "list_inbox");
    assert.ok(inbox);
    assert.deepEqual(inbox.inputSchema.required, ["account"]);
    assert.equal(inbox.inputSchema.properties.limit.default, 20);
    assert.equal(inbox.inputSchema.properties.daysBack.default, 1);
  } finally {
    await client.close();
    await rm(cwd, { recursive: true, force: true });
  }
});
