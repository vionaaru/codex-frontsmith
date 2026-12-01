import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { checkBrowser } from "./panel-browser.mjs";

const root = await mkdtemp(path.join(os.tmpdir(), "frontsmith-panel-test-"));
Object.assign(process.env, {
  FRONTSMITH_BUSINESS_ROOT: path.join(root, "business"),
  FRONTSMITH_DATA_ROOT: path.join(root, "data"),
  FRONTSMITH_CODEX_HOST_ROOT: path.join(root, "host"),
});
await mkdir(process.env.FRONTSMITH_BUSINESS_ROOT);
const { openOfficeDb, migrate } = await import("../office/lib/db.mjs");
const { syncBusinessProjection, importCatalog } = await import("../office/lib/import.mjs");
const { freePort } = await import("../services/crm/runtime.mjs");
const { createOfficeServer } = await import("../office/server.mjs");
const profile = JSON.parse(await readFile("blueprints/generic-service/business.example.json", "utf8"));
profile.businessName = "Мастерская Пример";
profile.hours = { days: [1, 2, 3, 4, 5, 6, 7], start: "09:00", end: "18:00" };
profile.services = [
  {
    id: "visit",
    name: "Выезд",
    category: "other",
    priceFrom: 500,
    durationMinutes: 30,
    description: "Базовые условия",
  },
];
const file = path.join(process.env.FRONTSMITH_BUSINESS_ROOT, "business.json");
await writeFile(file, JSON.stringify(profile));
const { saveLink } = await import("../office/customers/identity.mjs");
const { designStatus } = await import("../scripts/lib/design-progress.mjs");
const { readDispatcher, emptyKnowledge } = await import("../services/conversation/dispatcher-settings.mjs");
const customerId = randomUUID();
const db = openOfficeDb();
migrate(db);
syncBusinessProjection(db, profile);
importCatalog(db, profile);
saveLink(db, { clientId: customerId, provider: "synthetic", instance: "local", externalId: "one" });
db.close();
let online = true,
  blockPrivacy = false,
  calls = 0,
  cited = null,
  nextStorage = false;
let started;
const slowStarted = new Promise((ok) => (started = ok));
const runtime = {
  host: {
    async openConversation({ context }) {
      this.context = context;
      if (blockPrivacy) throw Object.assign(Error("Privacy Service недоступен"), { status: 503 });
      return { conversationId: "synthetic", privacySessionId: "synthetic" };
    },
    async send(id, text, { signal } = {}) {
      calls++;
      if (text === "Долгий ответ") {
        started();
        await new Promise((ok, no) =>
          signal.addEventListener("abort", () => no(signal.reason), { once: true }),
        );
      }
      const research = this.context.includes("research.md"),
        design = this.context.includes("фирменную тему"),
        dispatcher = this.context.includes("черновик публичных знаний");
      if (research) {
        const materials = JSON.parse(text);
        assert(materials.some((d) => d.text.includes("PDF_SYNTHETIC")));
        assert(materials.some((d) => d.text.includes("SLIDE_SYNTHETIC")));
        assert(materials.some((d) => d.text.includes("DOC_SYNTHETIC")));
        assert(materials.some((d) => d.text.includes("palette")));
      }
      if (research || design || dispatcher) {
        const answer = research
          ? "# Исследование\nИсточник — material.md. Требуется согласовать бренд."
          : JSON.stringify(
              design
                ? { brand: JSON.parse(text).example, rationale: "Утверждённые цвета синтетической компании." }
                : { ...emptyKnowledge(), about: "Выездная мастерская" },
            );
        return { text: answer, modelText: answer };
      }
      const planner = text.includes('"catalog"') && text.includes('"description"');
      if (planner && JSON.parse(text).description.includes("Проверка отклонения поля")) {
        const answer = JSON.stringify({
          title: "Проверка",
          sources: ["customers"],
          actions: [],
          fields: [{ source: "customers", key: "phone", label: "Телефон", storage: true }],
        });
        return { text: answer, modelText: answer };
      }
      const output = planner
        ? {
            title: "Выезды",
            sources: ["tasks"],
            fields: [
              { source: "tasks", key: "title", label: "Следующее действие" },
              ...(nextStorage
                ? [{ source: "tasks", key: "dispatch_zone", label: "Район", storage: true }]
                : []),
            ],
            filters: [],
            actions: ["task.create"],
            requested: ["Работа с задачами"],
            suggested: ["Следующее действие"],
            questions: [],
          }
        : {
            text: "Подготовлено для проверки",
            references: cited ? [cited] : [],
            operation: text.includes("задачу") ? "task.create" : null,
            arguments: { title: "Позвонить мастеру", dueAt: "" },
          };
      return { text: JSON.stringify(output), modelText: JSON.stringify(output) };
    },
  },
  privacy: { prepare: async ({ text }) => ({ text }) },
};
const port = await freePort(),
  url = "http://127.0.0.1:" + port;
