import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Static, TSchema, TObject } from "@sinclair/typebox";
import { createValidator } from "../../../contracts/src/validation.js";
import { clientError, type Connect } from "../service-client.js";
import { DshClientCode as McpAdapterCode } from "../service-client-error.js";

export function text(value: object, isError = false): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }], isError };
}
abstract class ValidatedHandler<S extends TSchema> {
  readonly validate;
  constructor(readonly schema: S, protected readonly connect: Connect) { this.validate = createValidator(schema); }
  abstract execute(input: Static<S>, signal: AbortSignal): Promise<CallToolResult>;
  async call(raw: unknown, signal: AbortSignal): Promise<CallToolResult> {
    const checked = this.validate(raw);
    if (!checked.valid) return text({ error: { code: McpAdapterCode.InvalidArguments, issues: checked.issues } }, true);
    if (signal.aborted) return text({ error: { code: McpAdapterCode.Cancelled } }, true);
    return this.execute(checked.value, signal);
  }
}
export abstract class ToolHandler<S extends TSchema & Pick<TObject, "type">> extends ValidatedHandler<S> {
  abstract readonly name: string;
  abstract readonly description: string;
}
function modelInputSchema<T extends TSchema>(schema: T): T {
  const copy = structuredClone(schema);
  function normalize(node: unknown): void {
    if (!node || typeof node !== "object") return;
    if ("items" in node && Array.isArray(node.items) && node.items.length === 1) {
      node.items = node.items[0];
      Reflect.deleteProperty(node, "additionalItems");
    }
    Object.values(node).forEach(normalize);
  }
  normalize(copy);
  return copy;
}
export function registerTools(handlers: Readonly<Record<string, ToolHandler<TSchema & Pick<TObject, "type">>>>) {
  const tools = Object.values(handlers).map(handler => ({
    name: handler.name, description: handler.description, inputSchema: modelInputSchema(handler.schema),
  }));
  const closed = new AbortController();
  const server = new Server({ name: "agent-titration", version: "0.1.0-dev.0" }, { capabilities: { tools: {} } });
  server.onclose = () => { closed.abort(); };
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const name = request.params.name;
    if (!Object.hasOwn(handlers, name)) return text({ error: { code: McpAdapterCode.UnknownTool } }, true);
    const handler = handlers[name]!;
    try { return await handler.call(request.params.arguments ?? {}, AbortSignal.any([extra.signal, closed.signal])); }
    catch (error) { return text(clientError(error, null), true); }
  });
  return server;
}
