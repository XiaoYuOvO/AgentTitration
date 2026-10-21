import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { CredentialsSchema, PrincipalSchema } from "../../../contracts/src/runtime.js";
import { createValidator } from "../../../contracts/src/validation.js";
import type { ApiError, ClientPurpose, Credentials, Principal } from "../../../contracts/src/runtime.js";

const validateCredentials = createValidator(CredentialsSchema);
const validatePrincipal = createValidator(PrincipalSchema);
const purposes: readonly ClientPurpose[] = ["vision", "mcp", "management"];
const error = (code: string, message: string): ApiError => ({ code, message, details: null });
const digest = (token: string): Buffer => createHash("sha256").update(token).digest();

export type Capability = "service_read" | "vision_context_read" | "task_read" | "task_manage"
  | "data_edit" | "config_read" | "config_manage" | "credentials_manage" | "service_shutdown"
  | "reconciliation_submit" | "vision_business" | "native_command";
export type NativeAccess = Readonly<{ mcp_native_enabled: boolean; vision_native_allowed: boolean }>;
export type AuthenticationResult = Readonly<{ status: "authenticated"; principal: Principal }>
  | Readonly<{ status: "rejected"; error: ApiError }>;

export class CredentialLoadError extends Error {
  constructor(readonly code: "CREDENTIALS_UNAVAILABLE" | "INVALID_CREDENTIALS") {
    super(code === "CREDENTIALS_UNAVAILABLE" ? "凭据文件不可读。" : "凭据格式、用途唯一性或版本无效。");
    this.name = "CredentialLoadError";
  }
}

export class CredentialAuthority {
  #credentials!: Credentials;

  constructor(credentials: unknown) {
    this.replace(credentials);
  }

  static async fromFile(path: string): Promise<CredentialAuthority> {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch {
      throw new CredentialLoadError("CREDENTIALS_UNAVAILABLE");
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw new CredentialLoadError("INVALID_CREDENTIALS");
    }
    return new CredentialAuthority(value);
  }

  replace(credentials: unknown): void {
    const validated = validateCredentials(credentials);
    if (!validated.valid) throw new CredentialLoadError("INVALID_CREDENTIALS");
    const active = purposes.map((purpose) => validated.value.entries[purpose])
      .filter((entry) => entry.status === "active").map((entry) => entry.token);
    if (new Set(active).size !== active.length) throw new CredentialLoadError("INVALID_CREDENTIALS");
    for (const purpose of purposes) {
      const previous = this.#credentials?.entries[purpose];
      const next = validated.value.entries[purpose];
      if (previous !== undefined && (next.credential_version < previous.credential_version
        || (next.credential_version === previous.credential_version
          && (next.token !== previous.token || next.status !== previous.status)))) {
        throw new CredentialLoadError("INVALID_CREDENTIALS");
      }
    }
    this.#credentials = structuredClone(validated.value);
  }

  authenticate(authorization: string | undefined, sessionId: string = randomUUID()): AuthenticationResult {
    if (authorization === undefined) return { status: "rejected", error: error("AUTH_REQUIRED", "需要用途凭据。") };
    const match = /^Bearer ([A-Za-z0-9_-]{43,256})/i.exec(authorization);
    const bearer = match?.[0] === authorization ? match[1] : undefined;
    if (bearer === undefined) return { status: "rejected", error: error("AUTH_INVALID", "用途凭据无效。") };
    const candidate = digest(bearer);
    let principal: Principal | null = null;
    for (const purpose of purposes) {
      const entry = this.#credentials.entries[purpose];
      if (entry.status === "active" && timingSafeEqual(candidate, digest(entry.token))) {
        principal = { purpose, session_id: sessionId.toLowerCase(), credential_version: entry.credential_version };
      }
    }
    if (principal === null) return { status: "rejected", error: error("AUTH_INVALID", "用途凭据无效。") };
    if (!validatePrincipal(principal).valid) return { status: "rejected", error: error("INVALID_REQUEST", "会话标识无效。") };
    return { status: "authenticated", principal };
  }

  validateCurrentIdentity(principal: Principal): ApiError | null {
    if (!validatePrincipal(principal).valid) return error("AUTH_INVALID", "认证主体无效。");
    const entry = this.#credentials.entries[principal.purpose];
    return entry.status === "active" && entry.credential_version === principal.credential_version
      ? null : error("AUTH_INVALID", "用途凭据已失效。");
  }

  authorize(principal: Principal, capability: Capability, native?: NativeAccess): ApiError | null {
    const invalid = this.validateCurrentIdentity(principal);
    if (invalid !== null) return invalid;
    let allowed: boolean;
    switch (capability) {
      case "service_read": case "vision_context_read": allowed = true; break;
      case "vision_business": allowed = principal.purpose === "vision"; break;
      case "native_command":
        allowed = (principal.purpose === "mcp" && native?.mcp_native_enabled === true)
          || (principal.purpose === "vision" && native?.vision_native_allowed === true);
        break;
      case "config_manage": case "credentials_manage": case "service_shutdown":
        allowed = principal.purpose === "management";
        break;
      case "task_read": case "task_manage": case "data_edit": case "config_read": case "reconciliation_submit":
        allowed = principal.purpose === "mcp" || principal.purpose === "management";
        break;
    }
    return allowed ? null : error("PERMISSION_DENIED", "当前用途没有此操作权限。");
  }
}
