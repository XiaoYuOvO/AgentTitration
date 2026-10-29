export enum Win32Operation {
  CreateFileW = "CreateFileW",
  CloseHandle = "CloseHandle",
  CreateDirectoryW = "CreateDirectoryW",
  GetFileInformationByHandleEx = "GetFileInformationByHandleEx",
  GetFinalPathNameByHandleW = "GetFinalPathNameByHandleW",
  GetVolumeInformationByHandleW = "GetVolumeInformationByHandleW",
  GetVolumePathNameW = "GetVolumePathNameW",
  GetFileSizeEx = "GetFileSizeEx",
  SetFilePointerEx = "SetFilePointerEx",
  SetFileInformationByHandle = "SetFileInformationByHandle",
  ReadFile = "ReadFile",
  WriteFile = "WriteFile",
  FlushFileBuffers = "FlushFileBuffers",
  DirectoryReparsePoint = "DirectoryReparsePoint",
  LockReparsePoint = "LockReparsePoint",
  DirectoryRequired = "DirectoryRequired",
  FileSizeRange = "FileSizeRange",
  ReadRange = "ReadRange",
  ReadFileCount = "ReadFileCount",
  WriteRange = "WriteRange",
  OffsetMismatch = "OffsetMismatch",
  WriteFileProgress = "WriteFileProgress",
  RelativeHandleIdentity = "RelativeHandleIdentity",
  RuntimePath = "RuntimePath",
  LocalNtfsRequired = "LocalNtfsRequired",
  LocksDirectoryIdentity = "LocksDirectoryIdentity",
}

export enum NtRelativeFaultOperation {
  Allocate = "Allocate",
  NtCreateFile = "NtCreateFile",
  RejectReparsePoint = "RejectReparsePoint",
  RejectEntryKind = "RejectEntryKind",
  Attributes = "Attributes",
}

export enum NtPublicationFaultOperation {
  NtSetInformationFile = "NtSetInformationFile",
}

export enum PlatformFileErrorCode {
  NativeException = "NATIVE_EXCEPTION",
  FilePortThrew = "file_port_threw",
}

export enum FileBackendOperation {
  Start = "start",
  CreateExclusive = "createExclusive",
  OpenExisting = "openExisting",
  AppendFull = "appendFull",
  Sync = "sync",
  Close = "close",
}
