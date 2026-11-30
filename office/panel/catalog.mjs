// Built-in routes keep their identities when a business changes the tab's presentation.
const sections = [
  ["company", "Компания", "Профиль компании, часы работы, часовой пояс и готовность офиса."],
  ["overview", "Сводка владельца", "Состояние офиса, показатели, препятствия и следующие действия."],
  ["customers", "Клиенты", "Поиск клиентов, карточки и контакты через CRM."],
  ["work", "Обращения", "Запросы клиентов, ответственные, статусы и следующие шаги."],
  [
    "results",
    "Выполненные работы",
    "Фактические результаты работ и согласованная стоимость.",
    "work-results",
  ],
  ["tasks", "Задачи", "Планировать и завершать следующие действия по обращениям."],
  ["services", "Услуги и цены", "Редактировать каталог, стоимость и условия оказания услуг."],
  ["schedule", "Расписание", "Свободное время, предварительные записи и решения по ним."],
  ["dialogs", "Диалоги", "Разговоры посетителей сайта и ответы сотрудника."],
  ["dispatcher", "AI-диспетчер", "Подготовить, проверить и утвердить знания диспетчера."],
  ["brand", "Сайт и бренд", "Исследовать фирменные материалы и подготовить оформление и сайт."],
  ["estimates", "Сметы", "Подготовить и проверить предложение для клиента."],
  ["launch", "План запуска", "Проверить готовность офиса и сайта к запуску."],
  ["journal", "Журнал", "Просмотреть историю действий и согласований."],
  ["settings", "Настройки", "Проверить подключения и подготовить пробное действие."],
  ["extensions", "Расширения", "Составить проверяемый план расширения офиса."],
];
export const builtinTabs = sections.map(([id, title, description, module]) => ({
  id,
  title,
  description,
  module,
  sources: [id],
  actions: [],
  fields: [],
  filters: [],
  revision: 0,
  builtin: true,
}));
export { catalogId as sharedCatalogId } from "../../packages/workspace-ui/src/schema.js";
export const officeCatalogId = "urn:frontsmith:office:1";