const opts = {
  port,
  now: () => new Date("2026-11-30T07:00:00Z"),
  panelOptions: { ai: () => (online ? runtime : null) },
  connectProvider: async () => ({
    provider: {
      name: "synthetic",
      getCustomer: async (id) => (id === customerId ? { id } : null),
      listCustomers: async () => ({ items: [] }),
      resolveDisplayData: async () => new Map(),
    },
    stop: async () => {},
  }),
};
let office;
async function start() {
  office = createOfficeServer(opts);
  await new Promise((ok) => office.server.listen(port, "127.0.0.1", ok));
}
await start();
const state = async (tab, topic) =>
  (
    await (
      await fetch(
        url + "/api/panel/state?tab=" + encodeURIComponent(tab) + (topic ? "&topic=" + topic : ""),
        { headers: { connection: "close" } },
      )
    ).json()
  ).data;
const config = (s, area) => {
  const blocks = s.views.find((v) => v.createSurface.surfaceId === area).createSurface.components;
  if (area === "work")
    return {
      pending: blocks.filter((b) => b.component === "ApprovalCard").map((b) => JSON.parse(b.config).proposal),
    };
  return JSON.parse(blocks[0].config);
};
async function call(ctx, kind, params = {}, key = randomUUID()) {
  const resp = await fetch(url + "/api/panel/action", {
    method: "POST",
    headers: { "content-type": "application/json", "x-frontsmith-office": "1", connection: "close" },
    body: JSON.stringify({ kind, requestId: key, tab: ctx.tab.id, topic: ctx.topic, ...params }),
  });
  const b = await resp.json();
  if (!resp.ok) throw Object.assign(Error(b.error.message), { status: resp.status });
  return b.data;
}

