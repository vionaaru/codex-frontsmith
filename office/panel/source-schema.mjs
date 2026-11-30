export const sources = {
  services: {
    label: "Каталог",
    api: "services",
    columns: {
      code: "Код",
      name: "Услуга",
      description: "Условия",
      base_price_kopecks: "Цена в копейках",
      duration_minutes: "Минуты",
    },
  },
  work: {
    label: "Обращения",
    api: "inquiries",
    columns: {
      description: "Обращение",
      status: "Статус",
      assignee: "Ответственный",
      received_at: "Получено",
    },
  },
  tasks: {
    label: "Задачи",
    api: "tasks",
    columns: { title: "Задача", status: "Статус", due_at: "Срок", assignee: "Ответственный" },
  },
  schedule: {
    label: "Расписание",
    api: "appointments",
    columns: { starts_at: "Начало", ends_at: "Окончание", status: "Статус", note: "Примечание" },
  },
  customers: {
    label: "Клиенты",
    api: "customers",
    columns: { displayName: "Клиент", contactStatus: "Состояние контакта" },
  },
  results: {
    label: "Выполненные работы",
    api: "orders",
    module: "work-results",
    columns: {
      number: "Заказ",
      status: "Статус",
      completed_at: "Дата выполнения",
      final_total_kopecks: "Стоимость в копейках",
    },
  },
};
