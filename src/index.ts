#!/usr/bin/env node
/** Entrée du serveur MCP demucs — transport stdio (stdout réservé au protocole). */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { buildServer } from "./server.js";

async function main(): Promise<void> {
  const server = buildServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("demucs-mcp prêt");
}
main().catch((e: unknown) => { console.error("demucs-mcp fatal:", e); process.exit(1); });
