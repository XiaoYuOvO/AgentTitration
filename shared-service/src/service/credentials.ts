import { ApiErrorCode } from "../../../contracts/src/runtime.js";
export enum CredentialLoadErrorCode {
  CredentialsUnavailable = "CREDENTIALS_UNAVAILABLE",
  InvalidCredentials = "INVALID_CREDENTIALS",
}
export enum AuthenticationStatus {
  Authenticated = "authenticated",
  Rejected = "rejected",
}
import { ClientPurpose, Uuid } from "../../../contracts/src/common.js";
import { CredentialStatus } from "../../../contracts/src/runtime.js";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { readFile } from "node:fs/promises";
import { CredentialsSchema } from "../../../contracts/src/runtime.js";
import { createValidator } from "../../../contracts/src/validation.js";
import type { ApiError, Credentials, Principal } from "../../../contracts/src/runtime.js";

const validateCredentials = createValidator(CredentialsSchema);
const validateSessionId = createValidator(Uuid);
const purposes: readonly ClientPurpose[] = [ClientPurpose.Vision, ClientPurpose.Mcp, ClientPurpose.Management];
const error = (code: ApiErrorCode, message: string): ApiError => ({ code, message, details: null });
const digest = (token: string): Buffer => createHash("sha256").update(token).digest();

import { ServiceCapability as Capability } from "../../../contracts/src/service-requests.js";
export { ServiceCapability as Capability } from "../../../contracts/src/service-requests.js";
export type NativeAccess = Readonly<{ mcp_native_enabled: boolean; vision_native_allowed: boolean }>;
export type AuthenticationResult = Readonly<{ status: AuthenticationStatus.Authenticated; principal: Principal }>
  | Readonly<{ status: AuthenticationStatus.Rejected; error: ApiError }>;

abstract class CapabilityPolicy {
  abstract allows(principal: Principal, native?: NativeAccess): boolean;
}
const managesTasks = (principal: Principal): boolean => principal.purpose === ClientPurpose.Mcp || principal.purpose === ClientPurpose.Management;
class ServiceReadPolicy extends CapabilityPolicy {
  override allows(): boolean { return true; }
}
class VisionContextReadPolicy extends CapabilityPolicy {
  override allows(): boolean { return true; }
}
class VisionBusinessPolicy extends CapabilityPolicy {
  override allows(principal: Principal): boolean { return principal.purpose === ClientPurpose.Vision; }
}
class NativeCommandPolicy extends CapabilityPolicy {
  override allows(principal: Principal, native?: NativeAccess): boolean {
    return (principal.purpose === ClientPurpose.Mcp && native?.mcp_native_enabled === true)
      || (principal.purpose === ClientPurpose.Vision && native?.vision_native_allowed === true);
  }
}
class ConfigManagePolicy extends CapabilityPolicy {
  override allows(principal: Principal): boolean { return principal.purpose === ClientPurpose.Management; }
}
class CredentialsManagePolicy extends CapabilityPolicy {
  override allows(principal: Principal): boolean { return principal.purpose === ClientPurpose.Management; }
}
class ServiceShutdownPolicy extends CapabilityPolicy {
  override allows(principal: Principal): boolean { return principal.purpose === ClientPurpose.Management; }
}
class TaskReadPolicy extends CapabilityPolicy {
  override allows(principal: Principal): boolean { return managesTasks(principal); }
}
class TaskManagePolicy extends CapabilityPolicy {
  override allows(principal: Principal): boolean { return managesTasks(principal); }
}
class DataEditPolicy extends CapabilityPolicy {
  override allows(principal: Principal): boolean { return managesTasks(principal); }
}
class ConfigReadPolicy extends CapabilityPolicy {
  override allows(principal: Principal): boolean { return managesTasks(principal); }
}
class ReconciliationSubmitPolicy extends CapabilityPolicy {
  override allows(principal: Principal): boolean { return managesTasks(principal); }
}
const capabilityPolicies: Readonly<Record<Capability, CapabilityPolicy>> = Object.freeze({
  [Capability.ServiceRead]: new ServiceReadPolicy(),
  [Capability.VisionContextRead]: new VisionContextReadPolicy(),
  [Capability.VisionBusiness]: new VisionBusinessPolicy(),
  [Capability.NativeCommand]: new NativeCommandPolicy(),
  [Capability.ConfigManage]: new ConfigManagePolicy(),
  [Capability.CredentialsManage]: new CredentialsManagePolicy(),
  [Capability.ServiceShutdown]: new ServiceShutdownPolicy(),
  [Capability.TaskRead]: new TaskReadPolicy(),
  [Capability.TaskManage]: new TaskManagePolicy(),
  [Capability.DataEdit]: new DataEditPolicy(),
  [Capability.ConfigRead]: new ConfigReadPolicy(),
  [Capability.ReconciliationSubmit]: new ReconciliationSubmitPolicy(),
});

