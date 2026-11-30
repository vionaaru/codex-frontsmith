import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { protectDir } from "../../services/crm/runtime.mjs";
import path from "node:path";
import { dataRoot } from "../../services/privacy/runtime.mjs";
import { businessRoot } from "../../scripts/lib/paths.mjs";
import { builtinTabs } from "./catalog.mjs";

export function problem(message, status = 400) {
  return Object.assign(new Error(message), { status });
}
export const digest = (value) => createHash("sha256").update(value).digest("hex");
export function companyKey() {
  return digest(path.resolve(businessRoot()).toLowerCase());
}
export class PanelStore {
  constructor(file = path.join(dataRoot(), "operator", companyKey(), "panel.sqlite")) {
    protectDir(path.dirname(file));
    this.db = new Database(file);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.db.function("casefold", { deterministic: true }, (text) => String(text).toLocaleLowerCase("ru-RU"));
    this.db.pragma("busy_timeout = 5000");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS tabs(id TEXT PRIMARY KEY, config TEXT NOT NULL, revision INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS preferences(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS topics(id TEXT PRIMARY KEY, tab TEXT NOT NULL, name TEXT NOT NULL, created TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS topics_by_tab ON topics(tab);
      CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, topic TEXT NOT NULL REFERENCES topics(id), role TEXT NOT NULL, text TEXT NOT NULL, refs TEXT NOT NULL, created TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS messages_by_topic ON messages(topic);
      CREATE TABLE IF NOT EXISTS proposals(id TEXT PRIMARY KEY, tab TEXT NOT NULL, topic TEXT NOT NULL REFERENCES topics(id), type TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL, result TEXT);
      CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, result TEXT);
      CREATE TABLE IF NOT EXISTS operations_in_progress(id TEXT PRIMARY KEY,tab TEXT NOT NULL,topic TEXT NOT NULL,title TEXT NOT NULL,started TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS activity(n INTEGER PRIMARY KEY, tab TEXT NOT NULL, topic TEXT NOT NULL, proposal TEXT NOT NULL, title TEXT NOT NULL, outcome TEXT NOT NULL, created TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS changes(seq INTEGER PRIMARY KEY, tab TEXT NOT NULL);
    `);
  }
  recoverInterrupted() {
    this.db.transaction(() => {
      for (const row of this.db.prepare("SELECT * FROM operations_in_progress").all()) {
        const pid = Number(row.id.split("/")[0]);
        if (Number.isInteger(pid) && pid > 0) {
          try {
            process.kill(pid, 0);
            continue;
          } catch (error) {
            if (error.code !== "ESRCH") continue;
          }
        }
        this.logActivity(row.tab, row.topic, row.id, row.title, "Прервано при перезапуске");
        this.db.prepare("DELETE FROM operations_in_progress WHERE id=?").run(row.id);
      }
    })();
  }
  close() {
    this.db.close();
  }
  pref(key, fallback) {
    const row = this.db.prepare("SELECT value FROM preferences WHERE key=?").get(key);
    return row ? JSON.parse(row.value) : fallback;
  }
  savePref(key, value) {
    this.db.prepare("INSERT OR REPLACE INTO preferences VALUES(?,?)").run(key, JSON.stringify(value));
  }
  tabs(modules) {
    const base = builtinTabs.filter((tab) => !tab.module || modules.includes(tab.module));
    const customs = this.db.prepare("SELECT * FROM tabs").all();
    const result = base.map((tab) => ({
      ...tab,
      ...JSON.parse(customs.find((c) => c.id === tab.id)?.config ?? "{}"),
      revision: customs.find((c) => c.id === tab.id)?.revision ?? 0,
    }));
    for (const row of customs)
      if (!builtinTabs.some((t) => t.id === row.id))
        result.push({ ...JSON.parse(row.config), id: row.id, builtin: false, revision: row.revision });
    const order = this.pref("order", []);
    return result.sort(
      (a, b) =>
        (order.includes(a.id) ? order.indexOf(a.id) : 999) -
        (order.includes(b.id) ? order.indexOf(b.id) : 999),
    );
  }
  saveTab(id, plan, expectedRevision) {
    const revision = this.db.prepare("SELECT revision FROM tabs WHERE id=?").get(id)?.revision ?? 0;
    if (revision !== expectedRevision)
      throw problem("Вкладка изменилась. Откройте актуальный вариант и повторите предпросмотр.", 409);
    this.db.prepare("INSERT OR REPLACE INTO tabs VALUES(?,?,?)").run(id, JSON.stringify(plan), revision + 1);
    this.changed(id);
  }
  topics(tab) {
    return this.db.prepare("SELECT * FROM topics WHERE tab=? ORDER BY created DESC,rowid DESC").all(tab);
  }
  topic(tab, id) {
    if (!id) {
      const previous = this.pref("topic." + tab, null);
      return this.topics(tab).find((t) => t.id === previous) ?? this.topics(tab)[0] ?? this.newTopic(tab);
    }
    const topic = this.db.prepare("SELECT * FROM topics WHERE tab=? AND id=?").get(tab, id);
    if (!topic) throw problem("Тема не найдена в этом разделе.", 404);
    return topic;
  }
  newTopic(tab, name = "Рабочая тема") {
    const topic = { id: randomUUID(), tab, name, created: new Date().toISOString() };
    this.db.prepare("INSERT INTO topics VALUES(@id,@tab,@name,@created)").run(topic);
    this.savePref("topic." + tab, topic.id);
    return topic;
  }
  messages(topic) {
    return this.db
      .prepare("SELECT * FROM messages WHERE topic=? ORDER BY rowid")
      .all(topic)
      .map((row) => ({ ...row, refs: JSON.parse(row.refs) }));
  }
  message(topic, role, text, refs = []) {
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO messages VALUES(?,?,?,?,?,?)")
      .run(id, topic.id, role, text, JSON.stringify(refs), new Date().toISOString());
    this.changed(topic.tab);
    return id;
  }
  search({ query = "", tab = "", topic = "", id = "", from = "", to = "", record = "", offset = 0 } = {}) {
    if (!Number.isSafeInteger(offset) || offset < 0) throw problem("Неверная позиция в истории.");
    const rows = this.db
      .prepare(
        `SELECT m.*, t.tab, t.name FROM messages m JOIN topics t ON m.topic=t.id
      WHERE instr(casefold(m.text),casefold(@query))>0 AND (@tab='' OR t.tab=@tab) AND (@topic='' OR t.id=@topic)
      AND (@id='' OR m.id=@id) AND (@from='' OR m.created>=@from) AND (@to='' OR substr(m.created,1,10)<=@to)
      AND (@record='' OR EXISTS (SELECT 1 FROM json_each(m.refs) WHERE json_extract(value,'$.record')=@record))
      ORDER BY m.rowid DESC LIMIT 30 OFFSET @offset`,
      )
      .all({ query, tab, topic, id, from, to, record, offset });
    return rows.map(({ id, tab, topic, name, text, created }) => ({
      id,
      tab,
      topic,
      name,
      text: text.slice(0, 2500),
      created,
    }));
  }
  proposal(topic, type, body) {
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO proposals VALUES(?,?,?,?,?,'pending',NULL)")
      .run(id, topic.tab, topic.id, type, JSON.stringify(body));
    this.logActivity(topic.tab, topic.id, id, body.title ?? body.plan?.title ?? type, "Подготовлено");
    this.message(topic, "system", "На проверку · " + (body.title ?? body.plan?.title ?? type), [
      { route: topic.tab + "?topic=" + topic.id + "&proposal=" + id, title: "Открыть предпросмотр" },
    ]);
    return { id, type, title: body.title ?? body.plan?.title, slot: body.slot, status: "pending" };
  }
  proposalById(id) {
    const row = this.db.prepare("SELECT * FROM proposals WHERE id=?").get(id);
    if (!row) throw problem("Предпросмотр не найден.", 404);
    return { ...row, body: JSON.parse(row.body), result: JSON.parse(row.result) };
  }
  logActivity(tab, topic, proposal, title, outcome) {
    this.db
      .prepare("INSERT INTO activity(tab,topic,proposal,title,outcome,created) VALUES(?,?,?,?,?,?)")
      .run(tab, topic, proposal, title, outcome, new Date().toISOString());
  }
  activity() {
    return this.db.prepare("SELECT * FROM activity ORDER BY n DESC LIMIT 200").all();
  }
  finish(id, status, result) {
    const proposal = this.proposalById(id);
    this.logActivity(
      proposal.tab,
      proposal.topic,
      id,
      proposal.body.title ?? proposal.body.plan?.title ?? proposal.type,
      status === "applied" ? "Применено" : "Отклонено",
    );
    if (proposal.body.args?.file) delete proposal.body.args.file.base64;
    this.db
      .prepare("UPDATE proposals SET status=?,result=?,body=? WHERE id=?")
      .run(status, JSON.stringify(result), JSON.stringify(proposal.body), id);
  }
  pending(topic) {
    return this.db
      .prepare("SELECT id FROM proposals WHERE topic=? AND status='pending' ORDER BY rowid")
      .all(topic)
      .map(({ id }) => this.proposalById(id));
  }
  changed(tab) {
    this.db.prepare("INSERT INTO changes(tab) VALUES(?)").run(tab);
  }
  sequence() {
    return this.db.prepare("SELECT ifnull(max(seq),0) AS n FROM changes").get().n;
  }
}
export function operatorSearchTool(store) {
  const strings = ["query", "tab", "topic", "id", "from", "to", "record"];
  return {
    name: "search_office_history",
    description:
      "Найти сообщения оператора этой компании по тексту, разделу, теме, дате или записи. Для ссылки верни id найденного сообщения.",
    inputSchema: {
      type: "object",
      properties: {
        ...Object.fromEntries(strings.map((k) => [k, { type: "string" }])),
        offset: {
          type: "integer",
          minimum: 0,
          description: "Пропустить уже полученные сообщения. Размер страницы — 30.",
        },
      },
      additionalProperties: false,
    },
    handler: async (args, caller) => {
      if (caller?.tenantId !== "office-" + companyKey()) throw problem("Недоступная история.", 403);
      return JSON.stringify(store().search(args));
    },
  };
}
