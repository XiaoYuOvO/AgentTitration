import koffi from "koffi";
import { NativeAllocationScope } from "./native-allocation-scope.js";
import type { Win32Handle } from "./win32-runtime.js";

export enum NtPublicationKind {
  RenameNoReplace = "rename_no_replace", LinkNoReplace = "link_no_replace", RenameReplacePosix = "rename_replace_posix",
}
enum NtInformationClass { Rename = 10, Link = 11, RenameEx = 65 }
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
const publicationFormats = Object.freeze({
  [NtPublicationKind.RenameNoReplace]: Object.freeze({ structure: nameInformation, informationClass: NtInformationClass.Rename,
    header: Object.freeze({ ReplaceIfExists: 0 }) }),
  [NtPublicationKind.LinkNoReplace]: Object.freeze({ structure: nameInformation, informationClass: NtInformationClass.Link,
    header: Object.freeze({ ReplaceIfExists: 0 }) }),
  [NtPublicationKind.RenameReplacePosix]: Object.freeze({ structure: renameExInformation, informationClass: NtInformationClass.RenameEx,
    header: Object.freeze({ Flags: 3 }) }),
} satisfies Readonly<Record<NtPublicationKind, Readonly<{
  structure: typeof nameInformation; informationClass: NtInformationClass;
  header: Readonly<{ ReplaceIfExists: number }> | Readonly<{ Flags: number }>;
}>>>);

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
      const memory = new NativeAllocationScope();
      try {
        const iosb = memory.allocate(ioStatusBlock);
        const { structure, informationClass, header: flags } = publicationFormats[kind];
        const length = koffi.sizeof(structure) + (name.length + 1) * 2;
        const information = memory.allocate("uint8_t", length);
        koffi.encode(iosb, ioStatusBlock, { Result: { Status: 0 }, Information: 0 });
        const header = { RootDirectory: parent.value, FileNameLength: name.length * 2, FileName: [0] };
        koffi.encode(information, structure, { ...flags, ...header });
        koffi.encode(information, koffi.offsetof(structure, "FileName"), "uint16_t",
          Array.from({ length: name.length + 1 }, (_, index) => index < name.length ? name.charCodeAt(index) : 0), name.length + 1);
        return {
          invoke: () => Number(setInformation(source.value, iosb, information, length, informationClass)),
          release: () => memory.release(),
        };
      } catch (cause) {
        try {
          memory.release();
        } catch (cleanup) {
          retainedAllocations.add({ source, parent, name, kind, memory, cause, cleanup });
          throw cleanup;
        }
        throw cause;
      }
    },
  };
}