try {
  for (const name of ["install", "transcribe"]) {
    const type = name === "install" ? "application/json" : "application/octet-stream";
    const route = url + "/api/panel/dictation/" + name;
    const post = async (headers, body) =>
      (await fetch(route, { method: "POST", headers: { "content-type": type, ...headers }, body })).status;
    assert.equal(await post({}, "{}"), 403);
    assert.equal(await post({ "x-frontsmith-office": "1", origin: "https://other.invalid" }, "{}"), 403);
    if (name === "install")
      assert.equal(await post({ "x-frontsmith-office": "1" }, JSON.stringify({ url: "local" })), 400);
    else assert.equal(await post({ "x-frontsmith-office": "1" }, Buffer.alloc(10)), 503);
  }
  const company = await state("company"),
    tasks = await state("tasks"),
    services = await state("services"),
    schedule = await state("schedule");
  assert(company.views.every((v) => v.version === "1.0"));
  assert(!config(company, "navigation").tabs.some((t) => t.id === "results"));
  let p = await call(tasks, "preview", { operation: "task.create", args: { title: "Позвонить", dueAt: "" } });
  const key = randomUUID();
  const result = await call(tasks, "apply", { proposal: p.id }, key);
  assert.deepEqual(await call(tasks, "apply", { proposal: p.id }, key), result);
  assert.equal((await (await fetch(url + "/api/tasks")).json()).data.length, 1);
  const preview = () =>
    call(services, "preview", {
      operation: "service.description",
      args: { code: "visit", description: "Уточнённые условия" },
    });
  const a = await preview(),
    b = await preview();
  await call(services, "apply", { proposal: a.id });
  await assert.rejects(call(services, "apply", { proposal: b.id }), /изменилась/);
  p = await call(schedule, "preview", {
    operation: "slot.check",
    args: { code: "visit", date: "2026-12-01", time: "12:00" },
  });
  assert.equal(p.slot.key, "2026-12-01T12:00");
  assert(p.slot.available);
  const booking = { code: "visit", customerId, date: "2026-12-01", time: "12:00" };
  const first = await call(schedule, "preview", { operation: "slot.book", args: booking }),
    second = await call(schedule, "preview", { operation: "slot.book", args: booking });
  await call(schedule, "apply", { proposal: first.id });
  await assert.rejects(call(schedule, "apply", { proposal: second.id }), /Интервал изменился/);
  const unavailable = await call(schedule, "preview", { operation: "slot.check", args: booking });
  assert(!unavailable.slot.available);
  assert(unavailable.slot.options.length > 0);
  const run = async (ctx, operation, args = {}) =>
    call(ctx, "apply", { proposal: (await call(ctx, "preview", { operation, args })).id });
  await run(services, "service.create", {
    code: "repair",
    name: "Ремонт",
    description: "С осмотром",
    price: "450",
    duration: "45",
  });
  const brand = await state("brand");
  const input = {
    file: { name: "material.md", base64: Buffer.from("PRIVATE_SOURCE_SYNTHETIC").toString("base64") },
  };
  await run(brand, "brand.add", input);
  const { zipSync, strToU8 } = await import("fflate");
  const { createCanvas } = await import("@napi-rs/canvas");
  const content = "BT /F1 12 Tf 14 50 Td (PDF_SYNTHETIC) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length " + content.length + " >>\nstream\n" + content + "\nendstream",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((o, i) => {
    offsets.push(pdf.length);
    pdf += i + 1 + " 0 obj\n" + o + "\nendobj\n";
  });
  const xref = pdf.length;
  pdf +=
    "xref\n0 6\n0000000000 65535 f \n" +
    offsets
      .slice(1)
      .map((n) => String(n).padStart(10, "0") + " 00000 n \n")
      .join("") +
    "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" +
    xref +
    "\n%%EOF";
  const logo = createCanvas(20, 20);
  const pen = logo.getContext("2d");
  pen.fillStyle = "#1144bb";
  pen.fillRect(0, 0, 20, 20);
  for (const [name, bytes] of [
    ["sample.pdf", Buffer.from(pdf)],
    ["sample.docx", zipSync({ "word/document.xml": strToU8("<w:t>DOC_SYNTHETIC</w:t>") })],
    ["sample.pptx", zipSync({ "ppt/slides/slide1.xml": strToU8("<a:t>SLIDE_SYNTHETIC</a:t>") })],
    ["logo.png", logo.toBuffer("image/png")],
  ]) {
    await run(brand, "brand.add", { file: { name, base64: Buffer.from(bytes).toString("base64") } });
  }
  for (const op of ["brand.research", "brand.design", "brand.preview", "website.build", "website.check"])
    await run(brand, op);
  assert((await designStatus()).stages.every((s) => s.status === "complete"));
  const website = await readFile(
    path.join(process.env.FRONTSMITH_BUSINESS_ROOT, "website", "index.html"),
    "utf8",
  );
  assert(!website.includes("PRIVATE_SOURCE_SYNTHETIC"));
  assert(website.includes("Ремонт"));
  const dispatcher = await state("dispatcher");
  await run(dispatcher, "dispatcher.prepare", { material: "Выездная мастерская" });
  assert.equal(readDispatcher().active, null);
  await run(dispatcher, "dispatcher.check");
  await run(dispatcher, "dispatcher.activate");
  assert.equal(readDispatcher().active.knowledge.about, "Выездная мастерская");
  console.log(
    "PASS slot race + alternatives, new service, brand materials → five checkpoints → website, dispatcher approval",
  );
  await call(company, "chat", { text: "Условия выезда обсуждены" });
  cited = config(await state("company"), "chat").messages[0].id;
  await call(tasks, "chat", { text: "Подготовь задачу" });
  const withChat = await state("tasks");
  assert(
    config(withChat, "chat")
      .messages.at(-1)
      .refs.some((r) => r.id === cited && r.tab === "company"),
  );
  assert(!config(withChat, "chat").messages.some((r) => r.text === "Условия выезда обсуждены"));
  await call(tasks, "apply", { proposal: config(withChat, "work").pending[0].id });
  assert.equal((await (await fetch(url + "/api/tasks")).json()).data.length, 2);
  const slow = call(tasks, "chat", { text: "Долгий ответ" });
  slow.catch(() => {});
  await slowStarted;
  await call(tasks, "stopChat");
  await assert.rejects(slow, /остановлен/);
  assert(!config(await state("tasks"), "chat").messages.some((m) => m.text === "Долгий ответ"));
  const { PanelStore, operatorSearchTool, companyKey } = await import("../office/panel/store.mjs");
  const searchStore = new PanelStore();
  try {
    const search = operatorSearchTool(() => searchStore);
    assert(
      (
        await search.handler({ query: "УСЛОВИЯ", tab: "company" }, { tenantId: "office-" + companyKey() })
      ).includes(cited),
    );
    await assert.rejects(search.handler({ query: "" }, { tenantId: "visitor" }), /Недоступная история/);
  } finally {
    searchStore.close();
  }
  blockPrivacy = true;
  const previous = calls;
  await assert.rejects(call(tasks, "chat", { text: "Запрещённая отправка" }), /Privacy/);
  assert.equal(previous, calls);
  blockPrivacy = false;
  online = false;
  await assert.rejects(call(tasks, "tabPlan", { description: "Выезды" }), /ChatGPT/);
  online = true;
  const settings = await state("settings");
  const description = "  Выезды\nПоля: Задача, Срок, Код ворот  ";
  const trial = await call(settings, "tabTrial", { description });
  const prompt = JSON.parse(
    settings.views.at(-1).createSurface.components.find((c) => c.component === "ConnectionStatus").config,
  ).plannerInstruction;
  assert.equal(runtime.host.context, prompt);
  assert.equal(trial.plan.description, description);
  assert.deepEqual(trial.comparison.find((f) => f.term === "задача").included, ["tasks.title"]);
  assert.deepEqual(
    trial.comparison.find((f) => f.term === "срок"),
    { term: "срок", catalog: ["tasks.due_at"], included: [] },
  );
  assert.deepEqual(
    trial.comparison.find((f) => f.term === "код ворот"),
    { term: "код ворот", catalog: [], included: [] },
  );
  await assert.rejects(
    call(settings, "tabTrial", { description: "Проверка отклонения поля" }),
    /CustomerProvider.*Телефон/,
  );
  assert.deepEqual(await state("settings"), settings);
  const tabPreview = await call(tasks, "tabPlan", { description: "Работать с выездными задачами" });
  assert(!config(await state("tasks"), "navigation").tabs.some((t) => t.title === "Выезды"));
  const custom = await call(tasks, "apply", { proposal: tabPreview.id, title: "Выезды" });
  assert.equal((await state(custom.tab)).tab.title, "Выезды");
  const customCtx = await state(custom.tab);
  nextStorage = true;
  const storagePlan = await call(customCtx, "tabPlan", { description: "Добавить район", edit: custom.tab });
  await assert.rejects(call(customCtx, "apply", { proposal: storagePlan.id }), /отдельно/);
  await call(customCtx, "apply", { proposal: storagePlan.id, allowStorage: true });
  const record = result.record;
  await call(customCtx, "extra", {
    source: "tasks",
    record,
    field: "dispatch_zone",
    value: "Запад",
    before: "",
  });
  assert((await state(custom.tab)).views.some((v) => JSON.stringify(v).includes("Запад")));
  nextStorage = false;
  const rejected = await call(customCtx, "tabPlan", { description: "Удалить поле", edit: custom.tab });
  await call(customCtx, "reject", { proposal: rejected.id });
  assert((await state(custom.tab)).tab.fields.some((f) => f.key === "dispatch_zone"));
  const withoutField = await call(customCtx, "tabPlan", { description: "Скрыть район", edit: custom.tab });
  await call(customCtx, "apply", { proposal: withoutField.id });
  assert(!(await state(custom.tab)).tab.fields.some((f) => f.key === "dispatch_zone"));
  nextStorage = true;
  const withField = await call(customCtx, "tabPlan", { description: "Вернуть район", edit: custom.tab });
  await call(customCtx, "apply", { proposal: withField.id, allowStorage: true });
  nextStorage = false;
  assert((await state(custom.tab)).views.some((v) => JSON.stringify(v).includes("Запад")));
  const e1 = await call(services, "tabPlan", { description: "Описать цены выездов", edit: "services" });
  const e2 = await call(services, "tabPlan", { description: "Конкурентный вариант", edit: "services" });
  await call(services, "apply", { proposal: e1.id, title: "Прайс" });
  await assert.rejects(call(services, "apply", { proposal: e2.id }), /изменилась/);
  await call(services, "resetTab", { revision: (await state("services")).tab.revision });
  assert.equal((await state("services")).tab.title, "Услуги и цены");
  const order = config(await state("company"), "navigation")
    .tabs.map((t) => t.id)
    .reverse();
  await call(company, "reorder", { order });
  await office.close();
  await start();
  assert.deepEqual(
    config(await state("company"), "navigation").tabs.map((t) => t.id),
    order,
  );
  assert.equal((await state("company")).topic, company.topic);
  console.log(
    "PASS protocol, profile gating, idempotency, stale preview, exact slot, cross-section history, privacy refusal, chat/button parity, tab planning and restart",
  );
  await checkBrowser({ root, url });
  console.log(
    "PASS real Windows browser, dictation to draft, switching sections, keyboard divider, layout persistence, read-only planner prompt and field comparison, Prompt Manager preview, compact view and independent workspace package",
  );
  profile.blueprint = "auto-service";
  await writeFile(file, JSON.stringify(profile));
  assert(config(await state("company"), "navigation").tabs.some((t) => t.id === "results"));
  {
    const autoCustomers = await state("customers"),
      autoWork = await state("work"),
      autoResults = await state("results");
    const vehicle = await run(autoCustomers, "vehicle.add", {
      customerId,
      make: "Учебная",
      model: "Модель",
      plate: "А123АА77",
    });
    const inquiry = await run(autoWork, "inquiry.create", { customerId, description: "Замена детали" });
    const order = await run(autoWork, "order.create", { id: inquiry.record, vehicleId: vehicle.record });
    await run(autoWork, "order.part", { id: order.record, title: "Деталь", price: "150", quantity: "2" });
    await run(autoWork, "order.service", { id: order.record, code: "repair", price: "450", quantity: "1" });
    await run(autoWork, "order.status", {
      id: order.record,
      status: "awaiting_approval",
      note: "Смета готова",
    });
    await run(autoWork, "order.cost", {
      id: order.record,
      decision: "Согласовано",
      total: "750",
      note: "Решение учебного клиента",
    });
    for (const status of ["in_progress", "ready", "completed"])
      await run(autoWork, "order.status", { id: order.record, status, note: "Учебный заказ" });
    await run(autoResults, "order.result", {
      id: order.record,
      actualDurationMinutes: "45",
      total: "750",
      note: "Учебная проверка",
    });
    console.log(
      "PASS auto-service vehicle → inquiry → order → parts and services → cost approval → completed work. Synthetic evidence: " +
        root,
    );
  }
} finally {
  await office.close();
}
