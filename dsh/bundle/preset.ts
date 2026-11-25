import { createRequire } from "node:module";
import { isAbsolute } from "node:path";

export function mcpConfig(planning = false) {
  const runtime = process.env.AGENT_TITRATION_RUNTIME_DIRECTORY;
  if (process.versions.node.split(".")[0] !== "24") throw new Error("AgentTitration 实验工具需要 Node.js 24。");
  if (!runtime || !isAbsolute(runtime)) throw new Error("请将 AGENT_TITRATION_RUNTIME_DIRECTORY 设为实验运行目录的绝对路径。");
  const mcp = createRequire(import.meta.url).resolve("agent-titration/mcp");
  return { transport: "stdio", serverName: "at_lab", command: process.execPath, args: [mcp, "--runtime", runtime, ...(planning ? ["--experiment"] : [])],
    toolCallTimeoutMs: 150000, failOnStartupError: true } as const;
}
