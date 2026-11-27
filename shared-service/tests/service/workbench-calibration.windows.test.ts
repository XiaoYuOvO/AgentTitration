import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { CalibrationAxis, CalibrationUnit, fitCalibration } from "../../../contracts/src/calibration-fit.js";
import { logicalFileBytes } from "../fixtures/journal-records.js";
import { ApiErrorCode, RequestStatus, type JsonObject } from "../../../contracts/src/runtime.js";
import { ValveSetting, WorkbenchCalibrationResponseSchema } from "../../../contracts/src/workbench-calibration.js";
import { ApiWriteResponseSchema, DeviceListResponseSchema } from "../../../contracts/src/service-http.js";
import { HolePlanResponseSchema } from "../../../contracts/src/hole-registration.js";
import { GeometryReason, HoleFixture } from "../../../contracts/src/layout-fixtures.js";
import { createLocalServiceClient } from "../../src/infrastructure/client/local-service-client.js";
import { ClientResultKind, HttpMethod } from "../../src/infrastructure/client/http-client.js";
import { createMcpRuntime } from "../../../dsh/tests/fixtures/mcp-runtime.js";

it.runIf(process.platform === "win32")("通过管理 HTTP 点动各轴及泵阀", async () => {
  const env = await createMcpRuntime();
  try {
    await env.start(undefined, { delayed_motion: false });
    const { client } = await createLocalServiceClient(env.runtime, ClientPurpose.Management);
    const get = async () => {
      const reply = await client.request({ method: HttpMethod.Get, timeout_ms: 15000, path: "/calibration", response_schema: WorkbenchCalibrationResponseSchema });
      if (reply.kind !== ClientResultKind.Response || !reply.value.data) throw new Error(JSON.stringify(reply));
      return reply.value.data;
    };
    const write = (action: string, body: JsonObject, request_id = randomUUID()) => client.request({ method: HttpMethod.Post, path: "/calibration/" + action,
      body, request_id, timeout_ms: 30000, response_schema: ApiWriteResponseSchema });
    const move = async (body: JsonObject) => {
      const request = { ...body, expected_device_state_version: (await get()).device_state_version }, id = randomUUID();
      const result = await write("move",request,id);
      expect(result,JSON.stringify({body,result})).toMatchObject({ value: { data: { status: RequestStatus.Succeeded, result: "valve" in body
        ? { executed_steps: null } : "home" in body ? { homed: body.home } : { executed_steps: body.pulses } } } });
      expect(await write("move",request,id)).toEqual(result);
      expect(await write("move",request)).toMatchObject({ value: { error: { code: ApiErrorCode.PreconditionFailed } } });
    };
    expect((await get()).busy).toBe(false);
    for (const axis of [CalibrationAxis.X,CalibrationAxis.Y,CalibrationAxis.Z]) {
      await move({ axis, pulses: 10, speed_raw: 200 });
      await move({ axis, pulses: -10, speed_raw: 200 });
    }
    const settings = { expected_revision: 0, lateral_max_steps: 5, bottom_tip_mm: -1 };
    const settingsId = randomUUID(), saved = await write("settings", settings, settingsId);
    expect(saved).toMatchObject({ value: { data: { status: RequestStatus.Succeeded } } });
    const geometryView = await get();
    expect(geometryView.current_z_max_steps).toBeGreaterThan(0);
    expect(geometryView.geometry).toMatchObject({ bottom_tip_mm: -1, bottom_reference_steps: geometryView.current_z_max_steps });
    expect(await write("settings", settings, settingsId)).toEqual(saved);
    await move({ axis: CalibrationAxis.Z, pulses: 10, speed_raw: 200 });
    await move({ axis: CalibrationAxis.X, pulses: 10, speed_raw: 200 });
    expect((await get()).positions.Z.absolute_steps).toBe(5);
    await move({ axis: CalibrationAxis.Y, pulses: 10, speed_raw: 200 });
    await move({ home: CalibrationAxis.X });
    expect((await get()).positions).toMatchObject({ X: { absolute_steps: 0 }, Y: { absolute_steps: 10 }, Z: { absolute_steps: 5 } });
    await move({ home: CalibrationAxis.Y });
    await move({ home: CalibrationAxis.Z });
    expect((await get()).positions).toMatchObject({ X: { absolute_steps: 0 }, Y: { absolute_steps: 0 }, Z: { absolute_steps: 0 } });
    const captures: string[] = [];
    async function capture(row: number, column: number) {
      const id = randomUUID(), reply = await write("holes/capture", { expected_layout_version: 1, hole: { fixture: HoleFixture.Platform, row, column } }, id);
      expect(reply).toMatchObject({ value: { data: { status: RequestStatus.Succeeded } } });
      captures.push(id);
    }
    await capture(0, 0);
    await move({ axis: CalibrationAxis.X, pulses: 1, speed_raw: 200 });
    await capture(1, 0);
    await move({ axis: CalibrationAxis.X, pulses: -1, speed_raw: 200 });
    await move({ axis: CalibrationAxis.Y, pulses: 1, speed_raw: 200 });
    await capture(0, 1);
    const candidate = { expected_layout_version: 1, captures, tolerances: { pitch_mm: 0.1, center_mm: 0.1, angle_deg: 1 } };
    const preview = await client.request({ method: HttpMethod.Post, path: "/calibration/holes/preview", body: candidate,
      timeout_ms: 15000, response_schema: HolePlanResponseSchema });
    if (preview.kind !== ClientResultKind.Response || !preview.value.data) throw new Error(JSON.stringify(preview));
    expect(preview.value.data.can_save).toBe(false);
    expect(preview.value.data.issues).toContainEqual(expect.objectContaining({ reason: GeometryReason.Overlap }));
    const invalid = await write("holes/commit", { ...candidate, preview_hash: preview.value.data.preview_hash });
    expect(invalid).toMatchObject({ value: { request_registered: false, error: { code: ApiErrorCode.PreconditionFailed } } });
    await capture(1, 1);
    await move({ valve: ValveSetting.Intake });
    await move({ axis: CalibrationAxis.Syringe, pulses: 10, speed_raw: 200 });
    await move({ valve: ValveSetting.Dispense });
    await move({ axis: CalibrationAxis.Syringe, pulses: -10, speed_raw: 200 });
    const devices = await client.request({ method: HttpMethod.Get, timeout_ms: 15000, path: "/devices", response_schema: DeviceListResponseSchema });
    expect(devices).toMatchObject({ value: { data: { devices: [{ state: { liquid_path: { knowledge: "unknown" } } }] } } });
  } finally { await env.close(); }
},120000);

