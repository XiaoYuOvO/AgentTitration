import { LabDataSchemaName, type LabDataRow } from "../../../contracts/src/lab-data.js";
import { CatalogQuerySchema } from "../../../contracts/src/lab-catalog-query.js";
import type { Layout } from "../../../contracts/src/layout.js";
import type { CatalogPage, CatalogQuery, CatalogSection } from "../../../contracts/src/lab-catalog-query.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import type { Principal } from "../../../contracts/src/runtime.js";
import { QueryStatus, ServiceCapability, ServiceOperation } from "../../../contracts/src/service-requests.js";
import type { QueryResult } from "../../../contracts/src/service-requests.js";
import { createValidator } from "../../../contracts/src/validation.js";
import type { LayoutQueryOptions } from "./service-layout-query.js";
import { ServiceQuery } from "./service-query.js";

import { nominalMlDisplay } from "../domain/numeric.js";

export type PublishedLabRecords = { readonly [S in CatalogSection]: Readonly<{ rows: LabDataRow<S>[]; hash: string }> } & {
  readonly layout: Readonly<{ record: Layout; hash: string; required_waste_ids: readonly string[] }>;
};
const validate = createValidator(CatalogQuerySchema);
const reject = (code: ApiErrorCode, message: string): QueryResult<never> =>
  ({ status: QueryStatus.Rejected, error: { code, message, details: null } });

type Range = { offset: number; end: number; next_cursor: string | null };
function select<T>(rows: T[], key: keyof T, range: Range, id?: string): T[] {
  const items = id === undefined ? rows.slice(range.offset, range.end) : rows.filter(row => String(row[key]).toLowerCase() === id);
  return structuredClone(items);
}
const sections = {
  [LabDataSchemaName.Drugs]: (catalog, range, id) => ({ section: LabDataSchemaName.Drugs,
    items: select(catalog.drugs.rows, "drug_id", range, id), next_cursor: range.next_cursor }),
  [LabDataSchemaName.Batches]: (catalog, range, id) => ({ section: LabDataSchemaName.Batches,
    items: select(catalog.batches.rows, "batch_id", range, id), next_cursor: range.next_cursor }),
  [LabDataSchemaName.Sources]: (catalog, range, id) => ({ section: LabDataSchemaName.Sources,
    items: select(catalog.sources.rows, "source_id", range, id), next_cursor: range.next_cursor }),
  [LabDataSchemaName.Inventory]: (catalog, range, id) => ({ section: LabDataSchemaName.Inventory,
    items: select(catalog.inventory.rows, "source_id", range, id).map(row => {
      const reserved_ml = nominalMlDisplay(row.reserved);
      return row.remaining === null ? { ...row, remaining_ml: null, reserved_ml } : { ...row, remaining_ml: nominalMlDisplay(row.remaining), reserved_ml };
    }), next_cursor: range.next_cursor }),
} satisfies Record<CatalogSection, (catalog: PublishedLabRecords, range: Range, id?: string) => CatalogPage>;

export class ServiceCatalogQuery extends ServiceQuery<ServiceOperation.CatalogGet> {
  override execute(principal: Principal, input: CatalogQuery): QueryResult<CatalogPage> {
    const denied = this.options.authorize(principal, ServiceCapability.TaskRead);
    if (denied) return { status: QueryStatus.Rejected, error: denied };
    const checked = validate(input);
    if (!checked.valid) return reject(ApiErrorCode.InvalidRequest, "来源目录查询参数无效。");
    const catalog = this.options.catalog?.(), pagination = this.options.pagination;
    if (!catalog || !pagination) return reject(ApiErrorCode.StorageUnavailable, "当前来源目录不可用。");
    const query = checked.value, section = query.section;
    if ("id" in query) return this.detail(catalog, section, query.id);
    const scope = JSON.stringify([ServiceOperation.CatalogGet, this.options.service_instance_id, principal.purpose,
      principal.credential_version, section, catalog[section].hash]);
    return this.page(catalog, query, pagination, scope);
  }

  private detail(catalog: PublishedLabRecords, section: CatalogSection, id: string): QueryResult<CatalogPage> {
    const data = sections[section](catalog, { offset: 0, end: 0, next_cursor: null }, id.toLowerCase());
    if (!data.items.length) return reject(ApiErrorCode.NotFound, "目录记录不存在。");
    if (data.items.length > 1) return reject(ApiErrorCode.InvalidConfiguration, "目录记录身份重复。");
    return { status: QueryStatus.Ok, data };
  }

  private page(catalog: PublishedLabRecords, query: Exclude<CatalogQuery, { id: string }>, pagination: LayoutQueryOptions, scope: string): QueryResult<CatalogPage> {
    const { section, limit = pagination.page_default } = query;
    if (limit > pagination.page_max) return reject(ApiErrorCode.InvalidRequest, "目录查询超过单页上限。");
    const offset = query.cursor === undefined ? 0 : pagination.cursor.decode(scope, query.cursor);
    if (offset === null) return reject(ApiErrorCode.InvalidRequest, "目录游标无效或已失效。");
    const end = offset + limit, next_cursor = end < catalog[section].rows.length ? pagination.cursor.encode(scope, end) : null;
    return { status: QueryStatus.Ok, data: sections[section](catalog, { offset, end, next_cursor }, undefined) };
  }
}
