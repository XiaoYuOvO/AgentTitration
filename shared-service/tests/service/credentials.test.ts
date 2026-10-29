import { AuthenticationStatus, Capability } from "../../src/service/credentials.js";
import { CredentialStatus } from "../../../contracts/src/runtime.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Credentials, Principal } from "../../../contracts/src/runtime.js";
import { CredentialAuthority, CredentialLoadError } from "../../src/service/credentials.js";

const session = "00000000-0000-4000-8000-000000000001";
function credentials(): Credentials {
  const entry = (letter: string) => ({ token: letter.repeat(43), credential_version: 1, status: CredentialStatus.Active as const, updated_at: "2026-01-01T00:00:00Z" });
  return { schema_version: 1, entries: { vision: entry("V"), mcp: entry("M"), management: entry("A") } };
}
function authenticate(authority: CredentialAuthority, token = "M".repeat(43)): Principal {
  const result = authority.authenticate(`Bearer ${token}`, session);
  if (result.status !== AuthenticationStatus.Authenticated) throw new Error("测试凭据认证失败。");
  return result.principal;
}

describe("用途凭据", () => {
  it("严格读取凭据，并让解析和读取错误保持脱敏", async () => {
    const directory = await mkdtemp(join(tmpdir(), "at-credentials-"));
    try {
      const path = join(directory, "access.json");
      await writeFile(path, JSON.stringify(credentials()));
      expect(authenticate(await CredentialAuthority.fromFile(path)).purpose).toBe("mcp");
      await writeFile(path, JSON.stringify({ ...credentials(), extra: true }));
      await expect(CredentialAuthority.fromFile(path)).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
      await writeFile(path, `{"token":"${"X".repeat(43)}"`);
      const failure = await CredentialAuthority.fromFile(path).catch((cause: unknown) => cause);
      expect(failure).toBeInstanceOf(CredentialLoadError);
      expect(String(failure)).not.toContain("X".repeat(43));
      await expect(CredentialAuthority.fromFile(join(directory, "missing.json"))).rejects.toMatchObject({ code: "CREDENTIALS_UNAVAILABLE" });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("只按当前令牌确定用途，拒绝缺失或无效认证与会话", () => {
    const authority = new CredentialAuthority(credentials());
    expect(authenticate(authority)).toEqual({ purpose: "mcp", session_id: session, credential_version: 1 });
    expect(authority.authenticate(undefined)).toMatchObject({ status: "rejected", error: { code: "AUTH_REQUIRED" } });
    expect(authority.authenticate("Bearer invalid")).toMatchObject({ status: "rejected", error: { code: "AUTH_INVALID" } });
    expect(authority.authenticate(`Bearer ${"X".repeat(43)}`)).toMatchObject({ status: "rejected", error: { code: "AUTH_INVALID" } });
    expect(authority.authenticate(`Bearer ${"M".repeat(43)}`, "bad-session")).toMatchObject({ status: "rejected", error: { code: "INVALID_REQUEST" } });
    expect(JSON.stringify(authenticate(authority))).not.toContain("M".repeat(43));
  });

  it.each([
    ["LF", "\n"], ["CR", "\r"], ["CRLF", "\r\n"], ["U+2028", "\u2028"], ["U+2029", "\u2029"],
  ])("拒绝带 %s 的认证头", (_name, separator) => {
    const authority = new CredentialAuthority(credentials());
    const token = "M".repeat(43);
    for (const header of [`Bearer ${token}${separator}`, `${separator}Bearer ${token}`, `Bearer ${token.slice(0, 20)}${separator}${token.slice(20)}`]) {
      expect(authority.authenticate(header, session)).toMatchObject({ status: "rejected", error: { code: "AUTH_INVALID" } });
    }
  });

  it("立即拒绝撤销与轮换后的旧主体，保留独立凭据快照", () => {
    const original = credentials();
    const authority = new CredentialAuthority(original);
    const principal = authenticate(authority);
    original.entries.mcp.status = CredentialStatus.Revoked;
    original.entries.mcp.credential_version = 2;
    expect(authority.validateCurrentIdentity(principal)).toBeNull();
    authority.replace(original);
    expect(authority.validateCurrentIdentity(principal)?.code).toBe("AUTH_INVALID");
    const rotated = credentials();
    rotated.entries.mcp.credential_version = 3;
    rotated.entries.mcp.token = "N".repeat(43);
    authority.replace(rotated);
    expect(authority.validateCurrentIdentity(principal)?.code).toBe("AUTH_INVALID");
    expect(authenticate(authority, "N".repeat(43)).credential_version).toBe(3);
    expect(authority.authenticate(`Bearer ${"M".repeat(43)}`)).toMatchObject({ status: "rejected" });
  });

  it("拒绝用途间活动令牌重复和无效重载，保留原凭据", () => {
    const authority = new CredentialAuthority(credentials());
    const invalid = credentials();
    invalid.entries.vision.token = invalid.entries.mcp.token;
    expect(() => authority.replace(invalid)).toThrow(CredentialLoadError);
    expect(authenticate(authority).purpose).toBe("mcp");
  });

  it("同版本换令牌或撤销时拒绝整个候选，保留全部原凭据", () => {
    const authority = new CredentialAuthority(credentials());
    const oldMcp = authenticate(authority);
    const oldVision = authenticate(authority, "V".repeat(43));
    for (const change of ["token", "status"]) {
      const candidate = credentials();
      candidate.entries.vision.token = "W".repeat(43);
      candidate.entries.vision.credential_version = 2;
      if (change === "token") candidate.entries.mcp.token = "N".repeat(43);
      else candidate.entries.mcp.status = CredentialStatus.Revoked;
      expect(() => authority.replace(candidate)).toThrow(CredentialLoadError);
      expect(authority.validateCurrentIdentity(oldMcp)).toBeNull();
      expect(authority.validateCurrentIdentity(oldVision)).toBeNull();
      expect(authenticate(authority, "V".repeat(43)).credential_version).toBe(1);
    }
  });

  it("拒绝版本回退，允许保持令牌和状态的同版本重载", () => {
    const current = credentials();
    current.entries.mcp.credential_version = 2;
    const authority = new CredentialAuthority(current);
    const principal = authenticate(authority);
    expect(() => authority.replace(credentials())).toThrow(CredentialLoadError);
    expect(authority.validateCurrentIdentity(principal)).toBeNull();
    current.entries.mcp.updated_at = "2026-02-01T00:00:00Z";
    authority.replace(current);
    expect(authority.validateCurrentIdentity(principal)).toBeNull();
  });

  it("按用途限制任务、管理与视觉操作，原生命令独立授权", () => {
    const authority = new CredentialAuthority(credentials());
    const mcp = authenticate(authority);
    const management = authenticate(authority, "A".repeat(43));
    const vision = authenticate(authority, "V".repeat(43));
    expect(authority.authorize(mcp, Capability.TaskManage)).toBeNull();
    expect(authority.authorize(mcp, Capability.CredentialsManage)?.code).toBe("PERMISSION_DENIED");
    expect(authority.authorize(vision, Capability.TaskRead)?.code).toBe("PERMISSION_DENIED");
    expect(authority.authorize(vision, Capability.VisionBusiness)).toBeNull();
    expect(authority.authorize(management, Capability.VisionBusiness)?.code).toBe("PERMISSION_DENIED");
    expect(authority.authorize(management, Capability.ServiceShutdown)).toBeNull();
    const enabled = { mcp_native_enabled: true, vision_native_allowed: true };
    expect(authority.authorize(mcp, Capability.NativeCommand)?.code).toBe("PERMISSION_DENIED");
    expect(authority.authorize(mcp, Capability.NativeCommand, enabled)).toBeNull();
    expect(authority.authorize(vision, Capability.NativeCommand, enabled)).toBeNull();
    expect(authority.authorize(management, Capability.NativeCommand, enabled)?.code).toBe("PERMISSION_DENIED");
  });
});
