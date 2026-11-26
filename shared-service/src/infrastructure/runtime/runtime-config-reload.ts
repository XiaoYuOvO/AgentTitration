import { isDeepStrictEqual } from "node:util";
import { ApiErrorCode, type ApiError } from "../../../../contracts/src/runtime.js";
import type { ConfigReloadReceipt, ServiceConfig } from "../../../../contracts/src/service-config.js";
import { JournalReadFailure, type JournalReadPort } from "../persistence/journal-segment-types.js";
import { loadServiceSettings } from "./runtime-configuration.js";

export class RuntimeConfigReload {
  revision = 1;
  constructor(private readonly files: JournalReadPort, private readonly current: ServiceConfig, private readonly published: (timerChanged: boolean) => void) {}

  async prepare(expected: number): Promise<ApiError | (() => ConfigReloadReceipt)> {
    if (expected !== this.revision) return { code: ApiErrorCode.PreconditionFailed, message: "生效配置版本已变化。", details: { config_revision: this.revision } };
    let candidate: ServiceConfig;
    try { candidate = await loadServiceSettings(this.files); }
    catch (cause) { return { code: cause instanceof JournalReadFailure ? ApiErrorCode.StorageUnavailable : ApiErrorCode.InvalidConfiguration,
      message: "候选配置读取或校验失败。", details: null }; }
    if (isDeepStrictEqual(candidate, this.current)) return () => ({ config_revision: this.revision, changed: false });
    const { page_default, page_max, request_records, emergency_records, import_bytes, import_records } = candidate.limits;
    const { detail_retention_days, maintenance_interval_ms } = candidate.persistence;
    const limits = { ...this.current.limits, page_default, page_max, request_records, emergency_records, import_bytes, import_records };
    const persistence = { ...this.current.persistence, detail_retention_days, maintenance_interval_ms };
    const { recording_defaults: _dropped, ...mediaBase } = this.current.media;
    const media = candidate.media.recording_defaults === undefined ? mediaBase : { ...mediaBase, recording_defaults: candidate.media.recording_defaults };
    const { mcp_field_submit_enabled: _previousFieldSubmit, ...accessBase } = this.current.access;
    const { mcp_field_submit_enabled } = candidate.access;
    const access = mcp_field_submit_enabled === undefined ? accessBase : { ...accessBase, mcp_field_submit_enabled };
    if (!isDeepStrictEqual({ ...this.current, limits, persistence, media, access }, candidate)) {
      return { code: ApiErrorCode.PreconditionFailed, message: "候选配置包含当前无法热重载的设置。", details: null };
    }
    if (!Number.isSafeInteger(this.revision + 1)) return { code: ApiErrorCode.PreconditionFailed, message: "生效配置版本已达上限。", details: null };
    return () => {
      const timerChanged = this.current.persistence.maintenance_interval_ms !== maintenance_interval_ms;
      this.current.limits = limits;
      this.current.persistence = persistence;
      this.current.media = media;
      this.current.access = access;
      this.revision++;
      this.published(timerChanged);
      return { config_revision: this.revision, changed: true };
    };
  }
}
