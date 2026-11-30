import { z } from "zod";
export const catalogId = "urn:frontsmith:workspace:1";
const key = z.string().min(1).max(100);
const reference = z.union([
  z.object({ id: key, tab: key, topic: key }),
  z.object({ route: z.string().min(1) }),
  z.object({ action: key, title: z.string() }),
]);
const schemas = {
  WorkspaceLayout: z.object({}),
  WorkspaceNavigation: z.object({
    active: key,
    tabs: z.array(z.object({ id: key, title: z.string().min(1), builtin: z.boolean().optional() })),
  }),
  SectionChat: z.object({
    tab: key,
    title: z.string(),
    topic: key,
    topics: z.array(z.object({ id: key, name: z.string() })),
    messages: z.array(
      z.object({
        id: key,
        role: z.enum(["assistant", "system", "user"]),
        text: z.string(),
        refs: z.array(reference),
      }),
    ),
  }),
};
export function validateWorkspaceConfig(name, encoded) {
  const schema = schemas[name];
  if (!schema) throw new Error("Неизвестный компонент рабочего пространства");
  schema.parse(JSON.parse(encoded));
}
