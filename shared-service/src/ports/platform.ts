import { WriteOutcome } from "../../../contracts/src/journal.js";
export enum ProcessLaunchStatus {
  Launched = "launched",
  LaunchError = "launch_error",
}
export enum RuntimeReleaseStatus {
  Released = "released",
  IdentityMismatch = "identity_mismatch",
  PlatformError = "platform_error",
}
export enum RuntimeAcquireStatus {
  Owned = "owned",
  Occupied = "occupied",
  AccessDenied = "access_denied",
  NotFound = "not_found",
  UnsupportedFilesystem = "unsupported_filesystem",
  PlatformError = "platform_error",
}
export enum PublicationMode {
  CreateOnly = "create_only",
  ReplaceExisting = "replace_existing",
}
export enum FileOpenMode {
  ReadArtifact = "read_artifact",
  ReadSegment = "read_segment",
  Read = "read",
  Append = "append",
}
export enum PublicationStatus {
  Retired = "retired",
  Published = "published",
  Unchanged = "unchanged",
  Uncertain = "uncertain",
}
export enum FileStatus {
  Ok = "ok",
  Fault = "fault",
}
import type { RuntimeDirectoryIdentity } from "../../../contracts/src/runtime.js";

export type RuntimePath = string;
export type PlatformFault = Readonly<{
  operation: string;
  phase: string;
  code: string;
  platform_code: string | number | null;
  message: string;
  write_outcome: WriteOutcome;
}>;
export type FileResult<T> = Readonly<{ status: FileStatus.Ok; value: T }> | Readonly<{ status: FileStatus.Fault; error: PlatformFault }>;
export type FileHandle = Readonly<{ id: symbol }>;
export type RuntimeLease = Readonly<{ id: symbol; identity: RuntimeDirectoryIdentity }>;
export type PublicationResult = Readonly<{
  status: PublicationStatus;
  error: PlatformFault | null;
}>;
export type PublicationSourceExpectation = Readonly<{ byte_length: number; sha256: string }>;
export type CreateOnlyPublicationInput = Readonly<{ source_path: RuntimePath; target_path: RuntimePath; expected_source?: PublicationSourceExpectation }>;
export interface CreateOnlyPublicationPort {
  publishCreateOnly(input: CreateOnlyPublicationInput): Promise<PublicationResult>;
}
export interface AtomicFilePort {
  createExclusive(path: RuntimePath): Promise<FileResult<FileHandle>>;
  openExisting(path: RuntimePath, mode: FileOpenMode): Promise<FileResult<FileHandle>>;
  read(handle: FileHandle, input: Readonly<{ offset: number; max_bytes: number }>): Promise<FileResult<Readonly<{ bytes: Uint8Array; eof: boolean }>>>;
  appendFull(handle: FileHandle, input: Readonly<{ expected_offset: number; bytes: Uint8Array }>): Promise<FileResult<Readonly<{ start_offset: number; end_offset: number }>>>;
  sync(handle: FileHandle): Promise<FileResult<void>>;
  close(handle: FileHandle): Promise<FileResult<void>>;
  publishPrepared(input: Readonly<{
    source_path: RuntimePath; target_path: RuntimePath; mode: PublicationMode;
  }>): Promise<PublicationResult>;
}
export type AcquireRuntimeResult =
  | Readonly<{ status: RuntimeAcquireStatus.Owned; lease: RuntimeLease }>
  | Readonly<{
      status: RuntimeAcquireStatus.Occupied | RuntimeAcquireStatus.AccessDenied | RuntimeAcquireStatus.NotFound | RuntimeAcquireStatus.UnsupportedFilesystem | RuntimeAcquireStatus.PlatformError;
      message: string; platform_code: string | number | null;
    }>;
export interface RuntimeOwnershipPort {
  acquire(runtime: string): Promise<AcquireRuntimeResult>;
  release(lease: RuntimeLease): Promise<Readonly<{
    status: RuntimeReleaseStatus; message: string | null;
  }>>;
}
export interface ProcessPort {
  launchDetached(input: Readonly<{
    node_executable: string; service_entry: string; args: readonly string[];
    cwd: string; diagnostic_target: string;
  }>): Promise<Readonly<{ status: ProcessLaunchStatus.Launched; pid: number }> | Readonly<{ status: ProcessLaunchStatus.LaunchError; code: string; message: string }>>;
}
