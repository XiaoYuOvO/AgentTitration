import { NativeOperation } from "./device.js";
import { WriteRejectionCode } from "./journal.js";
import { SegmentValidationPhase } from "./segment-validation.js";
import { DiagnosticEvidenceKind, DiagnosticView, type DiagnosticEvidence, type StorageDiagnostic } from "./storage-fault-diagnostics.js";

export const storageZh = {
  undurableEvidence: "未落盘证据", storagePending: "未记录", countUnknown: "未知", durableBoundary: "最后落盘序号", evidenceDropped: "已丢弃",
  storagePhase: "阶段", validationCode: "校验原因", receiptTarget: "目标原号", pumpRequested: "请求脉冲", pumpSent: "发送脉冲",
  pumpDelta: "板端增量", pumpExecuted: "执行脉冲", receiptEffect: "效果", receiptBasis: "依据", embeddedReceipt: "回执内原段",
  storageReconcile: "按通信代和 Pico 原号核对原段及停止回执。任务结算以权威日志为准。",
  [SegmentValidationPhase.Boundary]: "段边界检查", [SegmentValidationPhase.Observation]: "终态事实校验",
  [SegmentValidationPhase.Settlement]: "段结算", [SegmentValidationPhase.NextWindow]: "下一窗口校验",
};
export const storageEn: Record<keyof typeof storageZh, string> = {
  undurableEvidence: "Unpersisted evidence", storagePending: "Not recorded", countUnknown: "Unknown", durableBoundary: "Last durable sequence", evidenceDropped: "Dropped",
  storagePhase: "Phase", validationCode: "Validation cause", receiptTarget: "Target request", pumpRequested: "Requested pulses", pumpSent: "Sent pulses",
  pumpDelta: "Board delta", pumpExecuted: "Executed pulses", receiptEffect: "Effect", receiptBasis: "Basis", embeddedReceipt: "Embedded original receipt",
  storageReconcile: "Match the segment and stop receipts by communication generation and Pico request ID. Verify settlement in the authoritative journal.",
  [SegmentValidationPhase.Boundary]: "Segment boundary", [SegmentValidationPhase.Observation]: "Terminal evidence validation",
  [SegmentValidationPhase.Settlement]: "Segment settlement", [SegmentValidationPhase.NextWindow]: "Next window validation",
};
type Translate = (key: keyof typeof storageZh) => string;
const phases = Object.values(SegmentValidationPhase), rejections = Object.values(WriteRejectionCode);
export function storageFaultText(fault: NonNullable<Extract<StorageDiagnostic, { view: DiagnosticView.Records }>["fault"]>, t: Translate) {
  const phase = phases.find(value => value === fault.phase);
  const causeText = rejections.some(code => code === fault.code) ? t("validationCode") + " " + (fault.validation_code ?? t("storagePending")) : null;
  const label = phase ? t(phase) + " (" + phase + ")" : fault.phase ?? t("storagePending");
  return [fault.code, t("storagePhase") + " " + label, causeText, fault.write_outcome,
    t("durableBoundary") + " " + (fault.last_durable_boundary ? "#" + fault.last_durable_boundary.record_seq : t("storagePending"))].filter(Boolean).join(" · ");
}
function field(t: Translate, label: Parameters<Translate>[0], value: string | number | null | undefined) {
  const text = value === undefined ? t("storagePending") : value ?? t("countUnknown");
  return t(label) + " " + text;
}
function pumpEvidence(row: DiagnosticEvidence, t: Translate) {
  const fields = [row.pump, field(t, "pumpRequested", row.requested_steps)];
  if (row.kind === DiagnosticEvidenceKind.SendIntent) return fields;
  fields.push(field(t, "receiptEffect", row.effect), field(t, "receiptBasis", row.basis));
  if (row.operation === NativeOperation.PumpMove) return [...fields, field(t, "pumpSent", row.sent_steps), field(t, "pumpDelta", row.board_delta)];
  fields.push(field(t, "pumpExecuted", row.executed_steps));
  const target = row.target_receipt;
  if (target) fields.push(t("embeddedReceipt") + " " + target.result_code, field(t, "receiptEffect", target.effect), field(t, "receiptBasis", target.basis));
  if (target?.counts) fields.push(field(t, "pumpRequested", target.counts.requested_steps), field(t, "pumpSent", target.counts.sent_steps), field(t, "pumpDelta", target.counts.board_delta));
  return fields;
}
export function storageEvidenceText(row: DiagnosticEvidence, t: Translate) {
  const target = row.target_id !== null ? t("receiptTarget") + " #" + row.target_id :
    row.operation === NativeOperation.Abort ? field(t, "receiptTarget", undefined) : undefined;
  const pump = row.operation === NativeOperation.PumpMove || row.operation === NativeOperation.Abort;
  return [row.kind, row.operation, row.observation_kind, row.result_code, row.pico_request_id !== null && "Pico #" + row.pico_request_id, target,
    ...(pump ? pumpEvidence(row, t) : []), row.b1_stop_state && "B1 " + row.b1_stop_state, row.b2_stop_state && "B2 " + row.b2_stop_state,
    row.operation_id, row.communication_generation].filter(Boolean).join(" · ");
}
