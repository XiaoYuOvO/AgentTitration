import { TitrationIntakeError } from "../../application/tasks/titration/titration-intake-context.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import type { DurableReceipt } from "../../../../contracts/src/journal.js";
import type { SimulationBusinessDraft, SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import type { TitrationRefillDraft } from "../../../../contracts/src/titration-lifecycle-commit.js";
import type { SavedTitrationRefill } from "../../../../contracts/src/titration-refill.js";
import { isTitrationRefill, prepareTitrationRefillCommit } from "../../application/tasks/titration/titration-refill-commit.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import type { TitrationSegmentLedger } from "./titration-segment-ledger.js";
import type { TitrationVisionState } from "./vision-ready-ledger.js";

export type TitrationRefillState = Readonly<{ entities: ReadonlyMap<string, SimulationBusinessEntity>;
  windows: Pick<TitrationVisionState, "readLatestWindow">; segments: Pick<TitrationSegmentLedger, "read" | "hasRequest"> }>;
export class TitrationRefillLedger {
  private retiredRequests = new Set<string>();
  hasRequest(id: string) { return this.retiredRequests.has(id) || this.records.has(id); }
  private records = new Map<string, SavedTitrationRefill>();
  private windows = new Set<string>();
  private keys = new Set<string>();
  has(key: string): boolean { return this.keys.has(key); }
  read(request_id: string): SavedTitrationRefill | null { const value = this.records.get(request_id); return value ? structuredClone(value) : null; }
  matches(state: TitrationRefillState, draft: TitrationRefillDraft): boolean {
    try {
      const payload = draft.payload, request = payload.request, window = state.windows.readLatestWindow(request.task_id);
      if (!window || window.commit.commit_id !== payload.window_commit_id || !sameValue(window.commit.payload.binding, payload.binding)
        || this.hasRequest(request.request_id) || state.segments.hasRequest(request.request_id) || this.windows.has(payload.window_commit_id)) return false;
      if ([...state.entities.values()].some(entity => entity.entity_kind === EntityKind.Task && entity.value.inflight_unit !== null)) return false;
      const task = state.entities.get(`task/${request.task_id}`), device = state.entities.get(`device/${payload.device_id}`);
      if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device) return false;
      const inventories = [...state.entities.values()].filter(entity => entity.entity_kind === EntityKind.Inventory);
      return sameValue(draft, prepareTitrationRefillCommit({ task, device, inventories, window, request, now_ms: payload.now_ms }, {
        request, commit_id: draft.commit_id, operation_id: draft.correlation.operation_id, transfer_node_id: payload.transfer_node_id, now_ms: payload.now_ms }));
    } catch (error) {
      if (error instanceof TitrationIntakeError) return false;
      throw error;
    }
  }
  remember(draft: SimulationBusinessDraft, receipt: DurableReceipt): void {
    if (!isTitrationRefill(draft)) return;
    this.records.set(draft.payload.request.request_id, immutableCopy({ segment_accepted: false, commit: draft, receipt }));
    this.windows.add(draft.payload.window_commit_id); for (const key of draft.settlement_keys) this.keys.add(key);
  }
  checkpoint(expired: ReadonlySet<string>) {
    return {
      retiredRequests: [...this.retiredRequests, ...[...this.records].filter(([, entry]) => expired.has(entry.commit.correlation.task_id)).map(([id]) => id)],
      records: [...this.records].filter(([, entry]) => !expired.has(entry.commit.correlation.task_id)),
      windows: [...this.windows],
      keys: [...this.keys],
    };
  }
  restore(saved: ReturnType<TitrationRefillLedger["checkpoint"]>): void {
    this.retiredRequests = new Set(saved.retiredRequests);
    this.records = new Map(saved.records);
    this.windows = new Set(saved.windows);
    this.keys = new Set(saved.keys);
  }
  fork(): TitrationRefillLedger {
    const copy = new TitrationRefillLedger(); copy.retiredRequests = new Set(this.retiredRequests); copy.records = new Map(this.records);
    copy.windows = new Set(this.windows); copy.keys = new Set(this.keys); return copy;
  }
}
