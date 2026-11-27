import { Win32ApiCall, Win32ValidationErrorCode } from "./native-file-errors.js";
import { createHash } from "node:crypto";
import { win32 } from "node:path";
import type { PublicationSourceExpectation } from "../../ports/platform.js";
import koffi from "koffi";
import type { RuntimeDirectoryIdentity } from "../../../../contracts/src/runtime.js";

export type Win32Handle = Readonly<{ value: unknown }>;
export type DirectoryInspection = Readonly<{
  identity: RuntimeDirectoryIdentity;
  filesystem: string;
  drive_type: number;
}>;
export interface RuntimeWin32Api {
  openDirectory(path: string): Win32Handle;
  openDirectoryNoFollow(path: string): Win32Handle;
  inspectDirectory(handle: Win32Handle): DirectoryInspection;
  ensureDirectory(path: string): void;
  openLock(path: string, existingOnly?: boolean): Win32Handle;
  close(handle: Win32Handle): void;
}
export class Win32CallError extends Error {
  constructor(readonly operation: Win32ApiCall | Win32ValidationErrorCode, readonly code: number) {
    super(`${operation} 失败，Windows 错误码 ${code}。`);
    this.name = "Win32CallError";
  }
}

export function replaceWindowsFile(target: string, source: string): void {
  const library = koffi.load("kernel32.dll");
  const replace = library.func("int __stdcall ReplaceFileW(str16 target, str16 source, void *backup, uint32_t flags, void *exclude, void *reserved)");
  const lastError = library.func("uint32_t __stdcall GetLastError()");
  try {
    if (!replace(target, source, null, 0, null, null)) throw new Win32CallError(Win32ApiCall.ReplaceFileW, Number(lastError()));
  } finally { library.unload(); }
}

