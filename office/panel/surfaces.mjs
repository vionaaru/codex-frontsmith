import { AgentToRendererMessageSchema } from "@a2ui/web_core/v1_0";
import { officeCatalogId } from "./catalog.mjs";
import { validateWorkspaceConfig } from "../../packages/workspace-ui/src/schema.js";
const basic = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";
const officeTypes = new Set([
  "OfficeHeading",
  "OfficeActions",
  "OfficeRecords",
  "ApprovalCard",
  "OfficeTable",
  "OfficeJournal",
  "OfficeResults",
  "ConnectionStatus",
  "DesignProgress",
  "OperationProgress",
]);
const nativeViews = new Set([
  "overview",
  "customers",
  "work",
  "results",
  "tasks",
  "services",
  "schedule",
  "dialogs",
  "dispatcher",
]);
export function workSurface(config) {
  const { tab, pending, operations, results } = config;
  const parts = [];
  const add = (id, component, payload = {}) =>
    parts.push({ id, component, "@catalogId": officeCatalogId, config: JSON.stringify(payload) });
  if (!nativeViews.has(tab.id))
    add("heading", "OfficeHeading", { title: tab.title, description: tab.description });
  if (operations.length || tab.id === "brand")
    add("commands", "OfficeActions", {
      operations,
      defaults: config.defaults,
      site: config.site,
      nativePreview: config.nativePreview,
      section: tab.id,
    });
  if (tab.id === "brand" && config.brandStatus) add("design", "DesignProgress", config.brandStatus);
  if (tab.id === "settings")
    add("connections", "ConnectionStatus", {
      connections: config.connections,
      canLogin: config.canLogin,
      dictation: config.dictation,
      plannerInstruction: config.plannerInstruction,
    });
  if (config.progress?.length) add("runs", "OperationProgress", { runs: config.progress });
  for (const p of pending)
    add("review_" + p.id.replaceAll("-", "_"), "ApprovalCard", {
      proposal: p,
      operations,
      defaults: config.defaults,
      sources: config.sources,
      actionLabels: config.actionLabels,
    });
  if (nativeViews.has(tab.id)) add("records", "OfficeRecords", { section: tab.id });
  if ((!tab.builtin || tab.revision > 0) && tab.sources.length)
    add("table", "OfficeTable", { tab, extra: config.extra });
  if (tab.id === "journal") add("journal", "OfficeJournal", { activity: config.activity });
  if (results.length) add("results", "OfficeResults", { results });
  return {
    version: "1.0",
    createSurface: {
      surfaceId: "work",
      catalogId: basic,
      sendDataModel: false,
      components: [{ id: "root", component: "Column", children: parts.map((p) => p.id) }, ...parts],
    },
  };
}
export function validateSurfaces(messages) {
  for (const message of messages) {
    AgentToRendererMessageSchema.parse(message);
    const { surfaceId, components } = message.createSurface;
    const ids = new Set();
    for (const block of components) {
      if (ids.has(block.id)) throw Error("Повтор идентификатора компонента");
      ids.add(block.id);
      if (surfaceId === "work" && block.component !== "Column" && !officeTypes.has(block.component))
        throw Error("Неизвестный офисный компонент");
      if (surfaceId !== "work") validateWorkspaceConfig(block.component, block.config);
      else if (block.config) JSON.parse(block.config);
    }
    if (!ids.has("root") || components.some((b) => b.children?.some((id) => !ids.has(id))))
      throw Error("Неполная поверхность");
  }
  return messages;
}
