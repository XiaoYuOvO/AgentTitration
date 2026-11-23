import type { TypertClientRemote, TypertDisposer } from "@deepseek-ai/dsh-typert-protocol";
import { TYPERT_REMOTE } from "agent-titration/remote";
import { DrugPanel } from "./drug-panel.js";
import { dictionaries, type Translate } from "./locale.js";

const id = "at-lab-data";
const namespace = "agent-titration.panel";
function PanelIcon({ size }: { size: number }) { return <span aria-hidden="true" style={{ fontSize: size }}>⚗</span>; }

type MainOptions = { name: "main"; key: string; locale: string; inject(): { lab: TypertClientRemote["labData"] } };
type SidebarOptions = { name: "sidebar.panellist"; id: string; locale: string; label(): string };
interface PanelContext {
  inject(names: readonly string[], apply: (ctx: PanelContext) => void): unknown;
  remote: TypertClientRemote;
  locale: { register(name: string, values: typeof dictionaries): () => void; bind(name: string): Translate };
  slots: {
    inject(name: MainOptions["name"] | SidebarOptions["name"], callback: () => () => void): unknown;
    register(options: MainOptions, component: typeof DrugPanel): () => void;
    register(options: SidebarOptions, component: typeof PanelIcon): () => void;
  };
  effect(callback: () => () => void, label: string): unknown;
}
export const inject = ["remote", "locale", "slots"];
export async function apply(ctx: PanelContext): Promise<TypertDisposer> {
  const dispose = await ctx.remote.$mount(TYPERT_REMOTE);
  try {
    ctx.effect(() => ctx.locale.register(namespace, dictionaries), "agent-titration locale");
    const t = ctx.locale.bind(namespace);
    ctx.inject(["remote.labData", "slots"], mounted => {
      const lab = mounted.remote.labData;
      mounted.slots.inject("main", () => mounted.slots.register({ name: "main", key: id, locale: namespace, inject: () => ({ lab }) }, DrugPanel));
      mounted.slots.inject("sidebar.panellist", () => mounted.slots.register({ name: "sidebar.panellist", id, locale: namespace, label: () => t("panel") }, PanelIcon));
    });
    return dispose;
  } catch (error) { await dispose(); throw error; }
}