it.runIf(process.platform === "win32")("按版本发布校准、复核任务互斥与重启恢复", async () => {
  const env = await createMcpRuntime();
  try {
    const first = await env.start(undefined, { delayed_motion: false });
    let { client } = await createLocalServiceClient(env.runtime, ClientPurpose.Management);
    const get = async () => {
      const reply = await client.request({ method: HttpMethod.Get, timeout_ms: 15000, path: "/calibration", response_schema: WorkbenchCalibrationResponseSchema });
      if (reply.kind !== ClientResultKind.Response || !reply.value.data) throw new Error(JSON.stringify(reply));
      return reply.value.data;
    };
    const write = (action: string, body: JsonObject, request_id = randomUUID()) => client.request({ method: HttpMethod.Post, path: "/calibration/" + action,
      body, request_id, timeout_ms: 30000, response_schema: ApiWriteResponseSchema });
    const axis = CalibrationAxis.Syringe, pairs = [
      { pulses: 32000, speed_raw: 360, unit: CalibrationUnit.Millilitre as const, measured: 0.61 },
      { pulses: 64000, speed_raw: 360, unit: CalibrationUnit.Millilitre as const, measured: 1.22 },
      { pulses: 32000, speed_raw: 720, unit: CalibrationUnit.Millilitre as const, measured: 0.615 },
    ], { coefficient } = fitCalibration(axis,pairs);
    const id = randomUUID(), save = { axis, expected_revision: 0, pairs };
    const saved = await write("save",save,id);
    expect(saved,JSON.stringify(saved)).toMatchObject({ value: { data: { status: RequestStatus.Succeeded, result: { saved_revision: 1, published_revision: 0 } } } });
    expect(await write("save",save,id)).toEqual(saved);
    expect(await write("save",save)).toMatchObject({ value: { error: { code: ApiErrorCode.PreconditionFailed } } });
    const pending = { axis, expected_revision: 1 };
    const old = await client.request({ method: HttpMethod.Post, path: "/tasks", body: { mock: true, confirm: true, move_list: [{action:"wait", seconds:2}] },
      request_id: randomUUID(), timeout_ms: 15000, response_schema: ApiWriteResponseSchema });
    expect(old).toMatchObject({ status: 202 });
    expect(await write("publish",pending)).toMatchObject({ value: { error: { code: ApiErrorCode.ExperimentBusy } } });
    await expect.poll(async () => (await get()).busy,{timeout:10000}).toBe(false);
    const published = await write("publish",pending);
    expect(published,JSON.stringify(published)).toMatchObject({ value: { data: { status: RequestStatus.Succeeded, result: { published_revision: 1, coefficient } } } });
    const query = await client.request({ method: HttpMethod.Post,path: "/tasks",body: { mock: true, confirm:true,move_list:[{action:"wait", seconds:0.1}] },
      request_id:randomUUID(),timeout_ms:15000,response_schema:ApiWriteResponseSchema });
    expect(query).toMatchObject({ status:202 });
    await expect.poll(async () => (await get()).busy,{timeout:10000}).toBe(false);
    await env.stop(first);
    const segments = (await readdir(join(env.runtime,"journal"))).filter(name => /^recovered-[\w-]+\.jsonl(?:\.zstd)?$/.test(name));
    const rows = (await Promise.all(segments.map(name => logicalFileBytes(env.runtime,"journal/" + name.replace(/\.zstd$/,"")))))
      .flatMap(bytes => bytes.toString("utf8").trimEnd().split("\n").filter(Boolean).map(line => JSON.parse(line)));
    const snapshots = rows.flatMap(row => (row.payload?.changes ?? []).map((change: { replacement?: { value?: { snapshot?: unknown } } }) =>
      change.replacement?.value?.snapshot)).filter(Boolean);
    expect(snapshots.some(s => !s.calibration_base_hash && s.actions.syringe_capacity_nl === "5000000")).toBe(true);
    expect(snapshots.some(s => s.calibration_base_hash && s.resource_profiles.SYRINGE.max_position === 200000 &&
      s.actions.syringe_capacity_nl === String(Math.floor(200000 * coefficient * 1e6)))).toBe(true);
    const previous = first.found.service_instance_id;
    await env.start(previous,{delayed_motion:false});
    client = (await createLocalServiceClient(env.runtime,ClientPurpose.Management)).client;
    expect((await get()).axes[axis]).toMatchObject({ saved_revision:1,published_revision:1,coefficient,pairs,published_pairs:pairs });
  } finally { await env.close(); }
},120000);
