import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { designStatus } from "../../scripts/lib/design-progress.mjs";
import { officeModules, vocabularyFor } from "../../scripts/lib/blueprints.mjs";
import { companyKey, digest, PanelStore, problem } from "./store.mjs";
import {
  actionsFor,
  operations,
  builtinTabs,
  sharedCatalogId,
  officeCatalogId,
  surface,
} from "./catalog.mjs";
import { operatorContext, operatorInstruction, plannerInstruction, planTab, sources } from "./planner.mjs";
import { prepareAction, applyAction } from "./actions.mjs";
import { workSurface, validateSurfaces } from "./surfaces.mjs";
import { operatorRecords } from "./operator-records.mjs";
import { parseOutput } from "./artifacts.mjs";

const value = (v, max) => typeof v === "string" && v.trim() && v.length <= max;
const uuid = (v) => typeof v === "string" && /^[a-f0-9-]{36}$/i.test(v);
export class OfficePanel {
  constructor({
    db,
    provider,
    profile,
    ai = () => null,
    connections = () => ({ codex: "unavailable" }),
    site = () => null,
    dictationStatus = () => ({ phase: "missing" }),
    beginLogin = null,
    openPreview = null,
    now = () => new Date(),
    store = () => new PanelStore(),
  }) {
    Object.assign(this, {
      db,
      provider,
      profile,
      ai,
      connections,
      site,
      dictationStatus,
      beginLogin,
      openPreview,
      now,
      openStore: store,
    });
    this.turns = new Map();
    this.running = new Map();
    this.writeQueue = Promise.resolve();
  }
  get store() {
    if (!this.storage) {
      this.storage = this.openStore();
      this.storage.recoverInterrupted();
    }
    return this.storage;
  }
  close() {
    this.storage?.close();
    this.storage = null;
  }
  tabs() {
    return this.store.tabs(officeModules(this.profile()));
  }
  tab(id) {
    const tab = this.tabs().find((t) => t.id === id);
    if (!tab) throw problem("Вкладка недоступна в этом профиле.", 404);
    return tab;
  }
  async ask(instructions, input, { history = false, signal } = {}) {
    const runtime = this.ai();
    if (!runtime?.host)
      throw problem(
        "Для этой операции нужен вход ChatGPT в Codex Host. Черновик можно сохранить в поле ввода.",
        503,
      );
    const session = await runtime.host.openConversation({
      tenantId: "office-" + companyKey(),
      context: instructions,
      ephemeral: true,
      tools: history ? ["search_office_history"] : [],
    });
    try {
      const result = await runtime.host.send(session.conversationId, input, {
        recipient: "operator",
        signal,
      });
      return { text: result.text, safe: result.modelText, session };
    } finally {
      runtime.host.releaseConversation?.(session.conversationId);
    }
  }
  options(tab) {
    const profile = this.profile(),
      vocabulary = vocabularyFor(profile);
    return actionsFor(tab, officeModules(profile)).map((op) => {
      const statuses =
        op.id === "order.status"
          ? vocabulary.workOrder
          : op.id === "inquiry.status"
            ? vocabulary.inquiry
            : null;
      if (!statuses) return op;
      const fields = op.fields.map((field) =>
        field.id === "status"
          ? {
              ...field,
              optionLabels: Object.fromEntries(Object.entries(statuses).map(([id, v]) => [id, v.label])),
            }
          : field,
      );
      return { ...op, fields };
    });
  }
  async preview(tab, topic, id, args) {
    const operation = this.options(tab).find((o) => o.id === id);
    if (!operation) throw problem("Операция недоступна на этой вкладке.", 403);
    return this.store.proposal(
      topic,
      "action",
      await prepareAction({
        operation,
        input: args,
        db: this.db(),
        profile: this.profile(),
        provider: this.provider,
        now: this.now,
        ask: async (i, q) => (await this.ask(i, q)).text,
      }),
    );
  }
  async snapshot(id, topicId) {
    const tab = this.tab(id);
    const topic = this.store.topic(id, topicId);
    const topics = this.store.topics(id),
      tabs = this.tabs();
    const nav = tabs.map(({ id, title, builtin }) => ({ id, title, builtin }));
    const messages = this.store.messages(topic.id);
    const progress = this.store.db
      .prepare("SELECT title,started FROM operations_in_progress WHERE topic=? ORDER BY started")
      .all(topic.id);
    const pending = this.store.pending(topic.id).map((row) => {
      const { id, type, body } = row;
      if (type === "tab")
        return {
          id,
          type,
          title: body.plan.title,
          plan: body.plan,
          changes: body.changes,
          notes: body.notes,
          comparison: body.comparison ?? [],
          newFields: body.newFields,
        };
      return {
        id,
        type,
        title: body.title,
        operation: body.operation,
        preview: body.preview,
        slot: body.slot,
        brand: body.brand,
      };
    });
    const profile = this.profile();
    const layout = this.store.pref("layout", {
      nav: "top",
      chat: "left",
      width: 340,
      height: 290,
      navWidth: 214,
      navHeight: 68,
    });
    const defaults = {
      businessName: profile.businessName ?? "",
      timeZone: profile.timeZone ?? "",
      start: profile.hours?.start ?? "",
      end: profile.hours?.end ?? "",
      days: (profile.hours?.days ?? []).join(","),
    };
    const connection = this.connections();
    const extra = Object.fromEntries(
      Object.entries(this.store.pref("extra", {})).filter(([key]) =>
        tab.fields.some((f) => f.storage && key.startsWith(f.source + ".") && key.endsWith("." + f.key)),
      ),
    );
    const brandStatus = tab.id === "brand" ? await designStatus() : null;
    return {
      tab,
      topic: topic.id,
      seq: this.store.sequence(),
      layout,
      views: validateSurfaces([
        surface("navigation", sharedCatalogId, "WorkspaceNavigation", {
          tabs: nav,
          active: id,
          company: profile.businessName,
          status: connection.codex,
        }),
        surface("chat", sharedCatalogId, "SectionChat", {
          tab: id,
          title: tab.title,
          topic: topic.id,
          topics,
          messages,
          dictation: this.dictationStatus().phase,
        }),
        workSurface({
          tab,
          progress,
          brandStatus,
          plannerInstruction,
          dictation: this.dictationStatus(),
          canLogin: !!this.beginLogin,
          nativePreview: !!this.openPreview,
          activity: tab.id === "journal" ? this.store.activity() : [],
          topics: topics.length,
          operations: this.options(tab),
          actionLabels: Object.fromEntries(operations.map((o) => [o.id, o.title])),
          pending,
          defaults,
          site: this.site(),
          connections: connection,
          sources,
          results: this.store.pref("results." + id, []),
          extra,
        }),
      ]),
    };
  }
  async request(body) {
    if (!uuid(body.requestId)) throw problem("Требуется ключ запроса.");
    if (body.kind === "tabTrial") {
      if (body.tab !== "settings") throw problem("Пробный предпросмотр доступен в настройках.", 403);
      return this.planDescription(body.description, null);
    }
    if (body.kind === "search" || body.kind === "artifact") return this.dispatch(body);
    const hash = digest(JSON.stringify(body)),
      key = body.requestId;
    const previous = this.store.db.prepare("SELECT * FROM requests WHERE id=?").get(key);
    if (previous) {
      if (previous.fingerprint !== hash) throw problem("Ключ уже относится к другому запросу.", 409);
      if (previous.result) return JSON.parse(previous.result);
      if (this.running.has(key)) return this.running.get(key);
      if (body.kind !== "apply")
        throw problem("Запрос прервался. Проверьте историю и актуальный экран перед повтором.", 409);
    } else this.store.db.prepare("INSERT INTO requests VALUES(?,?,NULL)").run(key, hash);
    const tracked = ["chat", "tabPlan", "preview"].includes(body.kind);
    const runId = process.pid + "/" + key;
    if (tracked) {
      const tab = this.tab(body.tab),
        topic = this.store.topic(tab.id, body.topic);
      const title =
        body.kind === "chat"
          ? "Ответ Codex"
          : body.kind === "tabPlan"
            ? "Проект вкладки"
            : (this.options(tab).find((o) => o.id === body.operation)?.title ?? "Предпросмотр");
      this.store.db
        .prepare("INSERT INTO operations_in_progress VALUES(?,?,?,?,?)")
        .run(runId, tab.id, topic.id, title, new Date().toISOString());
      this.store.logActivity(tab.id, topic.id, key, title, "Выполняется");
      this.store.changed(tab.id);
    }
    const apply = () => this.dispatch(body);
    const pending = body.kind === "apply" ? this.writeQueue.then(apply) : apply();
    if (body.kind === "apply") this.writeQueue = pending.catch(() => {});
    const work = pending
      .then((result) => {
        this.store.db.prepare("UPDATE requests SET result=? WHERE id=?").run(JSON.stringify(result), key);
        return result;
      })
      .catch((error) => {
        if (tracked)
          this.store.logActivity(
            body.tab,
            body.topic,
            key,
            this.store.db.prepare("SELECT title FROM operations_in_progress WHERE id=?").get(runId)?.title ??
              "Запуск",
            "Остановлено",
          );
        this.store.db.prepare("DELETE FROM requests WHERE id=?").run(key);
        throw error;
      })
      .finally(() => {
        this.running.delete(key);
        if (tracked) {
          this.store.db.prepare("DELETE FROM operations_in_progress WHERE id=?").run(runId);
          this.store.changed(body.tab);
        }
      });
    this.running.set(key, work);
    return work;
  }
  planDescription(description, previous) {
    return planTab({
      description,
      previous,
      modules: officeModules(this.profile()),
      ask: async (i, q) => (await this.ask(i, q)).text,
    });
  }
  async dispatch(body) {
    const { kind } = body;
    const tab = this.tab(body.tab),
      store = this.store;
    const topic = store.topic(tab.id, body.topic);
    if (kind === "login") {
      if (tab.id !== "settings" || !this.beginLogin) throw problem("Вход недоступен.", 403);
      await this.beginLogin();
      return { ok: true };
    }
    if (kind === "openPreview") {
      if (tab.id !== "brand" || !this.openPreview) throw problem("Предпросмотр недоступен.", 403);
      await this.openPreview();
      return { ok: true };
    }
    if (kind === "newTopic")
      return store.newTopic(tab.id, value(body.name, 80) ? body.name.trim() : "Рабочая тема");
    if (kind === "selectTopic") {
      store.savePref("topic." + tab.id, topic.id);
      return { topic: topic.id };
    }
    if (kind === "search")
      return store.search({ query: String(body.query ?? "").slice(0, 400), offset: body.offset ?? 0 });
    if (kind === "layout") {
      const { nav, chat, width, height, navWidth, navHeight } = body.layout ?? {};
      if (
        !["top", "side"].includes(nav) ||
        !["left", "right", "bottom"].includes(chat) ||
        ![width, height, navWidth, navHeight].every((n) => Number.isInteger(n) && n >= 32 && n <= 2000)
      )
        throw problem("Некорректные размеры зон.");
      store.savePref("layout", { nav, chat, width, height, navWidth, navHeight });
      return { ok: true };
    }
    if (kind === "reorder") {
      const known = this.tabs().map((t) => t.id),
        order = body.order;
      if (
        !Array.isArray(order) ||
        order.length !== known.length ||
        new Set(order).size !== known.length ||
        order.some((k) => !known.includes(k))
      )
        throw problem("Неверный порядок вкладок.");
      store.savePref("order", [...order, ...store.pref("order", []).filter((id) => !known.includes(id))]);
      store.changed(tab.id);
      return { ok: true };
    }
    if (kind === "tabPlan") {
      const previous = body.edit ? this.tab(body.edit) : null;
      const proposal = await this.planDescription(body.description, previous);
      return store.proposal(topic, "tab", {
        ...proposal,
        target: previous?.id ?? "tab-" + randomUUID(),
        revision: previous?.revision ?? 0,
      });
    }
    if (kind === "resetTab") {
      if (!tab.builtin) throw problem("Исходное описание есть у встроенных вкладок.");
      const initial = builtinTabs.find((t) => t.id === tab.id);
      store.saveTab(tab.id, { ...initial }, body.revision);
      return { tab: tab.id };
    }
    if (kind === "preview") return this.preview(tab, topic, body.operation, body.args);
    if (kind === "reject" || kind === "apply") {
      const row = store.proposalById(body.proposal);
      if (row.topic !== topic.id || row.tab !== tab.id)
        throw problem("Предложение относится к другой теме.", 403);
      if (row.status === "applied") return row.result;
      if (row.status !== "pending") throw problem("Предложение уже закрыто.", 409);
      if (this.running.has(row.id)) throw problem("Применение уже выполняется.", 409);
      if (kind === "reject") {
        store.finish(row.id, "rejected", {});
        store.changed(tab.id);
        return { ok: true };
      }
      this.running.set(row.id, true);
      try {
        let result, tabUpdate;
        if (row.type === "tab") {
          const { plan, target, revision, newFields } = row.body;
          if (newFields.length && body.allowStorage !== true)
            throw problem("Подтвердите отдельно новые сохраняемые поля.");
          const title = body.title ?? plan.title;
          if (!value(title, 72)) throw problem("Укажите название вкладки.");
          tabUpdate = () => store.saveTab(target, { ...plan, title }, revision);
          result = { tab: target, text: "Вкладка «" + title + "» сохранена" };
        } else {
          if (!this.options(tab).some((o) => o.id === row.body.operation))
            throw problem("Операция более недоступна.", 403);
          result = await applyAction({
            proposal: row,
            db: this.db(),
            profile: this.profile(),
            now: this.now,
          });
        }
        store.db.transaction(() => {
          tabUpdate?.();
          store.finish(row.id, "applied", result);
          store.message(topic, "system", result.text, row.body.refs ?? []);
          const results = store.pref("results." + tab.id, []);
          store.savePref(
            "results." + tab.id,
            [
              {
                id: row.id,
                title: row.body.title ?? row.body.plan?.title,
                text: result.text,
                files: result.files ?? [],
              },
              ...results,
            ].slice(0, 60),
          );
        })();
        return result;
      } finally {
        this.running.delete(row.id);
      }
    }
    if (kind === "artifact") {
      const row = store.proposalById(body.proposal);
      if (row.tab !== tab.id || row.status !== "applied") throw problem("Документ не найден.", 404);
      const file = row.body.files?.find((f) => f.file === body.file && /\.md$/.test(f.file));
      if (!file) throw problem("Документ не найден.", 404);
      return { text: file.content };
    }
    if (kind === "extra") {
      const field = tab.fields.find((f) => f.storage && f.source === body.source && f.key === body.field);
      if (!field || !uuid(body.record) || typeof body.value !== "string" || body.value.length > 4000)
        throw problem("Проверьте поле и запись.");
      const table = {
        services: "services",
        tasks: "tasks",
        work: "inquiries",
        schedule: "appointments",
        results: "work_orders",
      }[field.source];
      if (
        !table ||
        !this.db()
          .prepare("SELECT id FROM " + table + " WHERE id=?")
          .get(body.record)
      )
        throw problem("Запись не найдена.", 404);
      const extra = store.pref("extra", {});
      const key = [field.source, body.record, field.key].join(".");
      if ((extra[key] ?? "") !== (body.before ?? ""))
        throw problem("Значение изменилось. Проверьте его снова.", 409);
      extra[key] = body.value;
      store.savePref("extra", extra);
      store.changed(tab.id);
      return { ok: true };
    }
    if (kind === "stopChat") {
      this.turns.get(topic.id)?.abort(problem("Ответ остановлен.", 409));
      return { ok: true };
    }
    if (kind === "chat") {
      if (this.turns.has(topic.id)) throw problem("Дождитесь ответа или остановите его.", 409);
      const current = new AbortController();
      this.turns.set(topic.id, current);
      try {
        if (!value(body.text, 12000)) throw problem("Введите сообщение до 12000 знаков.");
        const runtime = this.ai();
        if (!runtime?.host || !runtime.privacy)
          throw problem("Codex Host недоступен. Введённый текст остаётся в черновике.", 503);
        const refs = (body.references ?? [])
          .slice(0, 8)
          .flatMap((id) => (uuid(id) ? store.search({ id }) : []));
        const scope = {
          ...operatorContext(tab),
          records: operatorRecords(this.db(), tab, uuid(body.record) ? body.record : null),
          availableSections: this.tabs().map((t) => t.id),
          operations: this.options(tab),
          recent: store.messages(topic.id).slice(-18),
          references: refs,
          record: uuid(body.record) ? body.record : null,
        };
        const response = await this.ask(operatorInstruction + "\n" + JSON.stringify(scope), body.text, {
          history: true,
          signal: current.signal,
        });
        current.signal.throwIfAborted();
        const text = parseOutput(response.text),
          safe = parseOutput(response.safe);
        if (typeof text.text !== "string" || typeof safe.text !== "string")
          throw problem("Ответ Codex не прошёл проверку.", 422);
        const safeInput = await runtime.privacy.prepare({
          tenantId: "office-" + companyKey(),
          privacySessionId: response.session.privacySessionId,
          text: body.text,
          source: "user",
        });
        const destination =
          typeof text.section === "string" && this.tabs().some((t) => t.id === text.section)
            ? [{ route: text.section }]
            : [];
        if (uuid(body.record))
          destination.push({ record: body.record, route: tab.id + "?record=" + body.record });
        const citations = (Array.isArray(text.references) ? text.references : [])
          .slice(0, 8)
          .flatMap((id) => (uuid(id) ? store.search({ id }) : []));
        let preview = null,
          missing = "";
        if (text.operation) {
          const op = this.options(tab).find((o) => o.id === text.operation);
          if (op && op.fields.every((f) => text.arguments?.[f.id] || f.id === "dueAt"))
            preview = await this.preview(tab, topic, op.id, text.arguments);
          else {
            if (op) destination.push({ action: op.id, title: op.title });
            missing = op ? " Уточните данные для действия «" + op.title + "»." : " Действие пока недоступно.";
          }
        }
        current.signal.throwIfAborted();
        store.db.transaction(() => {
          store.message(
            topic,
            "user",
            safeInput.text,
            refs.map(({ id, tab, topic }) => ({ id, tab, topic })),
          );
          store.message(topic, "assistant", safe.text + missing, [
            ...citations.map(({ id, tab, topic }) => ({ id, tab, topic })),
            ...destination,
          ]);
        })();
        return { topic: topic.id, proposal: preview?.id };
      } finally {
        this.turns.delete(topic.id);
      }
    }
    throw problem("Неизвестное действие.", 404);
  }
}
