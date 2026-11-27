import { TransferLocationKind } from "../../../contracts/src/action-subprogress.js";
import type { TransferPositionRequest } from "../../../contracts/src/action-subprogress.js";
import { DeviceResource } from "../../../contracts/src/device.js";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import type { Source } from "../../../contracts/src/plan.js";
import { SourceContainerKind } from "../../../contracts/src/sources.js";
import { layoutAxes } from "./axis.js";
import type { Axis, AxisValidationIssue, AxisValidationResult, Axes } from "./axis.js";
import { findUnique, immutableCopy } from "./collections.js";

export enum TransferLocationErrorCode {
  InvalidRequest = "invalid_request", UnavailableLocation = "unavailable_location", InvalidPosition = "invalid_position",
  BottomReferenceChanged = "bottom_reference_changed",
}
export class TransferLocationError extends Error {
  readonly issues: readonly AxisValidationIssue[];
  constructor(readonly code: TransferLocationErrorCode, issues: readonly AxisValidationIssue[] = []) {
    super(code); this.name = "TransferLocationError"; this.issues = immutableCopy(issues);
  }
}
export type ResolvedTransferPosition = Readonly<{ location: TransferPositionRequest; x_steps: number; y_steps: number; z_steps: number }>;
export function lateralTravelZ(zSteps: number, limit: number) { return Math.min(zSteps, limit); }
type Locations = { readonly [K in TransferLocationKind]: Extract<TransferPositionRequest, { kind: K }> };
type Coordinates = Readonly<{ x: bigint; y: bigint; z: bigint }>;
function available<T>(value: T | undefined): T {
  if (value === undefined) throw new TransferLocationError(TransferLocationErrorCode.UnavailableLocation);
  return value;
}
class LocationContext {
  private constructor(readonly snapshot: SimulationSnapshot, readonly request: TransferPositionRequest, readonly axes: Axes) {
    Object.freeze(this);
  }
  static create(snapshot: SimulationSnapshot, request: TransferPositionRequest, axes: Axes): LocationContext {
    if (request.kind === TransferLocationKind.Source && request.depth_z !== undefined && !(Number.isFinite(request.depth_z) && request.depth_z >= 0)) {
      throw new TransferLocationError(TransferLocationErrorCode.InvalidRequest);
    }
    return new LocationContext(snapshot, immutableCopy(request), axes);
  }
  unwrap<T>(result: AxisValidationResult<T>): T {
    if (!result.valid) throw new TransferLocationError(TransferLocationErrorCode.InvalidPosition, result.issues);
    return result.value;
  }
  coordinate(axis: Axis, value: number): bigint { return this.unwrap(axis.parseCoordinate(value)); }
  point(x: number, y: number, depth: number): Coordinates {
    return { x: this.coordinate(this.axes.X, x), y: this.coordinate(this.axes.Y, y), z: this.coordinate(this.axes.Z, depth) };
  }
  position(axis: Axis, value: bigint): number { return Number(this.unwrap(axis.validatePosition(value)).target_steps); }
  depth(value: bigint): number { return Number(this.unwrap(this.axes.Z.validateDepth(value)).target_steps); }
}
abstract class LocationResolver<K extends TransferLocationKind> {
  abstract coordinates(request: Locations[K], context: LocationContext): Coordinates;
}
class SourceLocationResolver extends LocationResolver<TransferLocationKind.Source> {
  override coordinates(request: Locations[TransferLocationKind.Source], context: LocationContext): Coordinates {
    const source = available(findUnique(context.snapshot.sources, entry => entry.source_id === request.source_id));
    if (!source.active || source.kind !== SourceContainerKind.Grid) throw new TransferLocationError(TransferLocationErrorCode.UnavailableLocation);
    const { source_grid: grid } = context.snapshot.layout, { X: x, Y: y } = context.axes;
    return {
      x: context.coordinate(x, grid.origin.x) + BigInt(source.grid.x) * context.coordinate(x, grid.x_vector.x)
        + BigInt(source.grid.y) * context.coordinate(x, grid.y_vector.x),
      y: context.coordinate(y, grid.origin.y) + BigInt(source.grid.x) * context.coordinate(y, grid.x_vector.y)
        + BigInt(source.grid.y) * context.coordinate(y, grid.y_vector.y),
      z: request.depth_z === undefined ? 0n : context.coordinate(context.axes.Z, request.depth_z),
    };
  }
}
class TargetLocationResolver extends LocationResolver<TransferLocationKind.Target> {
  override coordinates(request: Locations[TransferLocationKind.Target], context: LocationContext): Coordinates {
    const target = available(findUnique(context.snapshot.layout.targets, entry => entry.tube_id === request.tube_id));
    return context.point(target.x, target.y, target.depth_z);
  }
}
class WasteLocationResolver extends LocationResolver<TransferLocationKind.Waste> {
  override coordinates(request: Locations[TransferLocationKind.Waste], context: LocationContext): Coordinates {
    const waste = available(findUnique(context.snapshot.layout.waste_positions, entry => entry.waste_id === request.waste_id));
    return context.point(waste.x, waste.y, waste.depth_z);
  }
}
const resolvers: { readonly [K in TransferLocationKind]: LocationResolver<K> } = Object.freeze({
  [TransferLocationKind.Source]: new SourceLocationResolver(), [TransferLocationKind.Target]: new TargetLocationResolver(),
  [TransferLocationKind.Waste]: new WasteLocationResolver(),
});
function coordinates<K extends TransferLocationKind>(kind: K, request: Locations[K], context: LocationContext): Coordinates {
  return resolvers[kind].coordinates(request, context);
}
export function transferSourcePosition(source_id: string, source: Source): Locations[TransferLocationKind.Source] {
  return "depth_z" in source ? { kind: TransferLocationKind.Source, source_id, depth_z: source.depth_z }
    : { kind: TransferLocationKind.Source, source_id, ...(source.immersion_mm === undefined ? {} : { immersion_mm: source.immersion_mm }) };
}

