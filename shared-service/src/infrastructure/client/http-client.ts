import { request as httpRequest } from "node:http";
import type { Static, TObject } from "@sinclair/typebox";
import { Purpose, Uuid } from "../../../../contracts/src/common.js";
import { CredentialEntrySchema, DiscoverySchema, RuntimeIdentitySchema } from "../../../../contracts/src/runtime.js";
import type { ClientPurpose, Discovery, JsonObject, RuntimeDirectoryIdentity } from "../../../../contracts/src/runtime.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { readDiscovery, sameDirectory } from "./discovery.js";
import type { DiscoveryFailureCode } from "./discovery.js";

const validateUuid = createValidator(Uuid);
const validatePurpose = createValidator(Purpose);
const validateToken = createValidator(CredentialEntrySchema.anyOf[0].properties.token);
const validateDiscovery = createValidator(DiscoverySchema);
const validateIdentity = createValidator(RuntimeIdentitySchema);

export type ClientFailureCode = DiscoveryFailureCode | "DISCOVERY_CHANGED" | "INSTANCE_MISMATCH" | "REQUEST_ID_MISMATCH"
  | "INVALID_RESPONSE" | "RESPONSE_TOO_LARGE" | "REQUEST_TOO_LARGE" | "TRANSPORT_ERROR" | "SERVICE_REJECTED";

type Correlation = Readonly<{
  purpose: ClientPurpose;
  session_id: string;
  service_instance_id: string;
  request_id: string | null;
}>;
export type ClientResult<T> =
  | { kind: "response"; status: number; value: T; correlation: Correlation }
  | { kind: "failure"; code: ClientFailureCode; status: number | null; correlation: Correlation; write_outcome: "not_sent" | "uncertain" | null };

type ClientOptions<S extends TObject> = Readonly<{
  runtime_directory: string;
  discovery: Discovery;
  expected_identity: RuntimeDirectoryIdentity;
  credential: Readonly<{ purpose: ClientPurpose; token: string }>;
  session_id: string;
  service_schema: S;
  read_service_identity: (value: Static<S>) => RuntimeDirectoryIdentity;
  max_response_bytes?: number;
  max_wait_timeout_ms?: number;
}>;

type RequestOptions<S extends TObject> = Readonly<{
  path: string;
  response_schema: S;
  timeout_ms: number;
}> & (
  | { method: "GET"; body?: never; request_id?: never }
  | { method: "POST"; body: JsonObject; request_id?: string }
);

class TransportFailure extends Error {
  constructor(readonly code: ClientFailureCode) {
    super(code);
  }
}

