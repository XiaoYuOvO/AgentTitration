import { describe, expect, it } from "vitest";
import { ActionType } from "../../../contracts/src/plan.js";
import { CredentialStatus, ApiErrorCode } from "../../../contracts/src/runtime.js";
import { QueryStatus } from "../../../contracts/src/service-requests.js";
import { AdmissionStatus } from "../../src/ports/admission.js";
import { CredentialAuthority } from "../../src/service/credentials.js";
import { createM1HttpService } from "../../src/service/m1-http-service.js";

const instance = "00000000-0000-4000-8000-000000000001";
const request = "00000000-0000-4000-8000-000000000002";
const token = "a".repeat(43);
const entry = { token, credential_version: 1, status: CredentialStatus.Active, updated_at: "2026-01-01T00:00:00Z" };

describe("公开错误分类保持原有行为", () => {
  it.each([
    ["INVALID_STATE", 500], ["INVALID_IDENTITY", 500], ["INVALID_FACT", 500],
    ["PRECONDITION_FAILED", 409], ["EXTENSION_ERROR", 500],
  ] as const)("错误 %s 保留 HTTP %i 和原始 code", async (code, status) => {
    const error = { code, message: "准备阶段错误。", details: null };
    const application = {
      submit: async () => ({ status: AdmissionStatus.Rejected as const, request_registered: false as const, error }),
      query: async () => ({ status: QueryStatus.Rejected as const,
        error: { code: ApiErrorCode.InternalError, message: "查询失败。", details: null } }),
    };
    const app = await createM1HttpService({ application, authority: new CredentialAuthority({ schema_version: 1,
      entries: { management: entry, mcp: { ...entry, token: "b".repeat(43) }, vision: { ...entry, token: "c".repeat(43) } } }),
      service_instance_id: instance, runtime_identity: { canonical_path: "H:\\runtime", volume_id: "1", directory_file_id: "2" },
      snapshot: () => { throw new Error("测试未提供快照。"); } });
    try {
      const response = await app.inject({ method: "POST", url: "/v1/tasks", headers: { authorization: `Bearer ${token}` },
        payload: { service_instance_id: instance, request_id: request, confirm: true, mock: true,
          move_list: [{ action: ActionType.Wait, seconds: 1 }] } });
      expect(response.statusCode).toBe(status);
      expect(response.json()).toEqual({ service_instance_id: instance, request_id: request, request_registered: false, error });
    } finally { await app.close(); }
  });
});
