const zh = {
  panel: "布局与药品", drugs: "药品目录", name: "药品名称", cas: "CAS 号", description: "说明", version: "版本",
  addBatch: "登记批次", editBatch: "编辑批次", batchId: "批次 ID", drugId: "关联药品 ID", concentration: "浓度", unit: "浓度单位", preparedOn: "配制日期", notes: "备注",
  refresh: "刷新", retry: "重试", previous: "上一页", next: "下一页", loading: "正在读取目录…",
  files: "导入导出", import: "导入", export: "导出", scope: "导出范围", format: "文件格式", file: "JSON 或 XLSX 文件",
  previewImport: "预览导入", confirmImport: "确认导入", changed: "候选记录数", imported: "已导入，变更记录数", createExport: "生成导出文件",
  download: "下载文件", fileFormatError: "请选择 .json 或 .xlsx 文件。", batches: "批次", sources: "来源", inventory: "库存", layout: "布局",
  add: "新增药品", edit: "编辑", reason: "修改原因", preview: "预览变更", confirm: "确认保存", discard: "放弃草稿",
  reviewed: "预览结果", before: "当前值", after: "保存后", field: "字段", instanceChanged: "服务实例已更换，请重新读取目录。",
  empty: "目录为空。", invalid: "服务响应格式有误。", unavailable: "无法完成现场数据操作。",
  filter: "筛选本页", noMatch: "本页没有匹配的记录。",
};
export type Translate = (key: keyof typeof zh) => string;
export const dictionaries = { zh, en: {
  panel: "Layout and chemicals", drugs: "Chemical catalog", name: "Chemical name", cas: "CAS number", description: "Description", version: "Version",
  addBatch: "Create batch", editBatch: "Edit batch", batchId: "Batch ID", drugId: "Chemical ID", concentration: "Concentration", unit: "Concentration unit", preparedOn: "Preparation date", notes: "Notes",
  refresh: "Refresh", retry: "Retry", previous: "Previous", next: "Next", loading: "Loading catalog…",
  files: "Import and export", import: "Import", export: "Export", scope: "Export scope", format: "File format", file: "JSON or XLSX file",
  previewImport: "Preview import", confirmImport: "Confirm import", changed: "Candidate records", imported: "Imported. Changed records:", createExport: "Create export",
  download: "Download file", fileFormatError: "Choose a .json or .xlsx file.", batches: "Batches", sources: "Sources", inventory: "Inventory", layout: "Layout",
  add: "New chemical", edit: "Edit", reason: "Reason for change", preview: "Preview changes", confirm: "Confirm save", discard: "Discard draft",
  reviewed: "Preview", before: "Current", after: "After saving", field: "Field", instanceChanged: "The service instance changed. Reload the catalog.",
  empty: "The catalog is empty.", invalid: "The service returned an invalid response.", unavailable: "The operation could not be completed.",
  filter: "Filter this page", noMatch: "No records on this page match.",
} satisfies Record<keyof typeof zh, string> };
