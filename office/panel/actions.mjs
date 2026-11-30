import { readFile, mkdir, writeFile, lstat } from "node:fs/promises";
import path from "node:path";
import * as ops from "../lib/operations.mjs";
import { syncBusinessProjection, importCatalog } from "../lib/import.mjs";
import {
  availableSlots,
  bookingSettings,
  durationMinutes,
  decideAppointment,
  parseSlotKey,
  slotProblem,
} from "../lib/booking.mjs";
import { businessPath } from "../../scripts/lib/paths.mjs";
import { vocabularyFor } from "../../scripts/lib/blueprints.mjs";
import {
  dispatcherStatus,
  dispatcherProfile,
  changeDispatcher,
  validateKnowledge,
} from "../../services/conversation/dispatcher-settings.mjs";
import { loadBrand, validateBrand } from "../../scripts/lib/brand.mjs";
import { renderWebsite } from "../../scripts/lib/render-website.mjs";
import { checkpoint, designStatus } from "../../scripts/lib/design-progress.mjs";
import {
  artifact,
  applyFiles,
  brandDraft,
  parseOutput,
  websiteCheck,
  workflows,
  workflowDraft,
  currentHash,
} from "./artifacts.mjs";
import { digest, problem } from "./store.mjs";

const safeText = (v, n = 6000) => typeof v === "string" && v.trim().length > 0 && v.length <= n;
function validateFields(operation, args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw problem("Проверьте поля действия.");
  const result = {};
  for (const field of operation.fields) {
    const v = args[field.id];
    if (field.type === "file") {
      if (
        !v ||
        !safeText(v.name, 120) ||
        !/^([\p{L}\p{N} _-]+)\.(md|txt|csv|pdf|pptx|docx|png|jpg|jpeg)$/iu.test(v.name) ||
        !safeText(v.base64, 8_000_000) ||
        !/^[A-Za-z0-9+/]+=*$/.test(v.base64)
      )
        throw problem("Выберите документ или изображение до 6 МБ с обычным именем.");
      result[field.id] = { name: v.name, base64: v.base64 };
      continue;
    }
    if (!safeText(v) && !(field.id === "dueAt" && !v)) throw problem("Заполните поле «" + field.label + "».");
    if (field.type === "number" && (!Number.isFinite(Number(v)) || Number(v) < 0 || Number(v) > 1e9))
      throw problem("Неверное число в поле «" + field.label + "».");
    if (field.options && !field.options.includes(v)) throw problem("Выберите значение из списка.");
    if (field.type === "date" && v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw problem("Проверьте дату.");
    result[field.id] = String(v ?? "").trim();
  }
  return result;
}
const sourceFor = {
  vehicle: "vehicles",
  task: "tasks",
  inquiry: "inquiries",
  order: "work_orders",
  appointment: "appointments",
};
export async function prepareAction({ operation, input, db, profile, provider, ask, now }) {
  const args = validateFields(operation, input);
  const id = operation.id;
  const body = { operation: id, title: operation.title, args, before: [], preview: [], refs: [] };
  for (const field of operation.fields) {
    if (field.type === "file") continue;
    body.preview.push(
      field.label + " — " + (field.optionLabels?.[args[field.id]] ?? (args[field.id] || "без срока")),
    );
    if (
      field.type === "customer" &&
      !(await (await provider({ required: true })).getCustomer(args[field.id]))
    )
      throw problem("Клиент не найден в CRM.", 404);
    if (sourceFor[field.type] || field.type === "service") {
      const table = sourceFor[field.type] ?? "services";
      const row = db
        .prepare("SELECT * FROM " + table + " WHERE " + (field.type === "service" ? "code" : "id") + "=?")
        .get(args[field.id]);
      if (!row) throw problem("Запись не найдена. Обновите данные.", 404);
      body.before.push({ type: field.type, id: row.id, revision: row.revision });
      body.refs.push({
        record: row.id,
        route: {
          vehicle: "vehicles/" + row.id,
          task: "tasks?status=all&record=" + row.id,
          inquiry: "inquiries/" + row.id,
          order: "orders/" + row.id,
          service: "services?record=" + row.id,
          appointment: "schedule?record=" + row.id + "&from=" + row.starts_at?.slice(0, 10),
        }[field.type],
      });
      if (id === "service.description") body.preview.unshift("Прежнее описание — " + (row.description ?? ""));
      if (id === "service.price")
        body.preview.unshift(
          "Прежняя цена — " +
            (row.base_price_kopecks == null ? "по согласованию" : row.base_price_kopecks / 100),
        );
    }
  }
  if (id === "order.create") {
    const inquiry = db.prepare("SELECT customer_id,vehicle_id FROM inquiries WHERE id=?").get(args.id);
    const vehicle = db.prepare("SELECT customer_id FROM vehicles WHERE id=?").get(args.vehicleId);
    if (
      inquiry.customer_id !== vehicle.customer_id ||
      (inquiry.vehicle_id && inquiry.vehicle_id !== args.vehicleId)
    )
      throw problem("Выберите автомобиль клиента из обращения.");
  }
  if (id === "customer.openNew" || id === "customer.openEdit")
    body.preview = ["Контакты будут открыты в форме CRM. Сохраните карточку после проверки."];
  if (id.startsWith("dispatcher.") && id !== "dispatcher.prepare") {
    const state = await dispatcherStatus(profile);
    body.revision = state.revision;
    body.sourceVersion = state.sourceHash;
    body.preview = [state.preview, ...state.errors];
    if (id === "dispatcher.activate")
      body.preview.unshift("После подтверждения проверенные знания станут доступны посетителям сайта.");
    if (id === "dispatcher.rollback") body.preview.unshift("Предыдущая проверенная версия станет активной.");
  }
  if (id === "service.create") {
    if (
      !/^[a-z0-9-]{1,64}$/.test(args.code) ||
      !Number.isInteger(Number(args.duration)) ||
      Number(args.duration) < 5 ||
      Number(args.duration) > 1440
    )
      throw problem("Укажите код из латинских букв, цифр и дефисов и длительность от 5 до 1440 минут.");
    if (db.prepare("SELECT 1 FROM services WHERE code=?").get(args.code))
      throw problem("Такой код уже используется.", 409);
    body.preview.push("Подтверждение добавит услугу с ценой от " + args.price + " в публичный каталог.");
  }
  if (id.startsWith("service."))
    body.preview.push("Изменение каталога увидит диспетчер. Для сайта потребуется обновление черновика.");
  if (id.startsWith("slot.")) {
    const settings = bookingSettings(await dispatcherProfile(profile));
    if (!settings.configured) throw problem("Настройте часы и часовой пояс компании.");
    const service = db.prepare("SELECT * FROM services WHERE code=? AND is_active=1").get(args.code);
    if (!service) throw problem("Услуга недоступна для записи.");
    const starts = parseSlotKey(args.date + "T" + args.time, settings.timeZone);
    const issue = slotProblem(db, settings, service, starts, now());
    const options = issue
      ? availableSlots(db, settings, service, { now: now(), fromDate: args.date, limit: 8, perDay: 8 })
      : [];
    if (issue && id === "slot.book")
      throw problem("Это время уже недоступно. Проверьте время и выберите другой интервал.", 409);
    body.slot = {
      code: args.code,
      available: !issue,
      options,
      key: args.date + "T" + args.time,
      timezone: settings.timeZone,
      settings: digest(JSON.stringify(settings)),
    };
    body.preview = [
      (issue ? "Занято или недоступно — " : "Свободно — ") +
        args.date +
        " " +
        args.time +
        " · " +
        settings.timeZone,
    ];
  }
  if (Object.hasOwn(workflows, id)) {
    body.files = await workflowDraft(id, args);
    body.preview = body.files.filter((f) => f.file.endsWith(".md")).map((f) => f.content);
  } else if (id === "profile.save") {
    const days = args.days.split(",").map((s) => Number(s.trim()));
    const proposed = {
      ...profile,
      businessName: args.businessName,
      timeZone: args.timeZone,
      hours: { days, start: args.start, end: args.end },
    };
    if (
      !bookingSettings({ timeZone: args.timeZone, hours: proposed.hours }).configured ||
      days.some((d) => !Number.isInteger(d) || d < 1 || d > 7)
    )
      throw problem("Проверьте часовой пояс, рабочие дни и часы.");
    body.files = [await artifact("business.json", JSON.stringify(proposed, null, 2) + "\n")];
  } else if (id === "brand.add") {
    body.preview = [
      args.file.name + " · " + Buffer.from(args.file.base64, "base64").length + " байт · приватные материалы",
    ];
  } else if (id === "brand.preview") {
    const status = await designStatus(),
      brand = await loadBrand();
    if (!brand || status.stages.find((s) => s.stage === "brand")?.status !== "complete")
      throw problem("Сначала проверьте исследование и фирменное оформление.");
    body.dependencies = { "design/brand.json": await currentHash("design/brand.json") };
    body.brand = brand;
    body.sourceHash = status.input;
    body.files = [
      await artifact(
        "design/review/preview.md",
        "Владелец проверил предпросмотр сайта, таблицы офиса и чат-виджета в обеих темах.",
      ),
    ];
    body.preview = ["Проверьте обе темы и подтвердите применение оформления."];
  } else if (id === "brand.logo") {
    if (!/^[\p{L}\p{N} _-]+\.(png|jpe?g)$/iu.test(args.name))
      throw problem("Выберите ранее добавленный файл PNG или JPEG.");
    const source = businessPath("design", "inputs", args.name),
      stat = await lstat(source);
    if (!stat.isFile() || stat.size > 6_000_000) throw problem("Проверьте исходное изображение.");
    const bytes = await readFile(source),
      brand = await loadBrand();
    if (!brand) throw problem("Сначала подготовьте оформление.");
    const name = "logo-" + digest(bytes).slice(0, 12) + path.extname(args.name).toLowerCase();
    body.dependencies = { ["design/inputs/" + args.name]: digest(bytes) };
    const target = await artifact("design/public/" + name, bytes.toString("base64"));
    target.encoding = "base64";
    body.files = [
      target,
      await artifact(
        "design/brand.json",
        JSON.stringify(validateBrand({ ...brand, logo: name }), null, 2) + "\n",
      ),
    ];
    body.preview = [
      "После подтверждения файл " + args.name + " станет доступен для показа на сайте и в офисе.",
    ];
  } else if (id === "brand.research" || id === "brand.design") {
    body.sourceHash = (await designStatus()).input;
    if (id === "brand.design")
      body.dependencies = { "design/research.md": await currentHash("design/research.md") };
    body.files = await brandDraft(id, ask);
    body.preview = body.files.map((f) => f.content);
  } else if (id === "dispatcher.prepare") {
    const state = await dispatcherStatus(profile);
    const draft = parseOutput(
      await ask(
        "Собери только черновик публичных знаний из разрешённых сведений. Верни JSON формы текущего черновика. Не выдумывай недостающие условия.",
        JSON.stringify({ material: args.material, current: state.draft }),
      ),
    );
    body.knowledge = validateKnowledge(draft);
    body.revision = state.revision;
    body.preview = [
      body.knowledge.about,
      body.knowledge.conditions,
      body.knowledge.faq,
      "Отдельная проверка и активация — в редакторе диспетчера.",
    ];
  } else if (id === "website.check") {
    body.preview = [await websiteCheck()];
    body.siteHash = await currentHash("website/index.html");
  } else if (id === "website.build") {
    const proposed = await renderWebsite({ previewOnly: true });
    body.preview = proposed.changes.length
      ? proposed.changes.map((c) => c.name + " — " + c.kind)
      : ["Рабочие файлы сайта уже соответствуют профилю и каталогу."];
    body.siteVersion = proposed.sourceVersion;
  }
  return body;
}

export async function applyAction({ proposal, db, profile, now }) {
  const body = proposal.body,
    { args, operation: id } = body;
  function checkSources() {
    for (const ref of body.before) {
      const table = sourceFor[ref.type] ?? "services";
      if (db.prepare("SELECT revision FROM " + table + " WHERE id=?").get(ref.id)?.revision !== ref.revision)
        throw problem("Запись изменилась. Проверьте новую версию.", 409);
    }
  }
  if (body.files) {
    checkSources();
    for (const [file, version] of Object.entries(body.dependencies ?? {}))
      if ((await currentHash(file)) !== version)
        throw problem("Исходный документ изменился. Повторите предпросмотр.", 409);
    if (body.sourceHash && body.sourceHash !== (await designStatus()).input)
      throw problem("Источники изменились. Повторите исследование.", 409);
    await applyFiles(body.files);
    if (id === "profile.save")
      syncBusinessProjection(db, JSON.parse(body.files[0].content), { source: "panel", actor: "оператор" });
    if (id === "brand.research") await checkpoint("research", ["research.md"]);
    if (id === "brand.design" || id === "brand.logo")
      await checkpoint("brand", ["BRAND-DESIGN.md", "brand.json"]);
    if (id === "brand.preview") await checkpoint("preview", ["review/preview.md"]);
    return { text: body.title + " · сохранено", files: body.files.map((f) => f.file) };
  }
  if (id === "customer.openNew") return { text: "Открыта новая карточка CRM", navigate: "customer-new" };
  if (id === "customer.openEdit")
    return { text: "Открыта карточка CRM", navigate: "customer-edit/" + encodeURIComponent(args.customerId) };
  if (id === "dialog.open")
    return { text: "Открыт разговор посетителя", navigate: "dialogs/" + encodeURIComponent(args.id) };
  if (id === "dispatcher.check")
    return { text: body.preview.filter(Boolean).join("\n") || "Проверка завершена" };
  if (id === "dispatcher.activate" || id === "dispatcher.rollback") {
    if (body.sourceVersion !== (await dispatcherStatus(profile)).sourceHash)
      throw problem("Исходные данные изменились. Повторите проверку.", 409);
    const action = id === "dispatcher.activate" ? "publish" : "rollback";
    await changeDispatcher({ action, revision: body.revision, reviewed: true }, profile);
    return {
      text: id === "dispatcher.activate" ? "Проверенные знания утверждены" : "Версия знаний восстановлена",
    };
  }
  if (id === "brand.add") {
    const target = businessPath("design", "inputs", args.file.name);
    const bytes = Buffer.from(args.file.base64, "base64");
    await mkdir(path.dirname(target), { recursive: true });
    try {
      await writeFile(target, bytes, { flag: "wx" });
    } catch (e) {
      if (e.code !== "EEXIST" || digest(await readFile(target)) !== digest(bytes))
        throw problem("Материал с этим именем уже существует.", 409);
    }
    return { text: "Материал сохранён в design/inputs/" };
  }
  if (id === "dispatcher.prepare") {
    await changeDispatcher({ action: "save", revision: body.revision, draft: body.knowledge }, profile);
    return { text: "Черновик знаний сохранён. Откройте проверку диспетчера." };
  }
  if (id === "website.build") {
    if ((await renderWebsite({ previewOnly: true })).sourceVersion !== body.siteVersion)
      throw problem("Черновик сайта изменился. Повторите предпросмотр.", 409);
    const result = await renderWebsite();
    const status = await designStatus();
    if (status.stages.find((s) => s.stage === "preview")?.status === "complete") {
      await applyFiles([
        await artifact("design/DESIGN.md", await readFile(businessPath("design", "BRAND-DESIGN.md"), "utf8")),
        await artifact(
          "design/review/implementation.md",
          "Рабочий сайт собран из профиля, согласованной темы и актуального каталога. " + result.catalog.note,
        ),
      ]);
      await checkpoint("implementation", ["DESIGN.md", "review/implementation.md"]);
    }
    return { text: "Черновик сайта обновлён. " + result.catalog.note };
  }
  if (id === "website.check" && body.siteHash !== (await currentHash("website/index.html")))
    throw problem("Сайт изменился. Повторите проверку.", 409);
  if (
    id === "website.check" &&
    (await designStatus()).stages.find((s) => s.stage === "implementation")?.status === "complete"
  ) {
    await applyFiles([
      await artifact(
        "design/review/verification.md",
        body.preview.join("\n") +
          "\nВладелец подтвердил проверку черновика. Публикация выполняется отдельным действием.",
      ),
    ]);
    await checkpoint("verification", ["review/verification.md"]);
  }
  if (id === "website.check" || id === "slot.check") return { text: body.preview.join("\n") };
  const ctx = ops.createContext(db, {
    source: "panel",
    actor: "оператор",
    now,
    vocabulary: vocabularyFor(profile),
  });
  const settings =
    id === "slot.book" || id === "appointment.decision"
      ? bookingSettings(await dispatcherProfile(profile))
      : null;
  const revision = body.before[0]?.revision;
  return db
    .transaction(() => {
      db.exec("CREATE TABLE IF NOT EXISTS panel_receipts(id TEXT PRIMARY KEY, result TEXT NOT NULL)");
      const prior = db.prepare("SELECT result FROM panel_receipts WHERE id=?").get(proposal.id);
      if (prior) return JSON.parse(prior.result);
      checkSources();
      let row;
      switch (id) {
        case "task.create":
          row = ops.createTask(ctx, {
            ...args,
            dueAt: args.dueAt ? new Date(args.dueAt + "T12:00:00Z").toISOString() : null,
          });
          break;
        case "task.status":
          row = ops.setTaskStatus(ctx, { id: args.id, status: "done", revision });
          break;
        case "service.create": {
          const result = importCatalog(db, {
            ...profile,
            pricingPolicy: { ownerApprovedForLiveQuotes: true },
            services: [
              {
                id: args.code,
                name: args.name,
                description: args.description,
                priceFrom: Number(args.price),
                durationMinutes: Number(args.duration),
              },
            ],
          });
          if (!result.inserted.length) throw problem("Код услуги уже занят. Проверьте каталог.", 409);
          row = db.prepare("SELECT id FROM services WHERE code=?").get(args.code);
          break;
        }
        case "service.price":
          row = ops.setServicePrice(ctx, {
            code: args.code,
            priceKopecks: Math.round(Number(args.price) * 100),
            revision,
          });
          break;
        case "service.active":
          row = ops.setServiceActive(ctx, {
            code: args.code,
            active: args.active === "В каталоге",
            revision,
          });
          break;
        case "service.description":
          row = ops.setServiceDescription(ctx, { ...args, revision });
          break;
        case "inquiry.create":
          row = ops.createInquiry(ctx, { ...args, source: "other" });
          break;
        case "inquiry.status":
          row = ops.setInquiryStatus(ctx, { ...args, revision });
          break;
        case "vehicle.add":
          row = ops.addVehicle(ctx, args);
          break;
        case "order.create":
          row = ops.createWorkOrder(ctx, { inquiryId: args.id, vehicleId: args.vehicleId });
          break;
        case "order.cost":
          row = ops.decideOrderCost(ctx, {
            id: args.id,
            decision: args.decision === "Согласовано" ? "approved" : "declined",
            basis: args.note,
            totalKopecks: Math.round(Number(args.total) * 100),
            revision,
          });
          break;
        case "order.service":
        case "order.part":
          row = ops.addOrderItem(ctx, {
            workOrderId: args.id,
            kind: id === "order.service" ? "service" : "part",
            serviceCode: args.code,
            title: args.title,
            quantityMilli: Math.round(Number(args.quantity) * 1000),
            unitPriceKopecks: Math.round(Number(args.price) * 100),
          });
          break;
        case "order.status":
          row = ops.setWorkOrderStatus(ctx, { ...args, revision });
          break;
        case "order.result":
          row = ops.recordWorkResult(ctx, {
            ...args,
            actualDurationMinutes: Number(args.actualDurationMinutes),
            finalTotalKopecks: Math.round(Number(args.total) * 100),
            basis: args.note,
            revision,
          });
          break;
        case "appointment.decision":
          row = decideAppointment(ctx, {
            settings,
            appointmentId: args.id,
            decision: args.decision === "Подтвердить" ? "confirm" : "reject",
          });
          break;
        case "slot.book": {
          const service = db.prepare("SELECT * FROM services WHERE code=? AND is_active=1").get(args.code);
          const start = parseSlotKey(body.slot.key, settings.timeZone);
          if (
            body.slot.settings !== digest(JSON.stringify(settings)) ||
            !service ||
            slotProblem(db, settings, service, start, now())
          )
            throw problem("Интервал изменился. Выберите время заново.", 409);
          const inquiry = ops.createInquiry(ctx, {
            customerId: args.customerId,
            serviceCode: args.code,
            description: "Запись на " + service.name,
            source: "other",
          });
          row = ops.createAppointment(ctx, {
            inquiryId: inquiry.id,
            startsAt: start.toISOString(),
            endsAt: new Date(start.getTime() + durationMinutes(service, settings) * 60000).toISOString(),
            source: "other",
          });
          break;
        }
        default:
          throw problem("Исполнитель действия недоступен.");
      }
      const result = { text: body.title + " · сохранено", record: row.id };
      db.prepare("INSERT INTO panel_receipts VALUES(?,?)").run(proposal.id, JSON.stringify(result));
      return result;
    })
    .immediate();
}
