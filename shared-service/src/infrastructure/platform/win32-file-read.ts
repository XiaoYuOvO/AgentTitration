import { Win32Operation } from "./native-file-errors.js";
import koffi from "koffi";
import { createRuntimeWin32Api, Win32CallError } from "./win32-runtime.js";
import type { RuntimeWin32Api, Win32Handle } from "./win32-runtime.js";

export interface FileReadWin32Api extends Pick<RuntimeWin32Api, "openDirectoryNoFollow" | "inspectDirectory" | "close"> {
  openReadNoFollow(path: string): Win32Handle;
  attributes(handle: Win32Handle): Readonly<{ directory: boolean; reparse_point: boolean }>;
  size(handle: Win32Handle): number;
  read(handle: Win32Handle, input: Readonly<{ offset: number; max_bytes: number }>): Readonly<{ bytes: Uint8Array; eof: boolean }>;
}

export function createFileReadWin32Api(): FileReadWin32Api {
  const runtime = createRuntimeWin32Api();
  const library = koffi.load("kernel32.dll");
  const createFile = library.func("void * __stdcall CreateFileW(str16 path, uint32_t access, uint32_t share, void *security, uint32_t disposition, uint32_t flags, void *templateFile)");
  const fileInformation = library.func("int __stdcall GetFileInformationByHandleEx(void *handle, int infoClass, _Out_ void *buffer, uint32_t size)");
  const fileSize = library.func("int __stdcall GetFileSizeEx(void *handle, _Out_ int64_t *size)");
  const seek = library.func("int __stdcall SetFilePointerEx(void *handle, int64_t distance, _Out_ int64_t *position, uint32_t method)");
  const readFile = library.func("int __stdcall ReadFile(void *handle, _Out_ void *buffer, uint32_t count, _Out_ uint32_t *readCount, void *overlapped)");
  const getLastError = library.func("uint32_t __stdcall GetLastError()");
  const failure = (operation: Win32Operation) => new Win32CallError(operation, Number(getLastError()));
  const size = (handle: Win32Handle): number => {
    const buffer = Buffer.alloc(8);
    if (!fileSize(handle.value, buffer)) throw failure(Win32Operation.GetFileSizeEx);
    const length = buffer.readBigInt64LE(0);
    if (length < 0n || length > BigInt(Number.MAX_SAFE_INTEGER)) throw new Win32CallError(Win32Operation.FileSizeRange, 534);
    return Number(length);
  };
  return {
    openDirectoryNoFollow: runtime.openDirectoryNoFollow,
    inspectDirectory: runtime.inspectDirectory,
    close: runtime.close,
    openReadNoFollow(path) {
      const value: unknown = createFile(path, 0x80000000, 0x3, null, 3, 0x02200000, null);
      const code = Number(getLastError());
      if (value === null || koffi.address(value) === 0xffffffffffffffffn) throw new Win32CallError(Win32Operation.CreateFileW, code);
      return { value };
    },
    attributes(handle) {
      const buffer = Buffer.alloc(8);
      if (!fileInformation(handle.value, 9, buffer, buffer.length)) throw failure(Win32Operation.GetFileInformationByHandleEx);
      const flags = buffer.readUInt32LE(0);
      return { directory: (flags & 0x10) !== 0, reparse_point: (flags & 0x400) !== 0 };
    },
    size,
    read(handle, { offset, max_bytes }) {
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(max_bytes) || max_bytes < 0
        || max_bytes > 1_048_576 || !Number.isSafeInteger(offset + max_bytes)) {
        throw new Win32CallError(Win32Operation.ReadRange, 87);
      }
      if (max_bytes === 0) return { bytes: Buffer.alloc(0), eof: offset >= size(handle) };
      const buffer = Buffer.alloc(max_bytes);
      const count = Buffer.alloc(4);
      if (!seek(handle.value, BigInt(offset), null, 0)) throw failure(Win32Operation.SetFilePointerEx);
      if (!readFile(handle.value, buffer, max_bytes, count, null)) throw failure(Win32Operation.ReadFile);
      const actual = count.readUInt32LE(0);
      if (actual > max_bytes) throw new Win32CallError(Win32Operation.ReadFileCount, 13);
      return { bytes: buffer.subarray(0, actual), eof: offset + actual >= size(handle) };
    },
  };
}
