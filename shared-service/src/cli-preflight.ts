import type { PlanPreflightView } from "../../contracts/src/plan-preflight.js";

export function formatPreflight(view: PlanPreflightView): string {
  const lines = [`草稿修订 ${view.revision} · ${view.checked_at} · ${view.ready ? "预检通过" : "预检有阻碍"}`];
  if (view.source_budgets?.length) {
    lines.push("来源\t计划耗量(mL)\t其中清洗(mL)\t当前余量(mL)\t已预留(mL)\t缺口(mL)\t标定版本");
    for (const item of view.source_budgets) {
      lines.push([`${item.label} [${item.source_id}]`, item.required_ml, item.cleaning_ml, item.remaining_ml ?? "未知",
        item.reserved_ml ?? "未知", item.shortage_ml ?? "未知", item.calibrations.map(c => `${c.calibration_id}@${c.version}`).join(", ") || "无"].join("\t"));
    }
  } else lines.push(view.source_budgets ? "本次预检未列出来源预算。" : "当前服务未提供来源预算。");
  for (const issue of view.issues) lines.push(`${issue.resource} · ${issue.message} · ${issue.remedy}`);
  return lines.join("\n");
}
