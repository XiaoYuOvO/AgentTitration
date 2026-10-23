import koffi from "koffi";
import type { Win32Handle } from "./win32-runtime.js";

export type NtPublicationKind = "rename_no_replace" | "link_no_replace" | "rename_replace_posix";
export interface NtPublicationAttempt {
  invoke(): number;
  release(): void;
}
export interface NtPublicationNative {
  allocate(source: Win32Handle, parent: Win32Handle, name: string, kind: NtPublicationKind): NtPublicationAttempt;
  dosError(ntstatus: number): number;
}

const nameInformation = koffi.struct({
  ReplaceIfExists: "uint8_t", RootDirectory: "void *", FileNameLength: "uint32_t", FileName: koffi.array("uint16_t", 1),
});
const renameExInformation = koffi.struct({
  Flags: "uint32_t", RootDirectory: "void *", FileNameLength: "uint32_t", FileName: koffi.array("uint16_t", 1),
});
const statusUnion = koffi.union({ Status: "int32_t", Pointer: "void *" });
const ioStatusBlock = koffi.struct({ Result: statusUnion, Information: "uintptr_t" });
const retainedAllocations = new Set<object>();

export function ntPublicationAbiLayout() {
  return {
    name_information: { size: koffi.sizeof(nameInformation), alignment: koffi.alignof(nameInformation), offsets: {
      ReplaceIfExists: koffi.offsetof(nameInformation, "ReplaceIfExists"), RootDirectory: koffi.offsetof(nameInformation, "RootDirectory"),
      FileNameLength: koffi.offsetof(nameInformation, "FileNameLength"), FileName: koffi.offsetof(nameInformation, "FileName"),
    } },
    io_status_block: { size: koffi.sizeof(ioStatusBlock), alignment: koffi.alignof(ioStatusBlock), offsets: {
      Status: koffi.offsetof(ioStatusBlock, "Result"), Pointer: koffi.offsetof(ioStatusBlock, "Result"), Information: koffi.offsetof(ioStatusBlock, "Information"),
    } },
  };
}

export function ntPublicationExAbiLayout() {
  return { size: koffi.sizeof(renameExInformation), alignment: koffi.alignof(renameExInformation), offsets: {
    Flags: koffi.offsetof(renameExInformation, "Flags"), RootDirectory: koffi.offsetof(renameExInformation, "RootDirectory"),
    FileNameLength: koffi.offsetof(renameExInformation, "FileNameLength"), FileName: koffi.offsetof(renameExInformation, "FileName"),
  } };
}

export function createNtPublicationNative(): NtPublicationNative {
  const library = koffi.load("ntdll.dll");
  const setInformation = library.func("int32_t __stdcall NtSetInformationFile(void *source, void *iosb, void *information, uint32_t length, int informationClass)");
  const dosError = library.func("uint32_t __stdcall RtlNtStatusToDosError(int32_t status)");
  return {
    dosError: (status) => Number(dosError(status)),
    allocate(source, parent, name, kind) {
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
        const iosb = allocate(ioStatusBlock);
        const structure = kind === "rename_replace_posix" ? renameExInformation : nameInformation;
        const informationClass = kind === "rename_replace_posix" ? 65 : kind === "rename_no_replace" ? 10 : 11;
        const length = koffi.sizeof(structure) + (name.length + 1) * 2;
        const information = allocate("uint8_t", length);
        koffi.encode(iosb, ioStatusBlock, { Result: { Status: 0 }, Information: 0 });
        const header = { RootDirectory: parent.value, FileNameLength: name.length * 2, FileName: [0] };
        koffi.encode(information, structure, kind === "rename_replace_posix" ? { Flags: 3, ...header } : { ReplaceIfExists: 0, ...header });
        koffi.encode(information, koffi.offsetof(structure, "FileName"), "uint16_t",
          Array.from({ length: name.length + 1 }, (_, index) => index < name.length ? name.charCodeAt(index) : 0), name.length + 1);
        return {
          invoke: () => Number(setInformation(source.value, iosb, information, length, informationClass)),
          release,
        };
      } catch (cause) {
        try {
          release();
        } catch (cleanup) {
          retainedAllocations.add({ source, parent, name, kind, allocations, cause, cleanup });
          throw cleanup;
        }
        throw cause;
      }
    },
  };
}
