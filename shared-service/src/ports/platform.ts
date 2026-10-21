import type { RuntimeDirectoryIdentity } from "../../../contracts/src/runtime.js";

export type RuntimePath = string;
export type PlatformFault = Readonly<{
  operation: string;
  phase: string;
  code: string;
  platform_code: string | number | null;
  message: string;
  write_outcome: "not_started" | "uncertain";
}>;
export type FileResult<T> = Readonly<{ status: "ok"; value: T }> | Readonly<{ status: "fault"; error: PlatformFault }>;
export type FileHandle = Readonly<{ id: symbol }>;
export type RuntimeLease = Readonly<{ id: symbol; identity: RuntimeDirectoryIdentity }>;
export type PublicationResult = Readonly<{
  status: "published" | "unchanged" | "uncertain";
  error: PlatformFault | null;
}>;
export interface AtomicFilePort {
  createExclusive(path: RuntimePath): Promise<FileResult<FileHandle>>;
  openExisting(path: RuntimePath, mode: "read" | "append"): Promise<FileResult<FileHandle>>;
  read(handle: FileHandle, input: Readonly<{ offset: number; max_bytes: number }>): Promise<FileResult<Readonly<{ bytes: Uint8Array; eof: boolean }>>>;
  appendFull(handle: FileHandle, input: Readonly<{ expected_offset: number; bytes: Uint8Array }>): Promise<FileResult<Readonly<{ start_offset: number; end_offset: number }>>>;
  sync(handle: FileHandle): Promise<FileResult<void>>;
  close(handle: FileHandle): Promise<FileResult<void>>;
  publishPrepared(input: Readonly<{
    source_path: RuntimePath; target_path: RuntimePath; mode: "create_only" | "replace_existing";
  }>): Promise<PublicationResult>;
}
export type AcquireRuntimeResult =
  | Readonly<{ status: "owned"; lease: RuntimeLease }>
  | Readonly<{
      status: "occupied" | "access_denied" | "not_found" | "unsupported_filesystem" | "platform_error";
      message: string; platform_code: string | number | null;
    }>;
export interface RuntimeOwnershipPort {
  acquire(runtime: string): Promise<AcquireRuntimeResult>;
  release(lease: RuntimeLease): Promise<Readonly<{
    status: "released" | "identity_mismatch" | "platform_error"; message: string | null;
  }>>;
}
export interface ProcessPort {
  launchDetached(input: Readonly<{
    node_executable: string; service_entry: string; args: readonly string[];
    cwd: string; diagnostic_target: string;
  }>): Promise<Readonly<{ status: "launched"; pid: number }> | Readonly<{ status: "launch_error"; code: string; message: string }>>;
}
