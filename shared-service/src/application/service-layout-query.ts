import { UNASSIGNED_SOURCE_ID, type Layout } from "../../../contracts/src/layout.js";
import { LayoutGetInputSchema, PageInputSchema } from "../../../contracts/src/layout-query.js";
import type { LayoutGetInput, LayoutPage } from "../../../contracts/src/layout-query.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import type { Principal } from "../../../contracts/src/runtime.js";
import { QueryStatus, ServiceCapability, ServiceOperation } from "../../../contracts/src/service-requests.js";
import type { QueryResult } from "../../../contracts/src/service-requests.js";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import { createValidator, type ValidationResult } from "../../../contracts/src/validation.js";
import { ServiceQuery } from "./service-query.js";

export type LayoutReadSnapshot = Pick<SimulationSnapshot, "layout" | "sources" | "content_hash"> & { bindings: Layout["fixed_source_bindings"]; required_waste_ids: readonly string[] };
function rejected(code: ApiErrorCode, message: string): QueryResult<never> {
  return { status: QueryStatus.Rejected, error: { code, message, details: null } };
}
function page(snapshot: LayoutReadSnapshot, offset: number, limit: number) {
  const { sources, bindings, layout } = snapshot;
  const { targets, camera_positions, waste_positions, ...geometry } = layout;
  let start = 0;
  const slice = <T>(items: readonly T[]) => {
    const first = Math.max(0, offset - start), end = Math.max(0, offset + limit - start);
    start += items.length;
    return items.slice(first, end);
  };
  const selectedSources = slice(sources);
  const assigned = (id: string | null) => id === UNASSIGNED_SOURCE_ID ? null : id;
  const fixed_source_bindings = { valve_water: assigned(bindings.valve_water), syringe_clean: assigned(bindings.syringe_clean),
    water_pump: assigned(bindings.water_pump), uv_pump: assigned(bindings.uv_pump) };
  const selectedLayout = { ...geometry, fixed_source_bindings,
    targets: slice(targets), camera_positions: slice(camera_positions), waste_positions: slice(waste_positions) };
  return { sources: selectedSources, layout: selectedLayout, required_waste_ids: [...new Set(snapshot.required_waste_ids.map(id => id.toLowerCase()))], total: start };
}

export interface LayoutCursorCodec {
  encode(scope: string, offset: number): string;
  decode(scope: string, cursor: string): number | null;
}
export type LayoutQueryOptions = Readonly<{ page_default: number; page_max: number; cursor: LayoutCursorCodec }>;

abstract class LayoutQuery<K extends ServiceOperation.LayoutGet | ServiceOperation.LabLayoutGet> extends ServiceQuery<K> {
  protected abstract readonly operation: K;
  protected abstract readonly validate: (input: unknown) => ValidationResult<LayoutGetInput>;
  protected abstract snapshot(task_id: string | null): LayoutReadSnapshot | null | undefined;

  override execute(principal: Principal, input: LayoutGetInput): QueryResult<LayoutPage> {
    const denied = this.options.authorize(principal, ServiceCapability.TaskRead);
    if (denied) return { status: QueryStatus.Rejected, error: denied };
    const checked = this.validate(input);
    if (!checked.valid) return rejected(ApiErrorCode.InvalidRequest, "布局查询参数无效。");
    const config = this.options.pagination;
    if (!config) return rejected(ApiErrorCode.InvalidConfiguration, "当前布局查询不可用。");
    const { page_default, page_max } = config;
    const { limit = page_default, cursor } = checked.value;
    if (limit > page_max) return rejected(ApiErrorCode.InvalidRequest, "布局页条数超出允许范围。");
    const task_id = checked.value.task_id?.toLowerCase() ?? null;
    const snapshot = this.snapshot(task_id);
    if (snapshot === null) return rejected(ApiErrorCode.NotFound, "任务不存在。");
    if (snapshot === undefined) return rejected(ApiErrorCode.InvalidConfiguration, "当前布局不可用。");
    return this.readPage(config.cursor, principal, task_id, snapshot, limit, cursor);
  }

  private readPage(codec: LayoutCursorCodec, principal: Principal, task_id: string | null, snapshot: LayoutReadSnapshot, limit: number,
    cursor?: string): QueryResult<LayoutPage> {
    const scope = JSON.stringify([this.operation, this.options.service_instance_id, principal.purpose, principal.credential_version, task_id, snapshot.content_hash]);
    const offset = cursor === undefined ? 0 : codec.decode(scope, cursor);
    if (offset === null) return rejected(ApiErrorCode.InvalidRequest, "布局游标无效或已失效。");
    const { total, ...data } = page(snapshot, offset, limit), next = offset + limit;
    return { status: QueryStatus.Ok, data: { task_id, ...structuredClone(data), next_cursor: next < total ? codec.encode(scope, next) : null } };
  }
}

export class ServiceLayoutQuery extends LayoutQuery<ServiceOperation.LayoutGet> {
  protected override readonly operation = ServiceOperation.LayoutGet;
  protected override readonly validate = createValidator(LayoutGetInputSchema);
  protected override snapshot(task_id: string | null): LayoutReadSnapshot | null | undefined {
    let snapshot: SimulationSnapshot;
    if (task_id !== null) {
      const fixed = this.options.store.readTask(task_id)?.value.snapshot;
      if (!fixed) return null;
      snapshot = fixed;
    } else {
      try { snapshot = this.options.resources().snapshot; }
      catch { return undefined; }
    }
    const { pre_clean, post_clean, standalone_clean } = snapshot.actions;
    return { ...snapshot, required_waste_ids: [pre_clean.waste_id, post_clean.waste_id, standalone_clean.waste_id] };
  }
}

export class LabLayoutQuery extends LayoutQuery<ServiceOperation.LabLayoutGet> {
  protected override readonly operation = ServiceOperation.LabLayoutGet;
  protected override readonly validate = createValidator(PageInputSchema);
  protected override snapshot(): LayoutReadSnapshot | undefined {
    const catalog = this.options.catalog?.();
    if (!catalog) return undefined;
    const { record: layout, hash: content_hash, required_waste_ids } = catalog.layout;
    return { layout, bindings: layout.fixed_source_bindings, sources: catalog.sources.rows, content_hash, required_waste_ids };
  }
}
