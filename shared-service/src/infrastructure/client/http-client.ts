export enum HttpMethod {
  Get = "GET",
  Post = "POST",
}
export enum ClientWriteOutcome {
  NotSent = "not_sent",
  Uncertain = "uncertain",
}
export enum ClientResultKind {
  Response = "response",
  Failure = "failure",
}
import { request as httpRequest } from "node:http";
import type { Static, TObject } from "@sinclair/typebox";
import { Purpose, Uuid } from "../../../../contracts/src/common.js";
import { CredentialEntrySchema, DiscoverySchema, RuntimeIdentitySchema } from "../../../../contracts/src/runtime.js";
import type { ClientPurpose, Discovery, JsonObject, RuntimeDirectoryIdentity } from "../../../../contracts/src/runtime.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { readDiscovery, sameDirectory } from "./discovery.js";
import { DiscoveryFailureCode } from "./discovery.js";
import { decodeUtf8Json } from "./utf8-json.js";

const validateUuid = createValidator(Uuid);
const validatePurpose = createValidator(Purpose);
const validateToken = createValidator(CredentialEntrySchema.anyOf[0].properties.token);
const validateDiscovery = createValidator(DiscoverySchema);
const validateIdentity = createValidator(RuntimeIdentitySchema);
const previewPaths: ReadonlySet<string> = new Set(["/plans/preview", "/vision/projects/preview"]);

export enum ClientFailureCode {
  DiscoveryUnavailable = "DISCOVERY_UNAVAILABLE",
  DiscoveryInvalid = "DISCOVERY_INVALID",
  DiscoveryTooLarge = "DISCOVERY_TOO_LARGE",
  DirectoryMismatch = "DIRECTORY_MISMATCH",
  Timeout = "TIMEOUT",
  DiscoveryChanged = "DISCOVERY_CHANGED",
  InstanceMismatch = "INSTANCE_MISMATCH",
  RequestIdMismatch = "REQUEST_ID_MISMATCH",
  InvalidResponse = "INVALID_RESPONSE",
  ResponseTooLarge = "RESPONSE_TOO_LARGE",
  RequestTooLarge = "REQUEST_TOO_LARGE",
  TransportError = "TRANSPORT_ERROR",
  ServiceRejected = "SERVICE_REJECTED",
}

const discoveryFailures: Readonly<Record<DiscoveryFailureCode, ClientFailureCode>> = Object.freeze({
  [DiscoveryFailureCode.DiscoveryUnavailable]: ClientFailureCode.DiscoveryUnavailable,
  [DiscoveryFailureCode.DiscoveryInvalid]: ClientFailureCode.DiscoveryInvalid,
  [DiscoveryFailureCode.DiscoveryTooLarge]: ClientFailureCode.DiscoveryTooLarge,
  [DiscoveryFailureCode.DirectoryMismatch]: ClientFailureCode.DirectoryMismatch,
  [DiscoveryFailureCode.Timeout]: ClientFailureCode.Timeout,
});

type Correlation = Readonly<{
  purpose: ClientPurpose;
  session_id: string;
  service_instance_id: string;
  request_id: string | null;
}>;
export type ClientResult<T> =
  | { kind: ClientResultKind.Response; status: number; value: T; correlation: Correlation }
  | { kind: ClientResultKind.Failure; code: ClientFailureCode; status: number | null; correlation: Correlation; write_outcome: ClientWriteOutcome | null };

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
  | { method: HttpMethod.Get; body?: never; request_id?: never }
  | { method: HttpMethod.Post; body: JsonObject; request_id?: string }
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
    const preview = previewPaths.has(options.path);
    if (options.method === HttpMethod.Post && requestId === null && !preview) {
      throw new TypeError("业务写请求必须提供原请求标识。");
    }
    if (preview && requestId !== null) throw new TypeError("预览不登记写请求。");
    if (options.method === HttpMethod.Post && (Object.hasOwn(options.body, "request_id") || Object.hasOwn(options.body, "service_instance_id"))) {
      throw new TypeError("业务字段不得覆盖请求标识或绑定实例。");
    }
    const url = this.url(options.path);
    const validateResponse = createValidator(options.response_schema);
    const body = options.method === HttpMethod.Get ? undefined : JSON.stringify(requestId === null ? options.body : {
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
      kind: ClientResultKind.Failure, code, status, correlation,
      write_outcome: requestId === null ? null : sent ? ClientWriteOutcome.Uncertain : ClientWriteOutcome.NotSent,
    });
    const execute = async (): Promise<ClientResult<Static<R>>> => {
      try {
        if (body !== undefined && Buffer.byteLength(body) > this.maxBytes) return failure(ClientFailureCode.RequestTooLarge);
        const current = await readDiscovery({
          runtime_directory: this.options.runtime_directory,
          expected_identity: this.options.expected_identity,
          signal: controller.signal,
        });
        if (!current.ok) return failure(discoveryFailures[current.code]);
        const original = this.options.discovery;
        if (current.discovery.service_instance_id !== original.service_instance_id || current.discovery.port !== original.port) {
          return failure(ClientFailureCode.DiscoveryChanged);
        }
        const service = await this.exchange(this.url("/service"), HttpMethod.Get, undefined, controller.signal);
        if (service.status !== 200) return failure(ClientFailureCode.ServiceRejected, service.status);
        const validatedService = this.validateService(service.value);
        if (!validatedService.valid) return failure(ClientFailureCode.InvalidResponse, service.status);
        if (record(service.value)?.["service_instance_id"] !== original.service_instance_id) return failure(ClientFailureCode.InstanceMismatch, service.status);
        const identity = this.options.read_service_identity(validatedService.value);
        if (!validateIdentity(identity).valid) return failure(ClientFailureCode.InvalidResponse, service.status);
        if (!sameDirectory(identity, this.options.expected_identity)) return failure(ClientFailureCode.DirectoryMismatch, service.status);
        controller.signal.throwIfAborted();
        const response = await this.exchange(url, options.method, body, controller.signal, () => { sent = true; });
        const validated = validateResponse(response.value);
        if (!validated.valid) return failure(ClientFailureCode.InvalidResponse, response.status);
        const envelope = record(response.value);
        if (envelope?.["service_instance_id"] !== original.service_instance_id) return failure(ClientFailureCode.InstanceMismatch, response.status);
        if (requestId !== null && envelope["request_id"] !== requestId.toLowerCase()) return failure(ClientFailureCode.RequestIdMismatch, response.status);
        return { kind: ClientResultKind.Response, status: response.status, value: validated.value, correlation };
      } catch (error) {
        return failure(controller.signal.aborted ? ClientFailureCode.Timeout : error instanceof TransportFailure ? error.code : ClientFailureCode.InvalidResponse);
      }
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<ClientResult<never>>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(failure(ClientFailureCode.Timeout));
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
            reject(new TransportFailure(ClientFailureCode.ResponseTooLarge));
            response.destroy();
            return;
          }
          chunks.push(chunk);
        });
        response.on("error", () => reject(new TransportFailure(ClientFailureCode.TransportError)));
        response.on("end", () => {
          try {
            const value: unknown = decodeUtf8Json(Buffer.concat(chunks));
            resolve({ status: response.statusCode ?? 0, value });
          } catch {
            reject(new TransportFailure(ClientFailureCode.InvalidResponse));
          }
        });
      });
      request.on("error", () => reject(new TransportFailure(ClientFailureCode.TransportError)));
      onSend?.();
      request.end(body);
    });
  }
}
