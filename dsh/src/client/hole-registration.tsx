import { useEffect, useState } from "react";
import { RequestStatus } from "../../../contracts/src/runtime.js";
import { fieldHoleArrays, HoleCaptureSchema, HoleFixture, type FixtureHole, type HoleCapture, type HoleTolerances } from "../../../contracts/src/layout-fixtures.js";
import { HoleCaptureHttpSchema, HolePlanCommitSchema, HolePlanSchema, type HolePlan, type HoleCaptureInput, type HolePlanConfirm } from "../../../contracts/src/hole-registration.js";
import { checkCatalog } from "./catalog-validation.js";
import { confirmedRecord, responseBody, type PanelProps } from "./response.js";
import type { Translate } from "./locale.js";
import type { LayoutData } from "./layout-data.js";
import { GeometryProblems, readTolerances, toleranceDraft, ToleranceFields, type ToleranceDraft } from "./hole-geometry-feedback.js";

const label = (hole: FixtureHole) => hole.fixture === HoleFixture.Rack ? String(hole.column) : `${hole.row},${hole.column}`;
const display = (p: { x: number; y: number } | null) => p ? `${p.x}, ${p.y}` : "—";
type Props = PanelProps & { data: LayoutData; hole: FixtureHole; saved(): void; calibrate(): void;
  open: boolean; setOpen(value: boolean): void; select(h: FixtureHole): void };

function PreviewTable({ plan, t }: { plan: HolePlan; t: Translate }) {
  return <><p>{t("version")} {plan.before_version} → {plan.after_version}</p>
    {plan.pitch_mm && <p>{t("pitch")} {display(plan.pitch_mm)} mm · {t("holeNominal")} {display(plan.nominal_pitch_mm)} mm</p>}
    {plan.deviations.map(row => <p key={label(row.hole)}>{t("holeDeviation")} {label(row.hole)} · {row.error_mm} mm</p>)}
    <div style={{maxHeight:"22rem", overflow:"auto"}}><table>
      <thead><tr><th>{t("position")}</th><th>{t("holePrevious")}</th><th>{t("holeCandidate")}</th><th>{t("calPulses")}</th></tr></thead>
      <tbody>{plan.points.map(p => <tr key={p.label}><th scope="row">{p.label}</th><td>{display(p.previous_mm)}</td>
        <td>{display(p.mm)}</td><td>{p.steps ? display(p.steps) : t("holeUnreachable")}</td></tr>)}</tbody>
    </table></div></>;
}

type Pending = (HoleCaptureInput | HolePlanConfirm) & { service_instance_id: string; request_id: string };

function readPending(key: string): Pending | undefined {
  try {
    const raw = globalThis.sessionStorage?.getItem(key);
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (checkCatalog(HoleCaptureHttpSchema, parsed) || checkCatalog(HolePlanCommitSchema, parsed)) return parsed;
  } catch { return; }
}

function captureSettings(layout: LayoutData["layout"], fixture: HoleFixture) {
  const arrays = layout.hole_arrays ?? fieldHoleArrays;
  const rectangular = fixture === HoleFixture.Platform && arrays.platform.rows > 1 && arrays.platform.columns > 1;
  const solveCount = fixture === HoleFixture.Rack ? 1 + Number(arrays.rack.holes > 1)
    : 1 + Number(arrays.platform.rows > 1) + Number(arrays.platform.columns > 1);
  return { rectangular, solveCount, savedLimits: toleranceDraft(arrays[fixture].tolerances) };
}

