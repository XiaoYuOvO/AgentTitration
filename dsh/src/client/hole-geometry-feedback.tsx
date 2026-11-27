import { HoleFixture, type FixtureHole, type GeometryIssue, type HoleTolerances } from "../../../contracts/src/layout-fixtures.js";
import type { Translate } from "./locale.js";

export type ToleranceDraft = { pitch_mm: string; center_mm: string; angle_deg: string };
export function toleranceDraft(saved?: HoleTolerances): ToleranceDraft {
  return { pitch_mm: String(saved?.pitch_mm ?? ""), center_mm: String(saved?.center_mm ?? ""), angle_deg: String(saved?.angle_deg ?? "") };
}
export function readTolerances(draft: ToleranceDraft, rectangular: boolean, t: Translate): HoleTolerances | undefined {
  const fields: (keyof ToleranceDraft)[] = ["pitch_mm", "center_mm"];
  if (rectangular) fields.push("angle_deg");
  if (fields.every(key => draft[key] === "")) return;
  const invalid = fields.some(key => draft[key].trim() === "" || !Number.isFinite(Number(draft[key])) || Number(draft[key]) < 0);
  if (invalid || (rectangular && Number(draft.angle_deg) >= 90)) throw new Error(t("toleranceIncomplete"));
  return { pitch_mm: Number(draft.pitch_mm), center_mm: Number(draft.center_mm), ...(rectangular && { angle_deg: Number(draft.angle_deg) }) };
}
const captions = { pitch_mm: "pitchTolerance", center_mm: "centerTolerance", angle_deg: "angleTolerance" } as const;
export function ToleranceFields({ draft, rectangular, change, t }: {
  draft: ToleranceDraft; rectangular: boolean; change(d: ToleranceDraft): void; t: Translate;
}) {
  const keys = (Object.keys(captions) as (keyof ToleranceDraft)[]).filter(k => k !== "angle_deg" || rectangular);
  return <fieldset><legend>{t("geometryTolerances")}</legend>{keys.map(key =>
    <label key={key}>{t(captions[key])}<input type="number" step="any" min="0" value={draft[key]}
      onChange={e => change({ ...draft, [key]: e.target.value })}/></label>)}</fieldset>;
}
export function GeometryProblems({ issues, select, t }: { issues: GeometryIssue[]; select(h: FixtureHole): void; t: Translate }) {
  if (!issues.length) return null;
  return <section role="alert"><strong>{t("geometryBlocked")}</strong><ul>{issues.map((issue, i) =>
    <li key={i}>{issue.message} {issue.remedy} <button type="button" onClick={() => select(issue.holes[0] ??
      (issue.fixture === HoleFixture.Platform ? { fixture: HoleFixture.Platform, row: 0, column: 0 } : { fixture: HoleFixture.Rack, column: 0 }))}>
      {t(issue.holes.length ? "recaptureHole" : "holeRegister")}</button></li>)}</ul></section>;
}
