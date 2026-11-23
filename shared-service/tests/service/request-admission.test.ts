import { randomUUID } from "node:crypto";
import { RequestStatus } from "../../../contracts/src/runtime.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { AdmissionStatus } from "../../src/ports/admission.js";
import { describe, expect, it, vi } from "vitest";
import type { AdmissionCallbacks, AdmissionExecution, AdmissionInput } from "../../src/ports/admission.js";
import type { ApiError, JsonValue } from "../../../contracts/src/runtime.js";
import { RequestAdmission } from "../../src/service/request-admission.js";

const instance = "00000000-0000-4000-8000-000000000001";
const requestId = "aaaaaaaa-0000-4000-8000-000000000001";
const session = "00000000-0000-4000-8000-000000000002";
const failure = (code: string): ApiError => ({ code, message: "测试拒绝。", details: null });
const succeeded: AdmissionExecution<JsonValue> = { status: RequestStatus.Succeeded, task_id: "task-1", result: { value: 1 }, error: null };
function input(content: JsonValue = { mock: true }): AdmissionInput {
  return {
    context: { request_id: requestId, service_instance_id: instance, principal: { purpose: ClientPurpose.Mcp, session_id: session, credential_version: 1 } },
    operation: "task.submit", canonical_content: content, control_priority: false,
  };
}
function callbacks(): AdmissionCallbacks<JsonValue> {
  return { validateCurrentIdentity: vi.fn(() => null), check: vi.fn(() => null), execute: vi.fn(async () => succeeded) };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("请求登记", () => {
  it("同键并发只检查和执行一次，执行期间返回已有占位", async () => {
    const ledger = new RequestAdmission(instance);
    const started = deferred<void>();
    const finish = deferred<AdmissionExecution<JsonValue>>();
    const first = callbacks();
    const execute = vi.fn(() => { started.resolve(); return finish.promise; });
    const pending = ledger.admit(input(), { ...first, execute });
    await started.promise;
    expect(ledger.get(ClientPurpose.Mcp, requestId)?.status).toBe("accepted");
    const duplicateCallbacks = callbacks();
    const duplicates = await Promise.all(Array.from({ length: 20 }, () => ledger.admit(input(), duplicateCallbacks)));
    expect(duplicates.every((result) => result.status === AdmissionStatus.Duplicate)).toBe(true);
    expect(first.check).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(duplicateCallbacks.check).not.toHaveBeenCalled();
    expect(duplicateCallbacks.execute).not.toHaveBeenCalled();
    finish.resolve(succeeded);
    expect(await pending).toMatchObject({ status: "accepted", record: { status: "succeeded" } });
  });

  it("并发检查尚未结束时仍只建立一个记录", async () => {
    const ledger = new RequestAdmission(instance);
    const checking = deferred<void>();
    const ready = deferred<ApiError | null>();
    const first = callbacks();
    const check = vi.fn(() => { checking.resolve(); return ready.promise; });
    const pending = ledger.admit(input(), { ...first, check });
    await checking.promise;
    const second = callbacks();
    const duplicate = ledger.admit(input(), second);
    ready.resolve(null);
    expect(await pending).toMatchObject({ status: "accepted" });
    expect(await duplicate).toMatchObject({ status: "duplicate" });
    expect(check).toHaveBeenCalledTimes(1);
    expect(second.check).not.toHaveBeenCalled();
    expect(second.execute).not.toHaveBeenCalled();
  });

  it("按业务内容比较，字段顺序、会话、UUID大小写及等价数值不改变身份", async () => {
    const ledger = new RequestAdmission(instance);
    await ledger.admit(input({ steps: 1, nested: { x: 2, y: 3 } }), callbacks());
    const request = input({ nested: { y: 3, x: 2 }, steps: 1.0 });
    const changedContext = { ...request.context, request_id: requestId.toUpperCase(), principal: { ...request.context.principal, session_id: instance } };
    const duplicate = await ledger.admit({ ...request, context: changedContext }, callbacks());
    expect(duplicate).toMatchObject({ status: "duplicate", record: { request_id: requestId } });
    expect(await ledger.admit(input({ steps: 2, nested: { x: 2, y: 3 } }), callbacks())).toMatchObject({ status: "rejected", error: { code: "REQUEST_CONFLICT" } });
    expect(await ledger.admit({ ...input(), operation: "task.cancel" }, callbacks())).toMatchObject({ status: "rejected", error: { code: "REQUEST_CONFLICT" } });
  });

  it("当前身份、权限和实例在查重之前检查", async () => {
    const ledger = new RequestAdmission(instance);
    await ledger.admit(input(), callbacks());
    for (const code of ["AUTH_INVALID", "PERMISSION_DENIED"]) {
      const rejected = await ledger.admit(input(), { ...callbacks(), validateCurrentIdentity: () => failure(code) });
      expect(rejected).toMatchObject({ status: "rejected", request_registered: false, error: { code } });
    }
    const stale = input();
    const wrongInstance = { ...stale, context: { ...stale.context, service_instance_id: session } };
    expect(await ledger.admit(wrongInstance, callbacks())).toMatchObject({ status: "rejected", error: { code: "INSTANCE_MISMATCH" } });
  });

  it("动态检查期间撤销凭据时不登记或执行", async () => {
    const ledger = new RequestAdmission(instance);
    let revoked = false;
    const execute = vi.fn(async () => succeeded);
    const result = await ledger.admit(input(), {
      validateCurrentIdentity: () => revoked ? failure("AUTH_INVALID") : null,
      check: async () => { revoked = true; return null; }, execute,
    });
    expect(result).toMatchObject({ status: "rejected", request_registered: false, error: { code: "AUTH_INVALID" } });
    expect(execute).not.toHaveBeenCalled();
    expect(ledger.get(ClientPurpose.Mcp, requestId)).toBeNull();
  });

  it("重复受理返回原记录，不重新检查已经变化的动态版本", async () => {
    const ledger = new RequestAdmission(instance);
    const first = callbacks();
    await ledger.admit(input({ expected_task_version: 1 }), first);
    const duplicate = callbacks();
    const check = vi.fn(() => failure("TASK_VERSION_CONFLICT"));
    expect(await ledger.admit(input({ expected_task_version: 1 }), { ...duplicate, check })).toMatchObject({ status: "duplicate" });
    expect(check).not.toHaveBeenCalled();
    expect(await ledger.admit(input({ expected_task_version: 2 }), callbacks())).toMatchObject({ error: { code: "REQUEST_CONFLICT" } });
  });

  it("未登记的动态拒绝可重新判定，失败和未知记录保持去重", async () => {
    const ledger = new RequestAdmission(instance);
    const execute = vi.fn(async () => succeeded);
    expect(await ledger.admit(input(), { ...callbacks(), check: () => failure("TASK_VERSION_CONFLICT"), execute })).toMatchObject({ status: "rejected", request_registered: false });
    expect(execute).not.toHaveBeenCalled();
    const failed = { ...succeeded, status: RequestStatus.Failed as const, result: null, error: failure("DEVICE_NOT_READY") };
    expect(await ledger.admit(input(), { ...callbacks(), execute: async () => failed })).toMatchObject({ record: { status: "failed", request_registered: true } });
    expect(await ledger.admit(input(), callbacks())).toMatchObject({ status: "duplicate", record: { status: "failed" } });
  });

  it("执行抛错保留未知结果与原请求，不泄露错误原文", async () => {
    const ledger = new RequestAdmission(instance);
    const result = await ledger.admit(input(), { ...callbacks(), execute: async () => { throw new Error("sensitive-token"); } });
    expect(result).toMatchObject({ status: "accepted", record: { status: "unknown", error: { code: "INTERNAL_ERROR" } } });
    expect(JSON.stringify(result)).not.toContain("sensitive-token");
    expect(await ledger.admit(input(), callbacks())).toMatchObject({ status: "duplicate", record: { status: "unknown" } });
  });

  it("已记录任务关联后执行抛错仍保留任务身份", async () => {
    const ledger = new RequestAdmission(instance);
    const result = await ledger.admit(input(), { ...callbacks(), execute: async () => {
      ledger.update(ClientPurpose.Mcp, requestId, { ...succeeded, status: RequestStatus.Running, result: null });
      throw new Error("private");
    } });
    expect(result).toMatchObject({ record: { status: "unknown", task_id: "task-1" } });
    expect(await ledger.admit(input(), callbacks())).toMatchObject({ status: "duplicate", record: { status: "unknown", task_id: "task-1" } });
  });

  it("普通容量耗尽后保留旧标识，控制保留区独立有界", async () => {
    const ledger = new RequestAdmission(instance, { normal: 1, control: 1 });
    await ledger.admit(input(), callbacks());
    const another = input();
    const second = { ...another, context: { ...another.context, request_id: session } };
    expect(await ledger.admit(second, callbacks())).toMatchObject({ status: "rejected", error: { code: "RESOURCE_LIMIT" } });
    expect(await ledger.admit(input(), callbacks())).toMatchObject({ status: "duplicate" });
    expect(await ledger.admit({ ...second, control_priority: true }, callbacks())).toMatchObject({ status: "accepted" });
    const third = { ...second, context: { ...second.context, request_id: instance }, control_priority: true };
    expect(await ledger.admit(third, callbacks())).toMatchObject({ status: "rejected", error: { code: "RESOURCE_LIMIT" } });
    ledger.setLimits({ normal: 0, control: 2 });
    expect(await ledger.admit(input(), callbacks())).toMatchObject({ status: "duplicate" });
    expect(await ledger.admit(third, callbacks())).toMatchObject({ status: "accepted" });
    expect(await ledger.admit({ ...third, context: { ...third.context, request_id: randomUUID() }, control_priority: false }, callbacks()))
      .toMatchObject({ status: "rejected", error: { code: "RESOURCE_LIMIT" } });
  });

  it("不同键的异步检查竞争最后一个名额时仍只受理一个", async () => {
    const ledger = new RequestAdmission(instance, { normal: 1, control: 0 });
    const bothChecking = deferred<void>();
    const ready = deferred<ApiError | null>();
    let checks = 0;
    const check = () => { if (++checks === 2) bothChecking.resolve(); return ready.promise; };
    const execute = vi.fn(async () => succeeded);
    const first = ledger.admit(input(), { ...callbacks(), check, execute });
    const request = input();
    const second = ledger.admit({ ...request, context: { ...request.context, request_id: session } }, { ...callbacks(), check, execute });
    await bothChecking.promise;
    ready.resolve(null);
    const results = await Promise.all([first, second]);
    expect(results.filter((result) => result.status === AdmissionStatus.Accepted)).toHaveLength(1);
    expect(results.filter((result) => result.status === AdmissionStatus.Rejected)).toHaveLength(1);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("不同用途独立去重，重新创建实例不恢复旧请求", async () => {
    const ledger = new RequestAdmission(instance);
    await ledger.admit(input(), callbacks());
    const request = input();
    const vision = { ...request, context: { ...request.context, principal: { ...request.context.principal, purpose: ClientPurpose.Vision as const } } };
    expect(await ledger.admit(vision, callbacks())).toMatchObject({ status: "accepted" });
    const restarted = new RequestAdmission(session);
    expect(restarted.get(ClientPurpose.Mcp, requestId)).toBeNull();
    expect(await restarted.admit(input(), callbacks())).toMatchObject({ status: "rejected", error: { code: "INSTANCE_MISMATCH" } });
  });

  it("受理、重复请求和查询复用冻结的终态记录", async () => {
    const ledger = new RequestAdmission(instance);
    const result = { value: 1 };
    const accepted = await ledger.admit(input(), { ...callbacks(), execute: async () => ({ ...succeeded, result }) });
    const snapshot = ledger.get(ClientPurpose.Mcp, requestId)!;
    result.value = 999;
    expect(snapshot.result).toEqual({ value: 1 });
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.result)).toBe(true);
    expect(accepted.status === AdmissionStatus.Accepted && accepted.record).toBe(snapshot);
    const duplicate = await ledger.admit(input(), callbacks());
    expect(duplicate.status === AdmissionStatus.Duplicate && duplicate.record).toBe(snapshot);
    expect(() => ledger.update(ClientPurpose.Mcp, requestId, { ...succeeded, status: RequestStatus.Running })).toThrow("请求终态不能替换");
    expect(() => ledger.update(ClientPurpose.Mcp, requestId, succeeded)).not.toThrow();
  });

  it("前置检查抛错时不登记，并释放同键检查边界", async () => {
    const ledger = new RequestAdmission(instance);
    const execute = vi.fn(async () => succeeded);
    expect(await ledger.admit(input(), { ...callbacks(), execute, check: () => { throw new Error("private"); } }))
      .toMatchObject({ status: "rejected", request_registered: false, error: { code: "INTERNAL_ERROR" } });
    expect(execute).not.toHaveBeenCalled();
    expect(ledger.get(ClientPurpose.Mcp, requestId)).toBeNull();
    expect(await ledger.admit(input(), callbacks())).toMatchObject({ status: "accepted" });
  });

  it("处理中更新不会使随后完成结果丢失", async () => {
    const ledger = new RequestAdmission(instance);
    const result = await ledger.admit(input(), { ...callbacks(), execute: async () => {
      ledger.update(ClientPurpose.Mcp, requestId, { ...succeeded, status: RequestStatus.Running, result: null });
      return succeeded;
    } });
    expect(result).toMatchObject({ record: { status: "succeeded" } });
  });

  it("外部完成更新不会被迟到的受理回执覆盖", async () => {
    const ledger = new RequestAdmission(instance);
    const result = await ledger.admit(input(), { ...callbacks(), execute: async () => {
      ledger.update(ClientPurpose.Mcp, requestId, succeeded);
      return { ...succeeded, status: RequestStatus.Accepted };
    } });
    expect(result).toMatchObject({ record: { status: "succeeded" } });
  });
});
