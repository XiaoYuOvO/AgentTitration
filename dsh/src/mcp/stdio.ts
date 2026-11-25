#!/usr/bin/env node
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMcpServer } from "./server.js";

export async function runMcp(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const planning = argv.length === 3 && argv[2] === "--planning";
  if ((!planning && argv.length !== 2) || argv[0] !== "--runtime" || !argv[1]) throw new TypeError("用法：node stdio.js --runtime <运行目录> [--planning]");
  const server = createMcpServer(resolve(argv[1]), planning);
  const transport = new StdioServerTransport();
  const onclose = server.onclose;
  server.onclose = () => { onclose?.(); process.stdin.pause(); };
  await server.connect(transport);
  process.stdin.once("end", () => { void server.close(); });
}
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await runMcp(); }
  catch { process.stderr.write("MCP 适配器启动失败，请检查 --runtime 参数。\n"); process.exitCode = 1; }
}
