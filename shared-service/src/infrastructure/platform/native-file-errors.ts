export enum Win32ApiCall {
  CreateFileW = "CreateFileW",
  ReadFile = "ReadFile",
  ReplaceFileW = "ReplaceFileW",
  CloseHandle = "CloseHandle",
  CreateDirectoryW = "CreateDirectoryW",
  GetFileInformationByHandleEx = "GetFileInformationByHandleEx",
  GetFinalPathNameByHandleW = "GetFinalPathNameByHandleW",
  GetVolumeInformationByHandleW = "GetVolumeInformationByHandleW",
  GetVolumePathNameW = "GetVolumePathNameW",
  SetFileInformationByHandle = "SetFileInformationByHandle",
}

export enum Win32ValidationErrorCode {
  DirectoryReparsePoint = "DirectoryReparsePoint",
  ArtifactReparsePoint = "ArtifactReparsePoint",
  LockReparsePoint = "LockReparsePoint",
  DirectoryRequired = "DirectoryRequired",
  RuntimePath = "RuntimePath",
  LocalNtfsRequired = "LocalNtfsRequired",
  LocksDirectoryIdentity = "LocksDirectoryIdentity",
}

export enum PlatformFileErrorCode {
  FilePortThrew = "file_port_threw",
}

export enum FileBackendOperation {
  Close = "close",
}
