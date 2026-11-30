import "@a2ui/lit";
import { MessageProcessor } from "@a2ui/web_core";
import { sharedCatalog } from "./src/index.js";
import { render } from "lit";
import { layoutControls } from "./src/layout-controls.js";
import { connectLayout, initialLayout } from "./src/layout.js";
const processor = new MessageProcessor([sharedCatalog]),
  messages = [];
const make = (id, component, config) => {
  const components = [{ id: "root", component, config: JSON.stringify(config) }];
  const message = processor.model.getSurface(id)
    ? { updateComponents: { surfaceId: id, components } }
    : { createSurface: { surfaceId: id, catalogId: sharedCatalog.id, components } };
  processor.processMessages([{ version: "1.0", ...message }]);
  return processor.model.getSurface(id);
};
const root = document.querySelector("#workspace");
root.surface = make("layout", "WorkspaceLayout", {});
await root.updateComplete;
await root.querySelector("workspace-layout").updateComplete;
let saved = JSON.parse(localStorage.getItem("example-layout") ?? "null") ?? initialLayout;
const layout = connectLayout(root.querySelector("workspace-layout"), saved);
document.querySelector("#layout-toggle").onclick = () => {
  const dialog = document.querySelector("dialog");
  render(
    layoutControls({
      layout,
      saved,
      save: (value) => {
        saved = value;
        localStorage.setItem("example-layout", JSON.stringify(value));
      },
      dismiss: () => dialog.close(),
    }),
    dialog,
  );
  dialog.showModal();
};
const chat = root.querySelector('[data-zone="chat"]');
function draw() {
  chat.surface = make("chat", "SectionChat", {
    tab: "notes",
    title: "Заметки",
    topic: "one",
    topics: [{ id: "one", name: "Пример" }],
    messages,
  });
}
draw();
root.querySelector('[data-zone="work"]').textContent = "Самостоятельный пример рабочего пространства";
root.addEventListener("workspace-command", (e) => {
  const { kind, params, resolve } = e.detail;
  if (kind === "chat") {
    messages.push({ id: crypto.randomUUID(), role: "user", text: params.text, refs: [] });
    draw();
  }
  resolve(null);
});
