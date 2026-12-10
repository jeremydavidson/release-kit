#!/usr/bin/env node
/**
 * stdio MCP entry. Do not write to stdout except JSON-RPC (use stderr for logs).
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"

import { createReleaseKitMcpServer } from "./mcp/server.js"

async function main(): Promise<void> {
  const server = createReleaseKitMcpServer()
  const transport = new StdioServerTransport()
  await server.connect(transport)
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})

export { createReleaseKitMcpServer } from "./mcp/server.js"
export {
  handleGetReleaseStatus,
  handleInitGuide,
  handleInspectProject,
  handleSuggestConfig,
  handleValidateConfig,
  handleWriteConfig,
} from "./mcp/handlers.js"
