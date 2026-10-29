import { describe, expect, it } from "vitest";
import { ReferenceKind } from "../../contracts/src/device-results.js";
import { CredentialsSchema, DiscoverySchema, PrincipalSchema } from "../../contracts/src/runtime.js";
import { SimulationProfileSchema, createSimulationProfile } from "../../contracts/src/simulation.js";
import { createValidator } from "../../contracts/src/validation.js";

const instance = "00000000-0000-4000-8000-000000000001";
const entry = { token: "A".repeat(43), credential_version: 1, status: "active", updated_at: "2026-01-01T00:00:00Z" };

describe("运行与模拟边界", () => {
  it("凭据要求三个用途且活动令牌不能留空", () => {
    const validate = createValidator(CredentialsSchema);
    const value = { schema_version: 1, entries: { vision: entry, mcp: entry, management: entry } };
    expect(validate(value).valid).toBe(true);
    expect(validate({ ...value, entries: { mcp: entry } }).valid).toBe(false);
    expect(validate({ ...value, entries: { ...value.entries, vision: { ...entry, token: null } } }).valid).toBe(false);
    expect(validate({ ...value, entries: { ...value.entries, vision: { ...entry, token: null, status: "revoked" } } }).valid).toBe(true);
  });

  it("发现和主体对象不会携带令牌或非环回地址", () => {
    const discovery = {
      schema_version: 1, service_instance_id: instance, host: "127.0.0.1", port: 1234,
      pid: 1, started_at: "2026-01-01T00:00:00Z",
      runtime_identity: { canonical_path: "H:\\runtime", volume_id: "1", directory_file_id: "2" },
      api_version: "v1", protocol_version: "AT1", startup_status: "read_only",
    };
    const validate = createValidator(DiscoverySchema);
    expect(validate(discovery).valid).toBe(true);
    expect(validate({ ...discovery, token: entry.token }).valid).toBe(false);
    expect(validate({ ...discovery, host: "0.0.0.0" }).valid).toBe(false);
    expect(createValidator(PrincipalSchema)({ purpose: "mcp", session_id: instance, credential_version: 1, token: entry.token }).valid).toBe(false);
  });

  it("模拟 profile 保留独立身份、未知输出和参考变体", () => {
    const validate = createValidator(SimulationProfileSchema);
    const profile = createSimulationProfile();
    expect(validate(profile).valid).toBe(true);
    expect(validate({ ...profile, hardware_verified: true }).valid).toBe(false);
    expect(validate({ ...profile, device_mode: "real" }).valid).toBe(false);
    profile.resources.Z.ref_kind = ReferenceKind.None;
    profile.resources.Z.initial_steps = null;
    expect(validate(profile).valid).toBe(true);
    expect(createSimulationProfile().resources.Z.ref_kind).toBe("MANUAL");
    expect(createSimulationProfile().valve.initial_output_us).toBeNull();
  });
});
