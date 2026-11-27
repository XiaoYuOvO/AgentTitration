export enum EnableStatus {
  Confirmed = "CONFIRMED",
  Unknown = "UNKNOWN",
}
export enum ProbeRunState {
  Idle = "IDLE",
  Running = "RUNNING",
  Fault = "FAULT",
  Unknown = "UNKNOWN",
}
export enum CapabilityUnit {
  Step = "STEP",
  Us = "US",
  None = "NONE",
}
export enum ResultPresence {
  None = "NONE",
  NotStarted = "NOT_STARTED",
}
import { NativeOperation, type Board, type CapabilityResource, type Pump } from "./device.js";
import type { HomeFaultSample } from "./home-fault.js";
import type { DeepReadonly } from "./common.js";

export enum CommunicationState {
  Unsynced = "UNSYNCED",
  Synced = "SYNCED",
}
export enum MotionMode {
  Unarmed = "UNARMED",
  Idle = "IDLE",
  Running = "RUNNING",
  Aborting = "ABORTING",
  Halting = "HALTING",
  Hold = "HOLD",
  Fault = "FAULT",
}
export enum ReferenceKind {
  None = "NONE",
  Home = "HOME",
  Manual = "MANUAL",
  Unknown = "UNKNOWN",
}
export enum CounterSource {
  Command = "COMMAND",
  Encoder = "ENCODER",
  Unknown = "UNKNOWN",
}
export enum StopState {
  NotSent = "NOT_SENT",
  Sent = "SENT",
  Confirmed = "CONFIRMED",
  Unknown = "UNKNOWN",
}
export enum Effect {
  None = "N",
  Full = "F",
  Partial = "P",
  Unknown = "U",
}
export enum EvidenceBasis {
  Software = "SW",
  Board = "BOARD",
  Operator = "OPERATOR",
  Output = "OUTPUT",
  Unknown = "UNKNOWN",
}
export enum TerminalCode {
  Ok = "OK",
  Rejected = "REJECTED",
  Failed = "FAILED",
  Halted = "HALTED",
  Aborted = "ABORTED",
  Unknown = "UNKNOWN",
}
export type OrdinaryOperation = NativeOperation.Home | NativeOperation.MoveXy | NativeOperation.MoveZ | NativeOperation.PumpMove | NativeOperation.CameraMove | NativeOperation.RackMove | NativeOperation.Valve | NativeOperation.Parallel;
export type TargetOperation = OrdinaryOperation | NativeOperation.Abort | NativeOperation.Halt;
export enum OperationPhase {
  Pending = "PENDING",
  Running = "RUNNING",
  Aborting = "ABORTING",
  Halting = "HALTING",
  Terminal = "TERMINAL",
}

export type ResultHead = Readonly<{ reason: string; effect: Effect; basis: EvidenceBasis }>;
export type MovePayload = Readonly<{
  resource_version: number;
  requested_steps: number;
  sent_steps: number | null;
  board_delta: number | null;
}>;
export type MoveXyPayload = Readonly<{
  platform_version: number;
  dx_requested: number;
  dy_requested: number;
  dx_sent: number | null;
  dy_sent: number | null;
  xl_board_delta: number | null;
  xr_board_delta: number | null;
  y_board_delta: number | null;
}>;
export type ValvePayload = Readonly<{ valve_version: number; applied_us: number | null; settle_elapsed_ms: number }>;
export type HomePayload = Readonly<{
  platform_version: number;
  first_fault?: DeepReadonly<HomeFaultSample>;
  x_ref: ReferenceKind; x_est: number | null;
  y_ref: ReferenceKind; y_est: number | null;
  z_ref: ReferenceKind; z_est: number | null;
}>;
export type MemberResult = ResultHead & Readonly<{
  index: 0 | 1;
  phase: OperationPhase.Pending | OperationPhase.Running | OperationPhase.Halting | OperationPhase.Terminal;
  result_code: TerminalCode | ResultPresence.None | ResultPresence.NotStarted;
}> & (
  | Readonly<{ operation: NativeOperation.PumpMove; payload: MovePayload | null }>
  | Readonly<{ operation: NativeOperation.MoveXy; payload: MoveXyPayload | null }>
);
export type ParallelPayload = Readonly<{ count: 2; members: readonly [MemberResult, MemberResult] }>;
export type OrdinaryPayloadMap = {
  HOME: HomePayload;
  MXY: MoveXyPayload;
  MZ: MovePayload;
  PMOVE: MovePayload;
  CMOVE: MovePayload;
  RMOVE: MovePayload;
  VALVE: ValvePayload;
  PAR: ParallelPayload;
};
export type OrdinarySnapshot = {
  [O in OrdinaryOperation]: ResultHead & Readonly<{
    operation: O;
    phase: OperationPhase;
    result_code: TerminalCode | ResultPresence.None;
    payload: OrdinaryPayloadMap[O] | null;
  }>
}[OrdinaryOperation];
export type OriginalData<P> =
  | Readonly<{ reason: string; effect: Effect.None; basis: EvidenceBasis.Software }>
  | (ResultHead & Readonly<{ payload: P }>);
