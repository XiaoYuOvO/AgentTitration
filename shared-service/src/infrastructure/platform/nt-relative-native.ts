import koffi from "koffi";
import { createFileReadWin32Api } from "./win32-file-read.js";
import type { FileReadWin32Api } from "./win32-file-read.js";
import type { Win32Handle } from "./win32-runtime.js";

export type NtChildKind = "directory" | "read_file" | "append_file" | "create_file" | "publication_file" | "publication_target";
export interface NtRelativeAttempt {
  invoke(): number;
  handle(): Win32Handle;
  release(): void;
}
export interface NtRelativeNative extends Pick<FileReadWin32Api, "attributes" | "close"> {
  allocate(parent: Win32Handle, name: string, kind: NtChildKind): NtRelativeAttempt;
  dosError(ntstatus: number): number;
}

const unicodeString = koffi.struct({ Length: "uint16_t", MaximumLength: "uint16_t", Buffer: "void *" });
const objectAttributes = koffi.struct({
  Length: "uint32_t", RootDirectory: "void *", ObjectName: "void *", Attributes: "uint32_t",
  SecurityDescriptor: "void *", SecurityQualityOfService: "void *",
});
const statusUnion = koffi.union({ Status: "int32_t", Pointer: "void *" });
const ioStatusBlock = koffi.struct({ Result: statusUnion, Information: "uintptr_t" });

export function ntRelativeAbiLayout() {
  return {
    unicode_string: { size: koffi.sizeof(unicodeString), alignment: koffi.alignof(unicodeString), offsets: {
      Length: koffi.offsetof(unicodeString, "Length"), MaximumLength: koffi.offsetof(unicodeString, "MaximumLength"), Buffer: koffi.offsetof(unicodeString, "Buffer"),
    } },
    object_attributes: { size: koffi.sizeof(objectAttributes), alignment: koffi.alignof(objectAttributes), offsets: {
      Length: koffi.offsetof(objectAttributes, "Length"), RootDirectory: koffi.offsetof(objectAttributes, "RootDirectory"),
      ObjectName: koffi.offsetof(objectAttributes, "ObjectName"), Attributes: koffi.offsetof(objectAttributes, "Attributes"),
      SecurityDescriptor: koffi.offsetof(objectAttributes, "SecurityDescriptor"), SecurityQualityOfService: koffi.offsetof(objectAttributes, "SecurityQualityOfService"),
    } },
    io_status_block: { size: koffi.sizeof(ioStatusBlock), alignment: koffi.alignof(ioStatusBlock), offsets: {
      Status: koffi.offsetof(ioStatusBlock, "Result"),
      Pointer: koffi.offsetof(ioStatusBlock, "Result"), Information: koffi.offsetof(ioStatusBlock, "Information"),
    } },
  };
}

export function createNtRelativeNative(): NtRelativeNative {
  const files = createFileReadWin32Api();
  const library = koffi.load("ntdll.dll");
  const createFile = library.func("int32_t __stdcall NtCreateFile(void *handleSlot, uint32_t access, void *attributes, void *iosb, void *allocationSize, uint32_t fileAttributes, uint32_t share, uint32_t disposition, uint32_t options, void *ea, uint32_t eaLength)");
  const dosError = library.func("uint32_t __stdcall RtlNtStatusToDosError(int32_t status)");
  return {
    attributes: files.attributes,
    close: files.close,
    dosError: (status) => Number(dosError(status)),
    allocate(parent, name, kind) {
      const allocations: unknown[] = [];
      const release = () => {
        while (allocations.length > 0) {
          koffi.free(allocations[allocations.length - 1]);
          allocations.pop();
        }
      };
      const allocate = (type: Parameters<typeof koffi.alloc>[0], length = 1): unknown => {
        const pointer: unknown = koffi.alloc(type, length);
        allocations.push(pointer);
        return pointer;
      };
      try {
        const handleSlot = allocate("void *");
        const iosb = allocate(ioStatusBlock);
        const attributes = allocate(objectAttributes);
        const unicode = allocate(unicodeString);
        const text = allocate("uint16_t", name.length + 1);
        koffi.encode(handleSlot, "void *", null);
        koffi.encode(iosb, ioStatusBlock, { Result: { Status: 0 }, Information: 0 });
        koffi.encode(text, "uint16_t", Array.from({ length: name.length + 1 }, (_, index) => index < name.length ? name.charCodeAt(index) : 0), name.length + 1);
        koffi.encode(unicode, unicodeString, { Length: name.length * 2, MaximumLength: (name.length + 1) * 2, Buffer: text });
        koffi.encode(attributes, objectAttributes, {
          Length: koffi.sizeof(objectAttributes), RootDirectory: parent.value, ObjectName: unicode,
          Attributes: 0, SecurityDescriptor: null, SecurityQualityOfService: null,
        });
        const writable = kind === "append_file" || kind === "create_file";
        const access = 0x00100080 | (kind === "directory" ? 0x20 : writable ? 0x3 : 0x1) | (kind === "publication_file" ? 0x10000 : 0);
        const options = 0x00200020 | (kind === "directory" ? 0x1 : 0x40);
        const share = kind === "publication_target" ? 0x5 : writable || kind === "publication_file" ? 0x1 : 0x3;
        return {
          invoke: () => Number(createFile(handleSlot, access, attributes, iosb, null, 0, share, kind === "create_file" ? 2 : 1, options, null, 0)),
          handle: () => ({ value: koffi.decode(handleSlot, "void *") as unknown }),
          release,
        };
      } catch (cause) {
        release();
        throw cause;
      }
    },
  };
}