const field = (id, label, type = "text", options) => ({ id, label, type, ...(options ? { options } : {}) });
const project = field("project", "Услуга или проект");
const code = field("code", "Услуга", "service");
const customer = field("customerId", "Клиент", "customer");
const inquiry = field("id", "Обращение", "inquiry");
const task = field("id", "Задача", "task");
const note = field("note", "Основание", "textarea");
const service = (id, title, fields, section, extra = {}) => ({ id, title, fields, section, ...extra });
export const operations = [
  service(
    "profile.save",
    "Настроить компанию",
    [
      field("businessName", "Название компании"),
      field("timeZone", "Часовой пояс"),
      field("start", "Начало рабочего дня", "time"),
      field("end", "Конец рабочего дня", "time"),
      field("days", "Рабочие дни (1–7, через запятую)"),
    ],
    "company",
  ),
  service("readiness", "Проверить готовность", [], "company"),
  service("brief", "Обновить сводку", [], "overview"),
  service("customer.openNew", "Создать карточку клиента", [], "customers"),
  service("customer.openEdit", "Редактировать клиента", [customer], "customers"),
  service("dialog.open", "Открыть разговор посетителя", [field("id", "Разговор", "dialog")], "dialogs"),
  service(
    "appointment.decision",
    "Принять решение по записи",
    [
      field("id", "Предварительная запись", "appointment"),
      field("decision", "Решение", "select", ["Подтвердить", "Отклонить"]),
    ],
    "schedule",
  ),
  service("dispatcher.check", "Проверить готовность диспетчера", [], "dispatcher"),
  service("dispatcher.activate", "Утвердить проверенные знания", [], "dispatcher"),
  service("dispatcher.rollback", "Вернуть предыдущую версию знаний", [], "dispatcher"),
  service(
    "vehicle.add",
    "Добавить автомобиль",
    [customer, field("make", "Марка"), field("model", "Модель"), field("plate", "Госномер")],
    "customers",
    { module: "vehicles" },
  ),
  service(
    "order.create",
    "Создать заказ из обращения",
    [inquiry, field("vehicleId", "Автомобиль клиента", "vehicle")],
    "work",
    { module: "work-orders" },
  ),
  service(
    "order.service",
    "Добавить услугу в заказ",
    [
      field("id", "Заказ", "order"),
      code,
      field("price", "Цена за единицу", "number"),
      field("quantity", "Количество", "number"),
    ],
    "work",
    { module: "work-orders" },
  ),
  service(
    "order.part",
    "Добавить материал в заказ",
    [
      field("id", "Заказ", "order"),
      field("title", "Материал или запчасть"),
      field("price", "Цена за единицу", "number"),
      field("quantity", "Количество", "number"),
    ],
    "work",
    { module: "work-orders" },
  ),
  service(
    "order.cost",
    "Записать согласование стоимости",
    [
      field("id", "Заказ", "order"),
      field("decision", "Решение клиента", "select", ["Согласовано", "Отклонено"]),
      field("total", "Согласуемая сумма", "number"),
      note,
    ],
    "work",
    { module: "work-orders" },
  ),
  service(
    "order.status",
    "Изменить статус заказа",
    [
      field("id", "Заказ", "order"),
      field("status", "Статус", "select", [
        "awaiting_approval",
        "draft",
        "in_progress",
        "ready",
        "completed",
        "cancelled",
      ]),
      note,
    ],
    "work",
    { module: "work-orders" },
  ),
  service(
    "order.result",
    "Записать результат работ",
    [
      field("id", "Заказ", "order"),
      field("actualDurationMinutes", "Длительность в минутах", "number"),
      field("total", "Фактическая стоимость", "number"),
      note,
    ],
    "results",
    { module: "work-results" },
  ),
  service(
    "inquiry.create",
    "Новое обращение",
    [customer, field("description", "Суть обращения", "textarea")],
    "work",
  ),
  service(
    "inquiry.status",
    "Изменить статус обращения",
    [inquiry, field("status", "Статус", "select", ["in_progress", "waiting_customer", "closed"]), note],
    "work",
  ),
  service(
    "reply",
    "Подготовить ответ и повторный контакт",
    [inquiry, project, field("notes", "Что учесть в ответе", "textarea")],
    "work",
  ),
  service(
    "task.create",
    "Добавить задачу",
    [field("title", "Следующее действие"), field("dueAt", "Срок", "date")],
    "tasks",
  ),
  service("task.status", "Завершить задачу", [task], "tasks"),
  service(
    "service.create",
    "Добавить услугу",
    [
      field("code", "Код услуги латиницей"),
      field("name", "Название"),
      field("description", "Условия", "textarea"),
      field("price", "Начальная цена", "number"),
      field("duration", "Длительность в минутах", "number"),
    ],
    "services",
  ),
  service(
    "service.price",
    "Изменить цену",
    [code, field("price", "Цена в валюте компании", "number")],
    "services",
  ),
  service(
    "service.description",
    "Изменить условия услуги",
    [code, field("description", "Описание и условия", "textarea")],
    "services",
  ),
  service(
    "service.active",
    "Изменить доступность услуги",
    [code, field("active", "Доступность", "select", ["В каталоге", "Скрыть"])],
    "services",
  ),
  service(
    "slot.check",
    "Проверить точное время",
    [code, field("date", "Дата компании", "date"), field("time", "Местное время", "time")],
    "schedule",
  ),
  service(
    "slot.book",
    "Создать предварительную запись",
    [code, customer, field("date", "Дата компании", "date"), field("time", "Местное время", "time")],
    "schedule",
  ),
  service(
    "dispatcher.prepare",
    "Подготовить знания",
    [field("material", "Разрешённые публичные сведения", "textarea")],
    "dispatcher",
  ),
  service("brand.add", "Добавить материалы", [field("file", "Исходный документ", "file")], "brand"),
  service("brand.research", "Проанализировать материалы", [], "brand"),
  service("brand.preview", "Проверить вид сайта, офиса и виджета", [], "brand"),
  service(
    "brand.logo",
    "Разрешить логотип для показа",
    [field("name", "Файл логотипа из добавленных материалов")],
    "brand",
  ),
  service("brand.design", "Подготовить оформление", [], "brand"),
  service("website.build", "Создать или обновить черновик сайта", [], "brand"),
  service("website.check", "Проверить готовность к публикации", [], "brand"),
  service(
    "estimate",
    "Подготовить смету",
    [inquiry, project, field("scope", "Состав работ и допущения", "textarea")],
    "estimates",
  ),
  service("launch", "Обновить план запуска", [], "launch"),
  service(
    "dryrun",
    "Подготовить пробный прогон",
    [
      field("title", "Действие"),
      field("target", "Получатель или назначение"),
      field("evidence", "Основание", "textarea"),
    ],
    "settings",
  ),
  service(
    "extension",
    "Подготовить план расширения",
    [field("capability", "Возможность"), field("goal", "Цель"), field("connector", "Подключение")],
    "extensions",
  ),
];
export function actionsFor(tab, modules = []) {
  return operations.filter(
    (action) =>
      (!action.module || modules.includes(action.module)) &&
      (action.section === tab.id || tab.actions.includes(action.id)),
  );
}
export function surface(id, catalogId, component, config) {
  return {
    version: "1.0",
    createSurface: {
      surfaceId: id,
      catalogId,
      components: [{ id: "root", component, config: JSON.stringify(config) }],
    },
  };
}