export class CredentialLoadError extends Error {
  constructor(readonly code: CredentialLoadErrorCode) {
    super(code === CredentialLoadErrorCode.CredentialsUnavailable ? "凭据文件不可读。" : "凭据格式、用途唯一性或版本无效。");
    this.name = "CredentialLoadError";
  }
}

export class CredentialAuthority {
  #credentials!: Credentials;
  readonly #listeners = new Set<() => void>();

  constructor(credentials: unknown) {
    this.replace(credentials);
  }

  static async fromFile(path: string): Promise<CredentialAuthority> {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch {
      throw new CredentialLoadError(CredentialLoadErrorCode.CredentialsUnavailable);
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw new CredentialLoadError(CredentialLoadErrorCode.InvalidCredentials);
    }
    return new CredentialAuthority(value);
  }

  replace(credentials: unknown): void {
    const validated = validateCredentials(credentials);
    if (!validated.valid) throw new CredentialLoadError(CredentialLoadErrorCode.InvalidCredentials);
    const active = purposes.map((purpose) => validated.value.entries[purpose])
      .filter((entry) => entry.status === CredentialStatus.Active).map((entry) => entry.token);
    if (new Set(active).size !== active.length) throw new CredentialLoadError(CredentialLoadErrorCode.InvalidCredentials);
    for (const purpose of purposes) {
      const previous = this.#credentials?.entries[purpose];
      const next = validated.value.entries[purpose];
      if (previous !== undefined && (next.credential_version < previous.credential_version
        || (next.credential_version === previous.credential_version
          && (next.token !== previous.token || next.status !== previous.status)))) {
        throw new CredentialLoadError(CredentialLoadErrorCode.InvalidCredentials);
      }
    }
    this.#publish(structuredClone(validated.value));
  }

  version(purpose: ClientPurpose): number { return this.#credentials.entries[purpose].credential_version; }
  matches(value: unknown): value is Credentials { return isDeepStrictEqual(this.#credentials, value); }
  suspend(purpose: ClientPurpose): void {
    const entry = this.#credentials.entries[purpose];
    this.#publish({ ...this.#credentials, entries: { ...this.#credentials.entries,
      [purpose]: { ...entry, token: null, status: CredentialStatus.Revoked } } });
  }
  #publish(credentials: Credentials): void {
    this.#credentials = credentials;
    for (const notify of this.#listeners) notify();
  }

  onCredentialsChanged(notify: () => void): () => void {
    this.#listeners.add(notify);
    return () => { this.#listeners.delete(notify); };
  }

  authenticate(authorization: string | undefined, sessionId?: string): AuthenticationResult {
    if (authorization === undefined) return { status: AuthenticationStatus.Rejected, error: error(ApiErrorCode.AuthRequired, "需要用途凭据。") };
    const match = /^Bearer ([A-Za-z0-9_-]{43,256})/i.exec(authorization);
    const bearer = match?.[0] === authorization ? match[1] : undefined;
    if (bearer === undefined) return { status: AuthenticationStatus.Rejected, error: error(ApiErrorCode.AuthInvalid, "用途凭据无效。") };
    const matched = this.#matchCredential(bearer);
    if (matched === null) return { status: AuthenticationStatus.Rejected, error: error(ApiErrorCode.AuthInvalid, "用途凭据无效。") };
    if (sessionId !== undefined && !validateSessionId(sessionId).valid) {
      return { status: AuthenticationStatus.Rejected, error: error(ApiErrorCode.InvalidRequest, "会话标识无效。") };
    }
    return { status: AuthenticationStatus.Authenticated,
      principal: Object.freeze({ ...matched, session_id: sessionId?.toLowerCase() ?? randomUUID() }) };
  }

  #matchCredential(bearer: string): Pick<Principal, "purpose" | "credential_version"> | null {
    const candidate = digest(bearer);
    let matched: Pick<Principal, "purpose" | "credential_version"> | null = null;
    for (const purpose of purposes) {
      const entry = this.#credentials.entries[purpose];
      if (entry.status === CredentialStatus.Active && timingSafeEqual(candidate, digest(entry.token))) {
        matched = { purpose, credential_version: entry.credential_version };
      }
    }
    return matched;
  }

  purposeCanSubmit(purpose: ClientPurpose): boolean {
    return this.#credentials.entries[purpose].status === CredentialStatus.Active && purpose !== ClientPurpose.Vision;
  }

  validateCurrentIdentity(principal: Principal): ApiError | null {
    const entry = this.#credentials.entries[principal.purpose];
    return entry?.status === CredentialStatus.Active && entry.credential_version === principal.credential_version
      ? null : error(ApiErrorCode.AuthInvalid, "用途凭据已失效。");
  }

  authorize(principal: Principal, capability: Capability, native?: NativeAccess): ApiError | null {
    const invalid = this.validateCurrentIdentity(principal);
    if (invalid !== null) return invalid;
    return capabilityPolicies[capability].allows(principal, native)
      ? null : error(ApiErrorCode.PermissionDenied, "当前用途没有此操作权限。");
  }
}