export function createRuntimeWin32Api(): RuntimeWin32Api & {
  removeArtifact(path: string, expected: PublicationSourceExpectation, checkDirectory: () => void): void;
} {
  if (process.platform !== "win32" || process.arch !== "x64") throw new Error("运行目录后端只支持 Windows x64。");
  const library = koffi.load("kernel32.dll");
  const createFile = library.func("void * __stdcall CreateFileW(str16 path, uint32_t access, uint32_t share, void *security, uint32_t disposition, uint32_t flags, void *templateFile)");
  const getLastError = library.func("uint32_t __stdcall GetLastError()");
  const closeHandle = library.func("int __stdcall CloseHandle(void *handle)");
  const createDirectory = library.func("int __stdcall CreateDirectoryW(str16 path, void *security)");
  const finalPath = library.func("uint32_t __stdcall GetFinalPathNameByHandleW(void *handle, _Out_ uint16_t *buffer, uint32_t size, uint32_t flags)");
  const fileInformation = library.func("int __stdcall GetFileInformationByHandleEx(void *handle, int infoClass, _Out_ void *buffer, uint32_t size)");
  const readFile = library.func("int __stdcall ReadFile(void *handle, _Out_ void *buffer, uint32_t count, _Out_ uint32_t *read, void *overlapped)");
  const disposition = library.func("int __stdcall SetFileInformationByHandle(void *handle, int infoClass, void *buffer, uint32_t size)");
  const volumeInformation = library.func("int __stdcall GetVolumeInformationByHandleW(void *handle, _Out_ uint16_t *name, uint32_t nameSize, _Out_ uint32_t *serial, _Out_ uint32_t *componentLength, _Out_ uint32_t *flags, _Out_ uint16_t *filesystem, uint32_t filesystemSize)");
  const volumePath = library.func("int __stdcall GetVolumePathNameW(str16 path, _Out_ uint16_t *buffer, uint32_t size)");
  const driveType = library.func("uint32_t __stdcall GetDriveTypeW(str16 root)");
  const failure = (operation: Win32ApiCall) => new Win32CallError(operation, Number(getLastError()));
  const open = (path: string, access: number, share: number, disposition: number, flags: number): Win32Handle => {
    const value: unknown = createFile(path, access, share, null, disposition, flags, null);
    const code = Number(getLastError());
    if (value === null || koffi.address(value) === 0xffffffffffffffffn) throw new Win32CallError(Win32ApiCall.CreateFileW, code);
    return { value };
  };
  const info = (handle: Win32Handle, infoClass: number, size: number): Buffer => {
    const buffer = Buffer.alloc(size);
    if (!fileInformation(handle.value, infoClass, buffer, size)) throw failure(Win32ApiCall.GetFileInformationByHandleEx);
    return buffer;
  };
  const rejectReparse = (handle: Win32Handle, operation: Win32ValidationErrorCode): Win32Handle => {
    try {
      if ((info(handle, 9, 8).readUInt32LE(0) & 0x400) !== 0) throw new Win32CallError(operation, 4390);
      return handle;
    } catch (cause) {
      if (!closeHandle(handle.value)) throw failure(Win32ApiCall.CloseHandle);
      throw cause;
    }
  };
  const readUtf16 = (buffer: Buffer): string => {
    let end = 0;
    while (end + 1 < buffer.length && buffer.readUInt16LE(end) !== 0) end += 2;
    return buffer.toString("utf16le", 0, end);
  };
  function canonicalPath(handle: Win32Handle) {
    const pathBuffer = Buffer.alloc(65_536);
    const length = Number(finalPath(handle.value, pathBuffer, 32_768, 0));
    if (length === 0) throw failure(Win32ApiCall.GetFinalPathNameByHandleW);
    if (length >= 32_768) throw new Win32CallError(Win32ApiCall.GetFinalPathNameByHandleW, 206);
    return pathBuffer.toString("utf16le", 0, length * 2);
  }
  function verifyArtifact(handle: Win32Handle, expected: PublicationSourceExpectation) {
    const standard = info(handle, 1, 24);
    if (standard.readUInt32LE(16) !== 1 || standard.readBigInt64LE(8) !== BigInt(expected.byte_length)) throw new Error("视觉产物链接数或长度已变化。");
    const bytes = Buffer.alloc(65536), hash = createHash("sha256");
    let remaining = expected.byte_length;
    while (remaining > 0) {
      const read = [0];
      if (!readFile(handle.value, bytes, Math.min(remaining, bytes.length), read, null)) throw failure(Win32ApiCall.ReadFile);
      if (!read[0]) throw new Error("视觉产物读取未取得进展。");
      hash.update(bytes.subarray(0, read[0]));
      remaining -= read[0];
    }
    if (hash.digest("hex") !== expected.sha256) throw new Error("视觉产物内容与清理依据不符。");
  }
  return {
    removeArtifact(path, expected, checkDirectory) {
      const handle = rejectReparse(open(path, 0x80010000, 1, 3, 0x00200080), Win32ValidationErrorCode.ArtifactReparsePoint);
      try {
        verifyArtifact(handle, expected);
        checkDirectory();
        if (canonicalPath(handle).toLowerCase() !== win32.toNamespacedPath(path).toLowerCase()) throw new Error("视觉产物不在登记路径。");
        if (!disposition(handle.value, 4, Buffer.from([1]), 1)) throw failure(Win32ApiCall.SetFileInformationByHandle);
      } finally { this.close(handle); }
    },
    openDirectory(path) {
      // 省略 FILE_SHARE_DELETE，防止持有期间目录被重命名或替换。
      return open(path, 0x80, 0x3, 3, 0x02000000);
    },
    openDirectoryNoFollow(path) {
      // 必须持有目录条目本身，避免 junction 被替换后绕过身份检查。
      return rejectReparse(open(path, 0x80, 0x3, 3, 0x02200000), Win32ValidationErrorCode.DirectoryReparsePoint);
    },
    inspectDirectory(handle) {
      const standard = info(handle, 1, 24);
      if (standard[21] !== 1) throw new Win32CallError(Win32ValidationErrorCode.DirectoryRequired, 267);
      const id = info(handle, 18, 24);
      const path = canonicalPath(handle);
      const filesystem = Buffer.alloc(128);
      if (!volumeInformation(handle.value, null, 0, null, null, null, filesystem, 64)) throw failure(Win32ApiCall.GetVolumeInformationByHandleW);
      const root = Buffer.alloc(65_536);
      if (!volumePath(path, root, 32_768)) throw failure(Win32ApiCall.GetVolumePathNameW);
      return {
        identity: {
          canonical_path: path,
          volume_id: id.readBigUInt64LE(0).toString(16).padStart(16, "0"),
          directory_file_id: id.subarray(8, 24).toString("hex"),
        },
        filesystem: readUtf16(filesystem),
        drive_type: Number(driveType(readUtf16(root))),
      };
    },
    ensureDirectory(path) {
      if (!createDirectory(path, null)) {
        const code = Number(getLastError());
        if (code !== 183) throw new Win32CallError(Win32ApiCall.CreateDirectoryW, code);
      }
    },
    openLock(path, existingOnly) {
      return rejectReparse(open(path, existingOnly ? 0x80000000 : 0xc0000000, 0, existingOnly ? 3 : 4, 0x00200080), Win32ValidationErrorCode.LockReparsePoint);
    },
    close(handle) {
      if (!closeHandle(handle.value)) throw failure(Win32ApiCall.CloseHandle);
    },
  };
}