export function HoleRegistration({ lab, t, data, hole, saved, calibrate, open, setOpen, select }: Props) {
  const [draft, setDraft] = useState<Partial<Record<HoleFixture, HoleCapture[]>>>({});
  const [draftPreview, setPreview] = useState<{ plan: HolePlan; captures: string[]; fixture: HoleFixture; tolerances?: HoleTolerances }>();
  const [limits, setLimits] = useState<Partial<Record<HoleFixture, ToleranceDraft>>>({});
  const { rectangular, solveCount, savedLimits } = captureSettings(data.layout, hole.fixture);
  const values = limits[hole.fixture] ?? savedLimits;
  const preview = draftPreview?.fixture === hole.fixture ? draftPreview : undefined;
  const key = ["at-hole-request", data.instance, data.layout.layout_id].join("/");
  const [pending, setPending] = useState(() => readPending(key));
  useEffect(() => { setPreview(undefined); }, [hole.fixture, data.layout.version]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const version = data.layout.version;
  const selected = draft[hole.fixture] ?? [];
  const identity = () => ({ service_instance_id: data.instance, request_id: crypto.randomUUID() });
  function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    void work().catch((cause: unknown) => setError(cause instanceof Error ? cause.message : t("unavailable"))).finally(() => setBusy(false));
  }
  function submit(input: Pending) {
    run(async () => {
      setPending(input);
      globalThis.sessionStorage?.setItem(key, JSON.stringify(input));
      const finish = () => { globalThis.sessionStorage?.removeItem(key); setPending(undefined); };
      const reply = "hole" in input ? await lab.captureHole(input) : await lab.commitHoles(input);
      if (reply.ok && reply.value.value.value?.request_registered === false) finish();
      const body = responseBody(reply, t);
      if (body.data && typeof body.data === "object" && "status" in body.data && body.data.status === RequestStatus.Failed) finish();
      const receipt = confirmedRecord(body, input.service_instance_id, input.request_id, t);
      if ("hole" in input) {
        if (!checkCatalog(HoleCaptureSchema, receipt.result)) throw new Error(t("invalid"));
        const sample = receipt.result;
        setDraft(current => {
          const records = current[sample.hole.fixture] ?? [];
          const next = records.map(p => label(p.hole) === label(sample.hole) ? sample : p);
          if (!next.includes(sample)) next.push(sample);
          return { ...current, [sample.hole.fixture]: next };
        });
      }
      finish();
      if (!("hole" in input)) saved();
    });
  }
  function capture() {
    setPreview(undefined);
    submit({ ...identity(), expected_layout_version: version, hole });
  }
  function review(captures: string[]) {
    setPreview(undefined);
    run(async () => {
      const tolerances = readTolerances(values, rectangular, t);
      const body = responseBody(await lab.previewHoles({ expected_layout_version: version, captures, ...(tolerances && { tolerances }) }), t);
      if (body.service_instance_id !== data.instance || !checkCatalog(HolePlanSchema, body.data)) throw new Error(t("invalid"));
      setPreview({ plan: body.data, captures, fixture: hole.fixture, ...(tolerances && { tolerances }) });
    });
  }
  function save() {
    if (!preview?.plan.can_save) return;
    submit({ ...identity(), expected_layout_version: version, captures: preview.captures, preview_hash: preview.plan.preview_hash,
      ...(preview.tolerances && { tolerances: preview.tolerances }) });
  }
  return <section className="at-registered" aria-label={t("holeRegister")}>
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{t("holeRegister")}</button>
    {open && <fieldset disabled={busy}>
      <p>{t("holeInstructions")}</p>
      {solveCount > 1 && <ToleranceFields t={t} draft={values} rectangular={rectangular}
        change={draft => { setLimits(current => ({ ...current, [hole.fixture]: draft })); setPreview(undefined); }}/>}
      <div className="at-fixture-actions">
        <button type="button" onClick={calibrate}>{t("calibration")}</button>
        <button type="button" disabled={!!pending} onClick={capture}>{t("holeCapture")} · {t(hole.fixture)} {label(hole)}</button>
        <button type="button" disabled={!selected.length} onClick={() => review(selected.map(p => p.request_id))}>{t("preview")} · {t(hole.fixture)}</button>
        {pending && <button type="button" onClick={() => submit(pending)}>{t("holeRetry")}</button>}
      </div>
      {pending && <p className="at-fixture-id">{t("holeRequest")} · {pending.request_id}</p>}
      {selected.length > 0 && <table>
        <thead><tr><th>{t("position")}</th><th>XY (mm)</th><th>{t("calPulses")}</th><th>{t("remove")}</th></tr></thead>
        <tbody>{selected.map((p, i) => <tr key={p.request_id}><td>{t(i < solveCount ? "solveHole" : "checkHole")} · {label(p.hole)}</td><td>{display(p.mm)}</td><td>{display(p.steps)}</td>
          <td><button type="button" onClick={() => {
            setDraft({ ...draft, [p.hole.fixture]: draft[p.hole.fixture]?.filter(s => s !== p) ?? [] });
            setPreview(undefined);
          }}>{t("remove")}</button></td></tr>)}</tbody>
      </table>}
      {preview && <><PreviewTable plan={preview.plan} t={t}/><GeometryProblems issues={preview.plan.issues} select={select} t={t}/>
        {preview.plan.independent_available === false && <p>{t("noIndependent")}</p>}
        {!preview.plan.can_save && !preview.plan.issues.length && <p role="alert">{t("holeUnreachable")} · {preview.plan.points.filter(p => p.required && !p.steps).map(p => p.label).join("、")}</p>}
        <button type="button" className="at-primary" disabled={!preview.plan.can_save || !!pending}
        onClick={save}>{t("holeSave")}</button></>}
    </fieldset>}
    {busy && <p role="status">{t("loading")}</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