export function liquidSurfaceSteps(snapshot: SimulationSnapshot, source: SimulationSnapshot["sources"][number], immersion = 1): number {
  const geometry = snapshot.z_geometry, coefficient = snapshot.z_mm_per_step, profile = snapshot.resource_profiles.Z;
  const surface = snapshot.layout.fixture_use?.liquids.find(row => row.source_id.toLowerCase() === source.source_id.toLowerCase()
    && row.x === source.grid?.x && row.y === source.grid?.y);
  if (!surface || geometry?.bottom_tip_mm == null || !coefficient || !Number.isFinite(immersion) || immersion <= 0)
    throw new TransferLocationError(TransferLocationErrorCode.UnavailableLocation);
  if ((snapshot.hardware_verified || geometry.bottom_reference_steps !== undefined) && geometry.bottom_reference_steps !== profile.max_position)
    throw new TransferLocationError(TransferLocationErrorCode.BottomReferenceChanged);
  const bottom = profile.max_position, target = Math.round(bottom - (surface.surface_mm - immersion - geometry.bottom_tip_mm) / coefficient);
  if (!Number.isSafeInteger(target) || target < profile.min_position || target > bottom)
    throw new TransferLocationError(TransferLocationErrorCode.InvalidPosition);
  return target;
}
export function resolveTransferPosition(snapshot: SimulationSnapshot, request: TransferPositionRequest, axes: Axes = layoutAxes(snapshot)): ResolvedTransferPosition {
  const context = LocationContext.create(snapshot, request, axes), location = context.request;
  const target = coordinates(location.kind, location, context);
  const z_steps = location.kind === TransferLocationKind.Source && location.depth_z === undefined
    ? liquidSurfaceSteps(snapshot, available(snapshot.sources.find(row => row.source_id === location.source_id)), location.immersion_mm)
    : context.depth(target.z);
  return Object.freeze({ location, x_steps: context.position(context.axes[DeviceResource.X], target.x),
    y_steps: context.position(context.axes[DeviceResource.Y], target.y), z_steps });
}