export type OrdinaryTargetFields = {
  [O in OrdinaryOperation]: Readonly<{
    target_id: number; target_operation: O; target_phase: OperationPhase;
    target_result_code: TerminalCode | ResultPresence.None; target_data: OriginalData<OrdinaryPayloadMap[O]>;
  }>
}[OrdinaryOperation];
export type HaltPayload = Readonly<{
  state_version: number;
  mode: MotionMode;
  b1_stop_state: StopState;
  b2_stop_state: StopState;
}> & (OrdinaryTargetFields | Readonly<{
  target_id: 0; target_operation: ResultPresence.None; target_phase: ResultPresence.None;
  target_result_code: ResultPresence.None; target_data: null;
}>);
export type AbortPayload = Readonly<{
  target_id: number;
  state_version: number;
  mode: MotionMode;
  pump: Pump;
  resource_version: number;
  b1_stop_state: StopState;
  b2_stop_state: StopState;
  requested_steps: number;
  executed_steps: number | null;
  target_phase: OperationPhase;
  target_result_code: TerminalCode | ResultPresence.None;
  target_data: OriginalData<MovePayload>;
}>;
export type SystemState = Readonly<{
  state_version: number;
  mode: MotionMode;
  armed: boolean;
  comm_state: CommunicationState;
  last_received_id: number;
  active_id: number;
  active_operation: OrdinaryOperation | ResultPresence.None;
  active_count: number;
  last_terminal_id: number;
  active_control_id: number;
  active_control_operation: NativeOperation.Abort | NativeOperation.Halt | ResultPresence.None;
  heartbeat_remaining_ms: number;
  fault_code: string;
}>;
export type ResourceState = Readonly<{
  state_version: number;
  resource_version: number;
  ref_kind: ReferenceKind;
  estimated_steps: number | null;
  board_steps: number | null;
  board_source: CounterSource;
  output_us: number | null;
  busy: boolean;
  age_ms: number;
  fault_code: string;
}>;
export type PlatformState = Readonly<{
  state_version: number;
  platform_version: number;
  x_ref: ReferenceKind; x_est: number | null;
  y_ref: ReferenceKind; y_est: number | null;
  z_ref: ReferenceKind; z_est: number | null;
  z_safe: boolean;
  z_stopped?: boolean;
}>;
export type SyncPayload = Pick<SystemState,
  "state_version" | "mode" | "comm_state" | "last_received_id" | "active_id" |
  "active_operation" | "active_count" | "last_terminal_id" | "active_control_id" | "active_control_operation"
> & Readonly<{
  challenge: string;
  firmware_version: string;
  profile_version: number;
  max_frame_bytes: number;
  max_parallel_members: number;
  heartbeat_timeout_ms: number;
  max_operation_ms: number;
}>;
export type HomeSearchGeometry = Readonly<{ search_steps: number; park_steps: number; margin_steps: number }>;
export type CapabilityPayload = Readonly<{
  page: number; next_page: number; resource: CapabilityResource; unit: CapabilityUnit;
  can_move: boolean; can_home: boolean; can_abort: boolean; can_halt: boolean;
  can_report_executed_steps: boolean; ref_required: boolean;
  min_position: number | null; max_position: number | null; max_delta: number | null;
  min_speed: number | null; max_speed: number | null; verified: boolean;
  home_search?: HomeSearchGeometry;
}>;
export type NativeResultPayloadMap = OrdinaryPayloadMap & {
  PING: Readonly<{ state_version: number; heartbeat_remaining_ms: number }>;
  CAPS: CapabilityPayload;
  STATE: SystemState | PlatformState | ResourceState;
  RESULT: TargetSnapshot;
  ARM: Readonly<{ state_version: number; mode: MotionMode }>;
  DISARM: Readonly<{ state_version: number; mode: MotionMode }>;
  REF: Readonly<{ resource_version: number; ref_kind: ReferenceKind; reference_steps: number | null }>;
  RECOVER: Readonly<{ state_version: number; mode: MotionMode }>;
  HALT: HaltPayload;
  ABORT: AbortPayload;
  PROBE: Readonly<{
    state_version: number; board: Board; run_state: ProbeRunState;
    counter_source: CounterSource;
    count0: number | null; count1: number | null; count2: number | null; count3: number | null; count4: number | null;
    driver_errors?: readonly number[];
  }>;
  ENABLE: Readonly<{ state_version: number; board: Board; enable_status: EnableStatus }>;
};
export type TargetPayloadMap = OrdinaryPayloadMap & { HALT: HaltPayload; ABORT: AbortPayload };
export type TargetSnapshot = {
  [O in TargetOperation]: Readonly<{
    target_id: number; operation: O; phase: OperationPhase;
    result_code: TerminalCode | ResultPresence.None; original_data: OriginalData<TargetPayloadMap[O]>;
  }>
}[TargetOperation];
export type NativeResult = {
  [O in NativeOperation]:
    | Readonly<{ operation: O; result_code: TerminalCode.Rejected; reason: string; effect: Effect.None; basis: EvidenceBasis.Software }>
    | (ResultHead & Readonly<{
        operation: O; result_code: Exclude<TerminalCode, TerminalCode.Rejected>; payload: NativeResultPayloadMap[O];
      }>)
}[NativeOperation];
