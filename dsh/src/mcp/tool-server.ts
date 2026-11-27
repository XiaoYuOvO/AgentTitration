import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Static, TSchema, TObject } from "@sinclair/typebox";
import { createValidator } from "../../../contracts/src/validation.js";
import { clientError, type Connect } from "../service-client.js";
import { DshClientCode as McpAdapterCode } from "../service-client-error.js";
import { connectionMessages, connectionRemedy } from "../connection-remedy.js";

export function text(value: object, isError = false): CallToolResult {
  if (isError) {
    const error = "error" in value && value.error && typeof value.error === "object" ? value.error : value;
    const key = "code" in error && connectionRemedy(error.code);
    if (key) value = { ...value, remedy: connectionMessages.zh[key] };
  }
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
export type ToolTable = Readonly<Record<string, ToolHandler<TSchema & Pick<TObject, "type">>>>;
export class Disclosure {
  private readonly visible: Set<string>;
  private generation = 0;
  private acknowledged = 0;
  private readonly updates = new EventTarget();
  notify: () => Promise<void> = async () => {};
  confirm: () => Promise<unknown> = async () => {};
  constructor(initial: readonly string[]) { this.visible = new Set(initial); }
  has(name: string) { return this.visible.has(name); }
  listed() {
    const generation = this.generation;
    setImmediate(() => {
      this.acknowledged = Math.max(this.acknowledged, generation);
      this.updates.dispatchEvent(new Event("listed"));
    });
  }
  private waitForList(generation: number) {
    if (this.acknowledged >= generation) return Promise.resolve(true);
    return new Promise<boolean>(resolve => {
      const done = (ok: boolean) => {
        this.updates.removeEventListener("listed", onList);
        clearTimeout(timeout);
        resolve(ok);
      };
      const onList = () => { if (this.acknowledged >= generation) done(true); };
      const timeout = setTimeout(() => done(false), 5000);
      this.updates.addEventListener("listed", onList);
    });
  }
  async reveal(names: readonly string[]) {
    if (names.some(name => !this.visible.has(name))) {
      for (const name of names) this.visible.add(name);
      this.generation++;
    }
    const generation = this.generation;
    if (this.acknowledged >= generation) return true;
    await this.notify();
    if (!await this.waitForList(generation)) return false;
    await this.confirm();
    return true;
  }
}
export function registerTools(handlers: ToolTable, disclosure?: Disclosure) {
  const tools = Object.values(handlers).map(handler => ({
    name: handler.name, description: handler.description, inputSchema: modelInputSchema(handler.schema),
  }));
  const closed = new AbortController();
  const server = new Server({ name: "agent-titration", version: "0.1.0-dev.0" }, { capabilities: { tools: disclosure ? { listChanged: true } : {} } });
  if (disclosure) {
    disclosure.notify = () => server.sendToolListChanged();
    disclosure.confirm = () => server.ping();
  }
  server.onclose = () => { closed.abort(); };
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const list = disclosure ? tools.filter(tool => disclosure.has(tool.name)) : tools;
    disclosure?.listed();
    return { tools: list };
  });
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const name = request.params.name;
    if (!Object.hasOwn(handlers, name) || (disclosure && !disclosure.has(name))) return text({ error: { code: McpAdapterCode.UnknownTool } }, true);
    const handler = handlers[name]!;
    try { return await handler.call(request.params.arguments ?? {}, AbortSignal.any([extra.signal, closed.signal])); }
    catch (error) { return text(clientError(error, null), true); }
  });
  return server;
}