function requireClosed(schema: TObject): void {
  if (schema.additionalProperties !== false) throw new TypeError("响应 Schema 必须关闭额外字段。");
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export class AuthenticatedHttpClient<S extends TObject> {
  private readonly options: ClientOptions<S>;
  private readonly validateService;
  private readonly maxBytes: number;
  private readonly maxWait: number;

  constructor(options: ClientOptions<S>) {
    requireClosed(options.service_schema);
    if (!validateDiscovery(options.discovery).valid || !validateIdentity(options.expected_identity).valid) {
      throw new TypeError("发现信息或预期目录身份无效。");
    }
    if (!sameDirectory(options.discovery.runtime_identity, options.expected_identity)) throw new TypeError("发现信息的目录身份不匹配。");
    if (!validatePurpose(options.credential.purpose).valid || !validateToken(options.credential.token).valid) {
      throw new TypeError("必须提供有效的用途与用途令牌。");
    }
    if (!validateUuid(options.session_id).valid) throw new TypeError("会话标识必须为 UUID。");
    this.maxBytes = options.max_response_bytes ?? 1024 * 1024;
    this.maxWait = options.max_wait_timeout_ms ?? 120_000;
    if (!Number.isSafeInteger(this.maxBytes) || this.maxBytes < 1 || this.maxBytes > 1024 * 1024
      || !Number.isSafeInteger(this.maxWait) || this.maxWait < 1 || this.maxWait > 2_147_483_647) {
      throw new RangeError("客户端资源上限无效。");
    }
    this.options = {
      ...options,
      discovery: structuredClone(options.discovery),
      expected_identity: { ...options.expected_identity },
      credential: { ...options.credential },
    };
    this.validateService = createValidator(options.service_schema);
  }

  async request<R extends TObject>(options: RequestOptions<R>): Promise<ClientResult<Static<R>>> {
    requireClosed(options.response_schema);
    if (!Number.isSafeInteger(options.timeout_ms) || options.timeout_ms < 1 || options.timeout_ms > this.maxWait) {
      throw new RangeError("请求期限必须为配置上限内的正整数毫秒。");
    }
    const requestId = options.request_id ?? null;
    if (requestId !== null && !validateUuid(requestId).valid) throw new TypeError("请求标识必须为 UUID。");
    if (options.method === "POST" && requestId === null && options.path !== "/plans/preview") {
      throw new TypeError("业务写请求必须提供原请求标识。");
    }
    if (options.path === "/plans/preview" && requestId !== null) throw new TypeError("预览不登记写请求。");
    if (options.method === "POST" && (Object.hasOwn(options.body, "request_id") || Object.hasOwn(options.body, "service_instance_id"))) {
      throw new TypeError("业务字段不得覆盖请求标识或绑定实例。");
    }
    const url = this.url(options.path);
    const validateResponse = createValidator(options.response_schema);
    const body = options.method === "GET" ? undefined : JSON.stringify(requestId === null ? options.body : {
      ...options.body, request_id: requestId, service_instance_id: this.options.discovery.service_instance_id,
    });
    const correlation: Correlation = {
      purpose: this.options.credential.purpose,
      session_id: this.options.session_id,
      service_instance_id: this.options.discovery.service_instance_id,
      request_id: requestId,
    };
    const controller = new AbortController();
    let sent = false;
    const failure = (code: ClientFailureCode, status: number | null = null): ClientResult<never> => ({
      kind: "failure", code, status, correlation,
      write_outcome: requestId === null ? null : sent ? "uncertain" : "not_sent",
    });
    const execute = async (): Promise<ClientResult<Static<R>>> => {
      try {
        if (body !== undefined && Buffer.byteLength(body) > this.maxBytes) return failure("REQUEST_TOO_LARGE");
        const current = await readDiscovery({
          runtime_directory: this.options.runtime_directory,
          expected_identity: this.options.expected_identity,
          signal: controller.signal,
        });
        if (!current.ok) return failure(current.code);
        const original = this.options.discovery;
        if (current.discovery.service_instance_id !== original.service_instance_id || current.discovery.port !== original.port) {
          return failure("DISCOVERY_CHANGED");
        }
        const service = await this.exchange(this.url("/service"), "GET", undefined, controller.signal);
        if (service.status !== 200) return failure("SERVICE_REJECTED", service.status);
        const validatedService = this.validateService(service.value);
        if (!validatedService.valid) return failure("INVALID_RESPONSE", service.status);
        if (record(service.value)?.["service_instance_id"] !== original.service_instance_id) return failure("INSTANCE_MISMATCH", service.status);
        const identity = this.options.read_service_identity(validatedService.value);
        if (!validateIdentity(identity).valid) return failure("INVALID_RESPONSE", service.status);
        if (!sameDirectory(identity, this.options.expected_identity)) return failure("DIRECTORY_MISMATCH", service.status);
        controller.signal.throwIfAborted();
        const response = await this.exchange(url, options.method, body, controller.signal, () => { sent = true; });
        const validated = validateResponse(response.value);
        if (!validated.valid) return failure("INVALID_RESPONSE", response.status);
        const envelope = record(response.value);
        if (envelope?.["service_instance_id"] !== original.service_instance_id) return failure("INSTANCE_MISMATCH", response.status);
        if (requestId !== null && envelope["request_id"] !== requestId.toLowerCase()) return failure("REQUEST_ID_MISMATCH", response.status);
        return { kind: "response", status: response.status, value: validated.value, correlation };
      } catch (error) {
        return failure(controller.signal.aborted ? "TIMEOUT" : error instanceof TransportFailure ? error.code : "INVALID_RESPONSE");
      }
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<ClientResult<never>>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(failure("TIMEOUT"));
      }, options.timeout_ms);
    });
    try {
      return await Promise.race([execute(), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  private url(path: string): URL {
    if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\") || path.includes("#")) throw new TypeError("接口路径无效。");
    const url = new URL(`/v1${path}`, `http://127.0.0.1:${this.options.discovery.port}`);
    if (!url.pathname.startsWith("/v1/")) throw new TypeError("接口路径必须位于 /v1 下。");
    return url;
  }

  private exchange(url: URL, method: string, body: string | undefined, signal: AbortSignal, onSend?: () => void): Promise<{ status: number; value: unknown }> {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const request = httpRequest(url, {
        method, signal, agent: false,
        headers: {
          authorization: `Bearer ${this.options.credential.token}`,
          "X-AT-Session-Id": this.options.session_id,
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(body) }),
        },
      }, (response) => {
        const chunks: Buffer[] = [];
        let length = 0;
        response.on("data", (chunk: Buffer) => {
          length += chunk.length;
          if (length > this.maxBytes) {
            reject(new TransportFailure("RESPONSE_TOO_LARGE"));
            response.destroy();
            return;
          }
          chunks.push(chunk);
        });
        response.on("error", () => reject(new TransportFailure("TRANSPORT_ERROR")));
        response.on("end", () => {
          try {
            const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
            resolve({ status: response.statusCode ?? 0, value });
          } catch {
            reject(new TransportFailure("INVALID_RESPONSE"));
          }
        });
      });
      request.on("error", () => reject(new TransportFailure("TRANSPORT_ERROR")));
      onSend?.();
      request.end(body);
    });
  }
}
