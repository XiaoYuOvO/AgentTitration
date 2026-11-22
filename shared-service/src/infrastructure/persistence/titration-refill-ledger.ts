import type { SavedVisionWindow } from "../../../../contracts/src/vision-window-commit.js";
import { TitrationStage } from "../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { RefillRequestPhase, RefillStage } from "../../../../contracts/src/titration-progress.js";
import { titrationRefillSettlementKey } from "../../../../contracts/src/titration-refill.js";
import { TitrationSegmentRequestContext, TitrationSegmentError } from "../../application/tasks/titration/titration-segment-context.js";
import { refillSelection } from "../../application/tasks/titration/titration-refill-preparation.js";
import { intakeDependencyVersions } from "../../application/actions/water-transfer-dependencies.js";
import { matchesSingleEvidence, matchesTitrationStep, titrationEntity } from "./business-titration-step.js";
import { TitrationIntakeError } from "../../application/tasks/titration/titration-intake-context.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import type { DurableReceipt } from "../../../../contracts/src/journal.js";
import type { SimulationBusinessDraft, SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import type { TitrationRefillDraft } from "../../../../contracts/src/titration-lifecycle-commit.js";
import type { SavedTitrationRefill } from "../../../../contracts/src/titration-refill.js";
import { isTitrationRefill } from "../../application/tasks/titration/titration-refill-commit.js";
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
  hasWindow(id: string): boolean { return this.windows.has(id); }
  has(key: string): boolean { return this.keys.has(key); }
  read(request_id: string): SavedTitrationRefill | null { const value = this.records.get(request_id); return value ? structuredClone(value) : null; }
  matches(state: TitrationRefillState, draft: TitrationRefillDraft): boolean {
    try {
      const payload = draft.payload, request = payload.request, window = state.windows.readLatestWindow(request.task_id);
      if (!window || !this.matchesWindow(state, draft, window)) return false;
      return this.matchesRefill(state, draft, window);
    } catch (error) {
      if (error instanceof TitrationIntakeError || error instanceof TitrationSegmentError) return false;
      throw error;
    }
  }
  private matchesWindow(state: TitrationRefillState, draft: TitrationRefillDraft, window: SavedVisionWindow): boolean {
    const { payload } = draft, { request } = payload;
    if (window.commit.commit_id !== payload.window_commit_id || !sameValue(window.commit.payload.binding, payload.binding)
      || this.hasRequest(request.request_id) || state.segments.hasRequest(request.request_id) || this.windows.has(payload.window_commit_id)) return false;
    if ([...state.entities.values()].some(entity => entity.entity_kind === EntityKind.Task && entity.value.inflight_unit !== null)) return false;
    return true;
  }
  private matchesRefill(state: TitrationRefillState, draft: TitrationRefillDraft, window: SavedVisionWindow): boolean {
    const { payload } = draft, { request } = payload;
    const task = titrationEntity(state.entities, EntityKind.Task, request.task_id), device = titrationEntity(state.entities, EntityKind.Device, payload.device_id);

    const inventories = [...state.entities.values()].filter(entity => entity.entity_kind === EntityKind.Inventory);
    const input = { task, device, inventories, window, request, now_ms: payload.now_ms };
    const context = TitrationSegmentRequestContext.create(input), node_id = payload.transfer_node_id;
    if (context.remaining !== null || node_id === context.progress.node_id || node_id === context.progress.transfer_progress?.node_id) return false;
    const { source, inventory, selected } = refillSelection(input, context), calibration = context.definition.snapshot.calibrations.SYRINGE;
    if (inventory.entity_id !== payload.inventory_id || inventory.version !== payload.expected_inventory_version) return false;
    if (!sameValue(draft.correlation, { task_id: request.task_id, action_id: request.action_id, vision_session_id: request.vision_session_id,
      request_id: request.request_id, logical_operation_id: request.logical_operation_id, operation_id: draft.correlation.operation_id })) return false;
    const dependencies = intakeDependencyVersions(device, [{ source_id: source.source_id, batch_id: source.batch_id, source_version: source.version,
      inventory_id: inventory.entity_id, inventory_version: inventory.version }]);
    return matchesSingleEvidence(draft.input_event_ids, draft.settlement_keys, window.receipt.event_id, titrationRefillSettlementKey(request.request_id))
      && matchesTitrationStep(task, draft.changes[0].replacement, payload.now_ms, { stage: TitrationStage.Refill, dose_epoch: null, refill_stage: RefillStage.Lift,
        refill_request: { request_id: request.request_id, logical_operation_id: request.logical_operation_id, dose_epoch: request.dose_epoch, phase: RefillRequestPhase.Refilling },
        dependency_versions: dependencies, transfer_progress: { stage: TransferStage.Lift, direction: TransferDirection.Aspirate,
          location: { kind: TransferLocationKind.Source, source_id: source.source_id }, selected_steps: selected.toString(), confirmed_steps: "0",
          source_id: source.source_id, batch_id: source.batch_id, calibration_id: calibration.calibration_id, calibration_version: calibration.version, node_id, pending_unit_id: null } });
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
