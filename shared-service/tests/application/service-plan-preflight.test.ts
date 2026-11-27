import { createHash, randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { UNASSIGNED_SOURCE_ID } from "../../../contracts/src/layout.js";
import { fieldHoleArrays, GeometryReason } from "../../../contracts/src/layout-fixtures.js";
import { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import { LabFileFormat, type LabExportDocument } from "../../../contracts/src/lab-data-export.js";
import { ConcentrationUnit } from "../../../contracts/src/task-acceptance-resources.js";
import { SourceContainerKind } from "../../../contracts/src/sources.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { initialSourceInventory } from "../../src/domain/lab-source-validation.js";
import { createInitialRuntimeBundle } from "../../src/infrastructure/runtime/initial-runtime-bundle.js";
import { AdmissionStatus } from "../../src/ports/admission.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { PreflightPage, PreflightState } from "../../../contracts/src/plan-preflight.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import { QueryStatus, ServiceOperation } from "../../../contracts/src/service-requests.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import { ServiceApplication } from "../../src/application/service-application.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { serviceAddRuntime } from "../fixtures/service-add.js";

it("管理端预检 MCP 与 MCP 自查按同一多步计划列出入口、排空点、孔位及依赖；逐项修复后复检", async () => {
  const env = await serviceAddRuntime({ pre_count: 1 });
  try {
    const { snapshot: original, resources } = env.options.resources();
    const fixed = original.bindings.syringe_clean, source = original.sources.find(row => row.grid?.x === 0 && row.grid.y === 0)!;
    let bound = false, calibrated = false, surface = false, badGeometry = false, staleHeight = false;
    const snapshot = (): SimulationSnapshot => {
      const { content_hash: _hash, ...base } = original;
      const data = { ...base, bindings: { ...base.bindings, syringe_clean: bound ? fixed : UNASSIGNED_SOURCE_ID },
        z_geometry: { bottom_tip_mm: -1, lateral_max_steps: 0, bottom_reference_steps: base.resource_profiles.Z.max_position - Number(staleHeight) }, z_mm_per_step: 0.01,
        layout: { ...base.layout, hole_arrays: { ...fieldHoleArrays, platform: { ...fieldHoleArrays.platform,
          tolerances: { pitch_mm: 0.1, center_mm: 0.1, angle_deg: 1 } } },
          source_grid: { ...base.layout.source_grid, x_vector: { x: badGeometry ? 0.006143 : 30, y: 0 }, y_vector: { x: 0, y: badGeometry ? 0.006700 : 30 } },
          fixture_use: { liquids: surface ? [{ x: 0, y: 0, source_id: source.source_id, surface_mm: 0 }] : [],
          waste: null, tube_notes: [] } } };
      return { ...data, content_hash: createHash("sha256").update(canonicalJson(data)).digest("hex") };
    };
    const prepare = vi.fn(async () => {});
    let credential = true, permission = true;
    const app = new ServiceApplication({ ...env.options, resources: () => ({ snapshot: snapshot(), resources }), mcp_field_submit_enabled: () => permission,
      purpose_can_submit: () => credential,
      field_admission: () => calibrated ? [] : ["SYRINGE/empty_limit", "SYRINGE/empty"], prepare_field_admission: prepare });
    const plan = { move_list: [{ action: ActionType.Wait as const, seconds: 0.01 },
      { action: ActionType.Add as const, source: { x: 0, y: 0 }, volume_ml: 0.0025, target_tube: 0, post_clean_count: 0 }], initial_volumes_ml: { "0": 0 } };
    const target = { revision: 3, mock: false, purpose: ClientPurpose.Mcp as const };
    const inspect = async () => {
      const reports = await Promise.all([ClientPurpose.Management, ClientPurpose.Mcp].map(async purpose => {
        const result = await app.query(ServiceOperation.PlanPreflight, env.request(purpose).principal, { ...plan, ...target });
        if (result.status !== QueryStatus.Ok) throw new Error(JSON.stringify(result));
        expect(result.data).toMatchObject(target);
        return result.data;
      }));
      expect(reports[0]!.issues).toEqual(reports[1]!.issues);
      expect(new Set(reports[0]!.issues.map(issue => issue.id)).size).toEqual(reports[0]!.issues.length);
      return reports[0]!;
    };
    const all = await inspect(), inlet = all.issues.find(i => i.resource === "bindings/syringe_clean");
    credential = false;
    expect((await inspect()).issues.filter(i => i.code === ApiErrorCode.PermissionDenied)).toMatchObject([{ resource: "credential/mcp", remedy: expect.stringContaining("credentials rotate") }]);
    permission = false;
    expect((await inspect()).issues.filter(i => i.code === ApiErrorCode.PermissionDenied).map(i => i.resource)).toEqual(["credential/mcp", "permission/mcp"]);
    credential = true; permission = true;
    const limit = all.issues.find(i => i.resource === "SYRINGE/empty_limit"), hole = all.issues.find(i => i.page === PreflightPage.Layout && i.resource.includes("/source"));
    expect([inlet, limit, hole].every(Boolean), JSON.stringify(all.issues)).toBe(true);
    expect(all.issues.every(i => i.remedy.trim() && i.message.trim())).toBe(true);
    expect(prepare).not.toHaveBeenCalled();
    const submitted = await app.submit(ServiceOperation.TaskSubmit, env.request(ClientPurpose.Mcp, randomUUID()), { ...plan, revision: 3, mock: false, confirm: true });
    expect(submitted).toMatchObject({ request_registered: false, error: { details: { issues: all.issues } } });
    expect(all.issues.some(i => i.resource.includes(UNASSIGNED_SOURCE_ID)), JSON.stringify(all.issues)).toBe(false);
    expect(all.issues).toContainEqual(expect.objectContaining({ state: PreflightState.Pending, depends_on: [inlet!.id] }));
    expect(all.issues).toContainEqual(expect.objectContaining({ resource: "SYRINGE/empty", state: PreflightState.Pending, depends_on: [limit!.id] }));
    expect(all.issues.filter(i => i.resource === hole!.resource)).toHaveLength(1);
    bound = true;
    const afterBinding = await inspect();
    const independent = all.issues.filter(i => i.id !== inlet!.id && !i.depends_on.includes(inlet!.id));
    expect(afterBinding.issues).toEqual(independent);
    calibrated = true;
    const afterLimit = await inspect();
    expect(afterLimit.issues).toEqual(independent.filter(i => i.id !== limit!.id && !i.depends_on.includes(limit!.id)));
    expect(afterLimit.issues).toContainEqual(expect.objectContaining({ id: hole!.id, code: ApiErrorCode.DeviceNotReady }));
    surface = true;
    const ready = await inspect();
    expect(ready).toMatchObject({ ready: true, issues: [] });
    expect(ready.position_preview).toMatchObject({ lateral_max_steps: 0, layout_version: snapshot().layout.version,
      locations: expect.arrayContaining([expect.objectContaining({ path: "/move_list/1/source", post_lift_z_steps: 0 }),
        expect.objectContaining({ path: "/move_list/1/target_tube", x_steps: expect.any(Number), y_steps: expect.any(Number) })]) });
    expect(ready.source_budgets).toEqual(expect.arrayContaining([
      expect.objectContaining({ required_ml: "0.0025", cleaning_ml: "0", shortage_ml: "0" }),
      expect.objectContaining({ source_id: snapshot().bindings.syringe_clean, shortage_ml: "0" }),
    ]));
    const clean = ready.source_budgets!.find(b => b.source_id === snapshot().bindings.syringe_clean)!;
    expect(Number(clean.cleaning_ml)).toBeGreaterThan(0);
    expect(clean.cleaning_ml).toBe(clean.required_ml);
    expect(clean.calibrations.length).toBeGreaterThan(0);
    staleHeight = true;
    const stale = await inspect();
    expect(stale.position_preview?.locations.map(location => location.path)).not.toContain("/move_list/1/source");
    expect(stale.issues).toContainEqual(expect.objectContaining({ page: PreflightPage.Calibration, resource: "/move_list/1/source",
      message: expect.stringContaining(String(original.resource_profiles.Z.max_position)), remedy: expect.stringContaining("重新实测") }));
    staleHeight = false;
    badGeometry = true;
    const bad = await inspect();
    expect(bad.issues).toContainEqual(expect.objectContaining({ resource: "/move_list/1/source",
      geometry: expect.objectContaining({ reason: GeometryReason.Overlap, minimum: 27.63 }) }));
    const wait = await app.query(ServiceOperation.PlanPreflight, env.request(ClientPurpose.Mcp).principal,
      { move_list: [{ action: ActionType.Wait, seconds: 0.01 }], initial_volumes_ml: {}, ...target });
    expect(wait).toMatchObject({ status: QueryStatus.Ok, data: { ready: true } });
    const boundary = env.writer.status().last_durable_boundary;
    const denied = await app.submit(ServiceOperation.TaskSubmit, env.request(ClientPurpose.Mcp), { ...plan, revision: 3, mock: false, confirm: true });
    expect(denied).toMatchObject({ request_registered: false, error: { details: { issues: bad.issues } } });
    expect(env.writer.status().last_durable_boundary).toEqual(boundary);
    expect(env.factory).not.toHaveBeenCalled();
    badGeometry = false;
    const execution = await app.submit(ServiceOperation.TaskSubmit, env.request(ClientPurpose.Mcp), { ...plan, revision: 3, mock: false, confirm: true });
    expect(execution).toMatchObject({ status: AdmissionStatus.Accepted, record: { result: { status: TaskStatus.Accepted } } });
    await app.drain();
  } finally { await env.close(); }
});

it("已受理多步计划在首个等待动作期间占用后续来源；现场编辑与导入按同一任务拒绝并在结束后释放", async () => {
  function gate() {
    let resolve = () => {};
    const promise = new Promise<void>(done => { resolve = done; });
    return { promise, resolve };
  }
  const env = await serviceAddRuntime({ pre_count: 1 }), release = gate(), asleep = gate();
  const bundle = createInitialRuntimeBundle(), { snapshot } = env.options.resources(), fixedId = snapshot.bindings.syringe_clean;
  const fixed = snapshot.sources.find(row => row.source_id === fixedId)!, reagent = snapshot.sources.find(row => row.kind === SourceContainerKind.Grid)!;
  const other = { ...fixed, source_id: randomUUID(), batch_id: null, kind: SourceContainerKind.Fixed as const, grid: null };
  const sources = [fixed, reagent, other], initial = sources.map(s => initialSourceInventory(s.source_id)), drug = randomUUID();
  const hash = snapshot.content_hash, rows = <T>(value: T[]) => ({ rows: value, hash });
  const catalog = () => ({ sources: rows(sources), inventory: rows(initial), drugs: rows([{ drug_id: drug, version: 1, name: "试剂", cas_number: null, description: null }]),
    batches: rows([...new Set(sources.flatMap(s => s.batch_id ?? []))].map(batch_id => ({ batch_id, drug_id: drug, version: 1,
      concentration: { value: 1, unit: ConcentrationUnit.MolL as const }, prepared_on: null, notes: null }))),
    layout: { record: { ...bundle.layout, layout_id: snapshot.layout.layout_id,
      fixed_source_bindings: { syringe_clean: fixedId, valve_water: null, water_pump: null, uv_pump: null } }, required_waste_ids: [], hash } });
  const baseline: LabExportDocument = { schema_version: 1, export_id: randomUUID(), data_identity: { volume_id: "1", directory_file_id: "2" },
    scope: [LabDataSchemaName.Sources], data: { sources } };
  const readBaseline = vi.fn(async () => ({ status: QueryStatus.Ok as const, data: Buffer.from(JSON.stringify(baseline)) }));
  const unavailable = async () => { throw new Error("本用例仅请求已导出的基线"); };
  const commit = vi.fn(async () => ({ status: WriteStatus.Durable as const, receipt: env.writer.status().last_durable_boundary! }));
  let waiting = true;
  const app = new ServiceApplication({ ...env.options, lab_writer: { writable: () => true, commit }, catalog, lab_change_limit: () => 100,
    lab_exports: { readBaseline, prepare: unavailable, save: unavailable, read: unavailable, decodeWorkbook: unavailable },
    clock: { ...env.options.clock, async sleep(ms) { if (waiting) { asleep.resolve(); await release.promise; } else await env.options.clock.sleep(ms); } } });
  const audit = { reason: "现场核验", authorization_source: "现场人员" };
  const count = (id: string) => ({ section: LabDataSchemaName.Inventory as const, action: LabDataSchemaName.Count as const, source_id: id,
    expected_inventory_version: 1, volume_ml: 1, observation: "已量取当前余额" });
  try {
    const result = await app.submit(ServiceOperation.TaskSubmit, env.request(), { confirm: true, initial_volumes_ml: { "0": 0 },
      move_list: [{ action: ActionType.Wait, seconds: 0.2 }, { action: ActionType.Add, source: { x: 0, y: 0, depth_z: 1 }, volume_ml: 0.0025, target_tube: 0, post_clean_count: 0 }] });
    if (result.status === AdmissionStatus.Rejected) throw new Error(JSON.stringify(result));
    await asleep.promise;
    for (const id of [reagent.source_id, fixedId]) {
      const changed = { changes: [count(id)], ...audit };
      const blocked = { status: AdmissionStatus.Rejected, request_registered: false, error: { code: ApiErrorCode.ExperimentBusy,
        details: { task_id: result.record.task_id, source_ids: [id] } } };
      expect(await app.commitLabChanges(env.request(), changed)).toMatchObject(blocked);
      expect(await app.commitLabImport(env.request(), { format: LabFileFormat.Json, ...changed })).toMatchObject(blocked);
    }
    const { version, source_id, schema_version: _schema, ...old } = reagent;
    const capacity_ml = (old.capacity_ml ?? 0) + 1;
    const changedSource = { section: LabDataSchemaName.Sources as const, id: source_id, expected_version: version, value: { ...old, capacity_ml } };
    const held = { status: AdmissionStatus.Rejected, error: { code: ApiErrorCode.ExperimentBusy, details: { task_id: result.record.task_id, source_ids: [source_id] } } };
    expect(await app.commitLabChanges(env.request(), { changes: [changedSource], ...audit })).toMatchObject(held);
    const document = { ...baseline, data: { sources: sources.map(row => row.source_id === source_id ? { ...row, capacity_ml } : row) } };
    expect(await app.commitLabImport(env.request(), { format: LabFileFormat.Json, document, ...audit })).toMatchObject(held);
    expect(readBaseline).toHaveBeenCalledWith(baseline.export_id);
    expect(commit).not.toHaveBeenCalled();
    expect(await app.commitLabImport(env.request(), { format: LabFileFormat.Json, changes: [count(other.source_id)], ...audit })).toMatchObject({ status: AdmissionStatus.Accepted });
    waiting = false; release.resolve(); await app.drain();
    expect(env.writer.readTask(result.record.task_id!)?.value.status).toBe(TaskStatus.Succeeded);
    expect(await app.commitLabImport(env.request(), { format: LabFileFormat.Json, changes: [count(fixedId)], ...audit })).toMatchObject({ status: AdmissionStatus.Accepted });
    expect(commit).toHaveBeenCalledTimes(2);
  } finally { waiting = false; release.resolve(); await app.drain(); await env.close(); }
});
