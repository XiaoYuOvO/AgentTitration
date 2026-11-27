import { VisionProjectPageSchema } from "../../../contracts/src/vision-project-query.js";
import { LabQuerySection } from "../lab-data/inputs.js";
import { distinguish } from "./catalog-names.js";
import { checkCatalog } from "./catalog-validation.js";
import { collectCatalogPages, nameLayout, readLayoutGeometry } from "./layout-data.js";
import { type Step, StepField as F, stepFields, type Tube } from "./plan-fields.js";
import { responseBody, type PanelProps } from "./response.js";
import type { Translate } from "./locale.js";

export enum PlanCatalog { None = "none", Tubes = "tubes", Reagents = "reagents", Projects = "projects" }
export function planCatalog(steps: Step[], tubes: Tube[]) {
  const fields = new Set(steps.flatMap(step => stepFields[step.action]));
  if (fields.has(F.Project)) return PlanCatalog.Projects;
  if (fields.has(F.X)) return PlanCatalog.Reagents;
  return fields.has(F.Target) || tubes.length ? PlanCatalog.Tubes : PlanCatalog.None;
}
export function pair(first?: string, second?: string) {
  return first && second ? first.toLowerCase() + "/" + second : "";
}
export interface PlanChoices {
  tubes: Map<string, string>; reagents: Map<string, string>; projects: Map<string, string>;
  sourceBindings: Map<string, string>; instance?: string; layoutVersion?: string;
}
export const emptyChoices: PlanChoices = { tubes: new Map(), reagents: new Map(), projects: new Map(), sourceBindings: new Map() };

async function readProjects(props: PanelProps, instance: string, signal?: AbortSignal) {
  const projects = await collectCatalogPages(props, instance, signal, async cursor => {
    const body = responseBody(await props.lab.query({ section: LabQuerySection.VisionProjects, ...(cursor && { cursor }) }), props.t);
    if (!checkCatalog(VisionProjectPageSchema, body.data)) throw new Error(props.t("invalid"));
    return { instance: body.service_instance_id, page: body.data };
  });
  const byVersion = new Map<number, { id: string; label: string }[]>();
  for (const project of projects) {
    const version = project.vision_project_version, entries = byVersion.get(version) ?? [];
    entries.push({ id: project.vision_project_id, label: project.name + " · " + props.t("version") + " " + version });
    byVersion.set(version, entries);
  }
  const choices = new Map<string, string>();
  for (const [version, entries] of byVersion)
    for (const [id, title] of distinguish(entries)) choices.set(pair(id, String(version)), title);
  return choices;
}
export async function readPlanChoices(props: PanelProps, scope: PlanCatalog, signal?: AbortSignal): Promise<PlanChoices> {
  if (scope === PlanCatalog.None) return emptyChoices;
  const geometry = await readLayoutGeometry(props, true, signal);
  const { layout, instance } = geometry;
  const tubes = new Map(layout.targets.map(target => [String(target.tube_id),
    props.t("tubeId") + " " + target.tube_id + " · " + target.capacity_ml + " mL"]));
  const result = { ...emptyChoices, tubes, instance, layoutVersion: pair(layout.layout_id, String(layout.version)) };
  if (scope === PlanCatalog.Tubes) return result;
  const [directory, projects] = await Promise.all([nameLayout(props, geometry, signal),
    scope === PlanCatalog.Projects ? readProjects(props, instance, signal) : emptyChoices.projects]);
  const reagents = new Map<string, string>(), sourceBindings = new Map<string, string>();
  for (const source of geometry.sources) {
    if (!source.active || !source.grid) continue;
    const key = pair(String(source.grid.x), String(source.grid.y));
    reagents.set(key, directory.sourceNames.get(source.source_id.toLowerCase())!);
    sourceBindings.set(key, pair(source.source_id, source.batch_id.toLowerCase()));
  }
  return { ...result, reagents, projects, sourceBindings };
}
export function choiceIssue(steps: Step[], tubes: Tube[], choices: PlanChoices, t: Translate) {
  const unavailable = (field: string, value: string) => field + " · " + t("retiredChoice") + " · " + value + " · " + t("choose");
  for (const tube of tubes) if (tube.id && !choices.tubes.has(tube.id)) return unavailable(t("target_tube"), tube.id);
  for (const [index, { fields, action }] of steps.entries()) {
    const selections = [[F.Target, fields[F.Target], choices.tubes, t("target_tube")],
      [F.X, pair(fields[F.X], fields[F.Y]), choices.reagents, t("reagent")],
      [F.Project, pair(fields[F.Project], fields[F.Version]), choices.projects, t("projectChoice")]] as const;
    for (const [field, selected, options, title] of selections) {
      if (stepFields[action].includes(field) && selected && !options.has(selected))
        return t("step") + " " + (index + 1) + " · " + unavailable(title, selected);
    }
  }
}
