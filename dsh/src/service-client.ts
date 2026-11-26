import { randomUUID } from "node:crypto";
import { ClientPurpose } from "../../contracts/src/common.js";
import type { JsonObject } from "../../contracts/src/runtime.js";
import { ApiWriteResponseSchema } from "../../contracts/src/service-http.js";
import { ClientResultKind, HttpMethod, type ClientResult } from "../../shared-service/src/infrastructure/client/http-client.js";
import { createLocalServiceClient, LocalServiceClientError } from "../../shared-service/src/infrastructure/client/local-service-client.js";
import { DshClientCode, DshClientError } from "./service-client-error.js";

export type ServiceConnection = Pick<Awaited<ReturnType<typeof createLocalServiceClient>>, "client" | "service_instance_id">;
export type Connect = () => Promise<ServiceConnection>;
export type WriteIdentity = { service_instance_id: string; request_id?: string };
export type OperationResult<T> = { ok: boolean; value: T };

export function connectMcp(runtime: string) {
  return createLocalServiceClient(runtime, ClientPurpose.Mcp);
}
export function connectManagement(runtime: string) {
  return createLocalServiceClient(runtime, ClientPurpose.Management);
}

export function clientError(error: unknown, request_id: string | null) {
  const code = error instanceof DshClientError || error instanceof LocalServiceClientError ? error.code : DshClientCode.ClientError;
  return { error: { code }, request_id };
}

export function httpResult<T extends ClientResult<unknown>>(value: T): OperationResult<T> {
  return { ok: value.kind === ClientResultKind.Response && value.status < 400, value };
}

export async function withService<T extends OperationResult<object>>(connect: Connect, request_id: string | null, run: (connection: ServiceConnection) => Promise<T>,
    expected?: string, signal?: AbortSignal) {
  try {
    const connection = await connect();
    if (expected !== undefined && expected.toLowerCase() !== connection.service_instance_id.toLowerCase()) throw new DshClientError(DshClientCode.InstanceMismatch);
    if (signal?.aborted) throw new DshClientError(DshClientCode.Cancelled);
    return await run(connection);
  } catch (error) {
    return { ok: false, value: clientError(error, request_id) };
  }
}

export function confirmedPost(connect: Connect, path: string, body: JsonObject, input: WriteIdentity, signal?: AbortSignal, timeout_ms = 10000) {
  const request_id = (input.request_id ?? randomUUID()).toLowerCase();
  return withService(connect, request_id, async ({ client }) => httpResult({ ...await client.request({
    method: HttpMethod.Post, path, request_id, body, response_schema: ApiWriteResponseSchema, timeout_ms,
  }), request_id }), input.service_instance_id, signal);
}
