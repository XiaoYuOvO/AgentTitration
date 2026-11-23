const zh = {
  panel: "布局与药品", drugs: "药品目录", name: "药品名称", cas: "CAS 号", description: "说明", version: "版本",
  refresh: "刷新", retry: "重试", previous: "上一页", next: "下一页", loading: "正在读取药品目录…",
  add: "新增药品", edit: "编辑", reason: "修改原因", preview: "预览变更", confirm: "确认保存", discard: "放弃草稿",
  reviewed: "预览结果", before: "当前值", after: "保存后", field: "字段", instanceChanged: "服务实例已更换，请重新读取目录。",
  empty: "药品目录为空。", invalid: "服务返回的药品目录格式有误。", unavailable: "无法读取药品目录。",
  filter: "筛选本页药品", noMatch: "本页没有匹配的药品。",
};
export type Translate = (key: keyof typeof zh) => string;
export const dictionaries = { zh, en: {
  panel: "Layout and chemicals", drugs: "Chemical catalog", name: "Chemical name", cas: "CAS number", description: "Description", version: "Version",
  refresh: "Refresh", retry: "Retry", previous: "Previous", next: "Next", loading: "Loading chemicals…",
  add: "New chemical", edit: "Edit", reason: "Reason for change", preview: "Preview changes", confirm: "Confirm save", discard: "Discard draft",
  reviewed: "Preview", before: "Current", after: "After saving", field: "Field", instanceChanged: "The service instance changed. Reload the catalog.",
  empty: "The chemical catalog is empty.", invalid: "The service returned an invalid chemical catalog.", unavailable: "Could not load the chemical catalog.",
  filter: "Filter this page", noMatch: "No chemicals on this page match.",
} satisfies Record<keyof typeof zh, string> };
