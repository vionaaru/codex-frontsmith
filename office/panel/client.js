import "@a2ui/lit";
import { Catalog, MessageProcessor } from "@a2ui/web_core";
import { basicCatalog } from "@a2ui/web_core/catalogs/basic/v1";
import { html, nothing, render } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { ref } from "lit/directives/ref.js";
const palette = (bg, fg) =>
  ref((el) => {
    if (el) {
      el.style.backgroundColor = bg;
      el.style.color = fg;
    }
  });
import { WorkspaceElement, entry, sharedCatalog } from "../../packages/workspace-ui/src/index.js";
import { connectLayout, initialLayout } from "../../packages/workspace-ui/src/layout.js";
import { layoutControls } from "../../packages/workspace-ui/src/layout-controls.js";
import { showRecords, refreshRecords } from "../public/app.js";
import { sources } from "./source-schema.mjs";
import { surface, sharedCatalogId, officeCatalogId, operations } from "./catalog.mjs";

const root = document.querySelector("#workspace");
const dialog = document.querySelector("#panel-dialog");
const errorBox = document.querySelector("#panel-error");
let snapshot,
  layout,
  epoch = 0,
  opened = false,
  lastMessage = "",
  siteUrl = null;
const descriptions = new Map();
const remembered = new Map();
const fixedRoutes = new Set([
  "overview",
  "work",
  "results",
  "customers",
  "tasks",
  "dispatcher",
  "dialogs",
  "services",
  "schedule",
]);
const detailTab = {
  "customer-new": "customers",
  "customer-edit": "customers",
  vehicles: "customers",
  inquiries: "work",
  orders: "work",
};
function route() {
  const [parts, qs = ""] = location.hash.replace(/^#\/?/, "").split("?");
  const [name = "company", id] = parts.split("/");
  const params = new URLSearchParams(qs);
  return { tab: detailTab[name] ?? (name || "company"), name: name || "company", id, params };
}
function showError(e) {
  errorBox.hidden = false;
  errorBox.textContent = e.message ?? String(e);
}
async function fetchData(url, options) {
  const response = await fetch(url, { cache: "no-store", ...options });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error?.message ?? "Сервер недоступен");
  return body.data;
}
async function post(kind, params = {}, context = snapshot) {
  const body = {
    tab: context.tab.id,
    topic: context.topic,
    kind,
    ...(kind === "chat" ? { record: route().id ?? route().params.get("record") } : {}),
    ...params,
  };
  const key = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(body)))),
    (v) => v.toString(16).padStart(2, "0"),
  ).join("");
  const requestId = remembered.get(key) ?? crypto.randomUUID();
  remembered.set(key, requestId);
  const result = await fetchData("/api/panel/action", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Frontsmith-Office": "1" },
    body: JSON.stringify({ ...body, requestId }),
  });
  remembered.delete(key);
  return result;
}
function dismiss() {
  dialog.close();
}
function modal(title, content) {
  render(
    html`<section>
      <header>
        <h2>${title}</h2>
        <button type="button" aria-label="Закрыть окно" @click=${dismiss}>×</button>
      </header>
      ${content}
    </section>`,
    dialog,
  );
  if (!dialog.open) dialog.showModal();
}
function report(target, error) {
  target.textContent = error.message;
}
async function chooseValues(type) {
  const api = {
    service: "services",
    vehicle: "vehicles",
    customer: "customers",
    inquiry: "inquiries",
    task: "tasks",
    order: "orders",
    appointment: "schedule?status=tentative",
    dialog: "conversations",
  }[type];
  if (!api) return [];
  const data = await fetchData("/api/" + api);
  const rows = type === "appointment" ? data.appointments : data;
  return rows.map((r) => ({
    id: type === "service" ? r.code : r.id,
    label: r.name ?? r.displayName ?? r.description ?? r.number ?? r.title ?? r.starts_at ?? r.id,
  }));
}
function actionDialog(op, config, initial = {}) {
  const context = snapshot,
    key = context.topic + ":" + op.id;
  const values = { ...config.defaults, ...(remembered.get("form:" + key) ?? {}), ...initial };
  const opts = {};
  const current = route();
  const load = async () => {
    for (const field of op.fields) opts[field.id] = await chooseValues(field.type);
    if (current.id)
      for (const field of op.fields) {
        if (opts[field.id]?.some((v) => v.id === current.id)) values[field.id] ??= current.id;
      }
    const fieldView = (f) => {
      const list = opts[f.id];
      if (
        [
          "service",
          "vehicle",
          "customer",
          "task",
          "inquiry",
          "order",
          "appointment",
          "dialog",
          "select",
        ].includes(f.type)
      ) {
        const choices = f.options?.map((v) => ({ id: v, label: f.optionLabels?.[v] ?? v })) ?? list;
        return html`<select name=${f.id} required>
          <option value="">Выберите…</option>
          ${choices.map((v) => html`<option value=${v.id} ?selected=${v.id === values[f.id]}>${v.label}</option>`)}
        </select>`;
      }
      if (f.type === "textarea")
        return html`<textarea name=${f.id} rows="4" required .value=${values[f.id] ?? ""}></textarea>`;
      return html`<input
        name=${f.id}
        type=${f.type}
        step=${f.type === "number" ? "any" : nothing}
        ?required=${f.id !== "dueAt"}
        .value=${f.type === "file" ? "" : (values[f.id] ?? "")}
      />`;
    };
    modal(
      op.title,
      html`<form
        @input=${(e) => {
          const f = e.currentTarget;
          remembered.set(
            "form:" + key,
            Object.fromEntries([...new FormData(f)].filter(([, v]) => typeof v === "string")),
          );
        }}
        @submit=${async (e) => {
          e.preventDefault();
          const form = e.currentTarget,
            button = form.querySelector("[type=submit]");
          button.disabled = true;
          try {
            const args = Object.fromEntries(new FormData(form));
            if (args.file instanceof File) {
              if (args.file.size > 6_000_000) throw new Error("Выберите файл до 6 МБ.");
              const file = args.file,
                base64 = await new Promise((ok, no) => {
                  const r = new FileReader();
                  r.onload = () => ok(r.result.split(",")[1]);
                  r.onerror = no;
                  r.readAsDataURL(file);
                });
              args.file = { name: file.name, base64 };
            }
            await post("preview", { operation: op.id, args }, context);
            remembered.delete("form:" + key);
            dismiss();
            await refresh();
            document.querySelector(".proposal")?.focus();
          } catch (err) {
            report(form.querySelector(".feedback"), err);
          } finally {
            button.disabled = false;
          }
        }}
      >
        ${op.fields.map((f) => html`<label>${f.label}${fieldView(f)}</label>`)}
        <p class="feedback" role="alert"></p>
        <button type="submit" class="accent-button">Предпросмотр</button>
      </form>`,
    );
  };
  load().catch(showError);
}

function planDetails(p) {
  const operationName = (id) => operations.find((op) => op.id === id)?.title ?? id;
  const fields = p.plan.sources.flatMap((source) => {
    const chosen = p.plan.fields.filter((f) => f.source === source);
    return chosen.length
      ? chosen
      : Object.entries(sources[source]?.columns ?? {}).map(([key, label]) => ({ source, key, label }));
  });
  const list = (items) =>
    items.length
      ? html`<ul>
          ${items.map((item) => html`<li>${item}</li>`)}
        </ul>`
      : html`<p>Нет</p>`;
  return html`<h3>Исходный запрос</h3>
    <pre class="planner-description">${p.plan.description}</pre>
    <h3>Проверенный план</h3>
    <p>Источники · ${p.plan.sources.map((id) => sources[id]?.label ?? id).join(", ") || "Нет"}</p>
    ${list(fields.map((f) => f.label + " · " + f.source + "." + f.key + (f.storage ? " · новое сохраняемое поле" : "")))}
    <p>
      Фильтры ·
      ${p.plan.filters.map((f) => f.label + " (" + f.source + "." + f.key + " = " + f.value + ")").join(", ") || "Нет"}
    </p>
    <p>Действия · ${p.plan.actions.map(operationName).join(", ") || "Нет"}</p>
    <h3>Сверка названий полей</h3>
    <p>
      Сверка находит названия из каталога, ключи и явный список полей. Пожелания в свободной форме можно
      сверить с исходным запросом.
    </p>
    ${list(
      (p.comparison ?? []).map(
        (r) =>
          r.term +
          " — " +
          (r.included.length ? "включено: " + r.included.join(", ") : "не включено") +
          (r.catalog.length
            ? " · в каталоге: " + r.catalog.join(", ")
            : " · точного совпадения в каталоге нет"),
      ),
    )}
    ${Object.entries(p.changes).map(([k, v]) => {
      const name = (x) => x.label ?? sources[x]?.label ?? operationName(x);
      return v.added.length || v.removed.length
        ? html`<p>
            ${{ actions: "Операции", sources: "Источники", fields: "Поля", filters: "Фильтры" }[k]} ·
            добавлено ${v.added.map(name).join(", ") || "—"} · убрано ${v.removed.map(name).join(", ") || "—"}
          </p>`
        : nothing;
    })}
    <h3>Как модель поняла задачу</h3>
    ${["requested", "suggested", "questions"].map((k, i) =>
      p.notes[k].length
        ? html`<h4>
              ${["Запрос в понимании модели", "Предложения модели", "Требует уточнения по мнению модели"][i]}
            </h4>
            ${list(p.notes[k])}`
        : nothing,
    )}`;
}
class ApprovalCard extends WorkspaceElement {
  async apply(p, button) {
    button.disabled = true;
    const card = button.closest(".proposal");
    const startAddress = location.hash;
    try {
      const result = await post("apply", {
        proposal: p.id,
        title: card.querySelector("[name=title]")?.value,
        allowStorage: card.querySelector("[name=storage]")?.checked === true,
      });
      if (location.hash !== startAddress) return;
      if (result.navigate) location.hash = "#/" + result.navigate;
      else if (result.tab && result.tab !== snapshot.tab.id) location.hash = "#/" + result.tab;
      else {
        await refresh();
        refreshRecords();
      }
    } catch (e) {
      report(card.querySelector(".feedback"), e);
    } finally {
      button.disabled = false;
    }
  }
  proposal(p, c) {
    const plan = p.plan;
    return html`<article class="proposal" id=${"proposal-" + p.id} tabindex="-1">
      <h2>${p.title}</h2>
      ${
        plan
          ? html`<label>Название вкладки<input name="title" .value=${plan.title} maxlength="72" /></label>
              ${planDetails(p)}
              <section class="tab-sample">
                <h3>Предпросмотр вкладки</h3>
                <data-blocks .plan=${plan} .preview=${true} .extra=${{}}></data-blocks>
                ${plan.actions.map((id) => html`<button disabled>${c.actionLabels[id] ?? id}</button>`)}
              </section>
              ${p.newFields.length ? html`<label><input type="checkbox" name="storage" /> Разрешаю сохранять поля ${p.newFields.map((f) => f.label + " (" + c.sources[f.source].label + ")").join(", ")}</label>` : nothing}`
          : p.preview?.map((t) => html`<pre>${t}</pre>`)
      }
      ${
        p.brand
          ? html`<div class="brand-preview">
              ${["light", "dark"].map(
                (mode) =>
                  html`<section ${palette(p.brand[mode].page, p.brand[mode].text)}>
                    <h3>${mode === "light" ? "Светлая тема" : "Тёмная тема"}</h3>
                    <p ${palette(p.brand[mode].surface, p.brand[mode].text)}>
                      Сайт · название компании и услуги
                    </p>
                    <table>
                      <tbody>
                        <tr>
                          <th>Офис</th>
                          <td>Карточка услуги</td>
                        </tr>
                      </tbody>
                    </table>
                    <p ${palette(p.brand[mode].accent, p.brand[mode].onAccent)}>Чат · сообщение диспетчера</p>
                  </section>`,
              )}
            </div>`
          : nothing
      }
      ${p.slot?.options?.map(
        (s) =>
          html`<button
            @click=${() =>
              actionDialog(
                c.operations.find((op) => op.id === "slot.check"),
                c,
                { date: s.key.slice(0, 10), time: s.key.slice(11), code: p.slot.code },
              )}
          >
            ${s.label}
          </button>`,
      )}
      <p class="feedback" role="alert"></p>
      <div class="row-actions">
        <button class="accent-button" @click=${(e) => this.apply(p, e.currentTarget)}>
          ${plan ? "Применить вкладку" : "Применить"}
        </button>
        <button
          @click=${async () => {
            await post("reject", { proposal: p.id });
            await refresh();
          }}
        >
          Отклонить
        </button>
      </div>
    </article>`;
  }
  render() {
    const c = this.config;
    return c.proposal ? this.proposal(c.proposal, c) : nothing;
  }
}
class OperationProgress extends WorkspaceElement {
  render() {
    return html`<section role="status">
      ${this.config.runs?.map((r) => html`<p>${r.title} · выполняется</p>`)}
    </section>`;
  }
}
class OfficeHeading extends WorkspaceElement {
  render() {
    const { title, description } = this.config;
    return html`<h1>${title}</h1>
      <p>${description}</p>`;
  }
}
class OfficeActions extends WorkspaceElement {
  render() {
    const c = this.config;
    return html`<div class="action-bar">
      ${c.operations?.map((op) => html`<button @click=${() => actionDialog(op, c)}>${op.title}</button>`)}
      ${c.section === "brand" && c.site ? html`<button @click=${() => this.command(c.nativePreview ? "openPreview" : "openSite")}>Открыть предпросмотр</button>` : nothing}
    </div>`;
  }
}
class OfficeRecords extends WorkspaceElement {
  render() {
    return html`<div class="record-view"></div>`;
  }
  updated(changes) {
    super.updated(changes);
    const r = route();
    if (fixedRoutes.has(r.tab)) showRecords(this.querySelector(".record-view"), r).catch(showError);
  }
}
class OfficeTable extends WorkspaceElement {
  render() {
    const c = this.config;
    return c.tab ? html`<data-blocks .plan=${c.tab} .extra=${c.extra}></data-blocks>` : nothing;
  }
}
class OfficeJournal extends WorkspaceElement {
  render() {
    return html`<section class="office-block">
        <h2>Операции и согласования</h2>
        ${this.config.activity?.map((e) => html`<p><time>${new Date(e.created).toLocaleString("ru-RU")}</time> · <a href=${"#/" + e.tab + "?topic=" + e.topic}>${e.title}</a> · ${e.outcome}</p>`)}
      </section>
      <office-journal></office-journal>`;
  }
}
class ConnectionStatus extends WorkspaceElement {
  render() {
    const d = this.config.dictation;
    return html`<section class="planner-settings">
        <h2>Планирование вкладок</h2>
        <p>
          Модель выбирает поля и действия из каталога профиля. Сервер проверяет план, затем A2UI отображает
          принятые компоненты.
        </p>
        <details>
          <summary>Показать промпт планировщика</summary>
          <pre>${this.config.plannerInstruction}</pre>
        </details>
        <button @click=${() => tabDialog(null, true)}>Попробовать создать вкладку</button>
      </section>
      <section class="dictation-settings">
        <h2>Голосовая диктовка</h2>
        <p role="status">${d?.message}</p>
        ${
          d?.phase !== "ready"
            ? html`<button
                ?disabled=${d?.phase === "installing"}
                @click=${async (e) => {
                  const btn = e.currentTarget;
                  btn.disabled = true;
                  try {
                    await fetchData("/api/panel/dictation/install", {
                      method: "POST",
                      headers: { "Content-Type": "application/json", "X-Frontsmith-Office": "1" },
                      body: "{}",
                    });
                    await refresh();
                  } catch (error) {
                    showError(error);
                    btn.disabled = false;
                  }
                }}
              >
                Подключить модуль диктовки
              </button>`
            : nothing
        }
      </section>
      ${this.config.canLogin && this.config.connections.codex !== "ready" ? html`<button ?disabled=${this.config.connections.codex === "signing_in"} @click=${() => this.command("login")}>Войти в ChatGPT</button>` : nothing}
      <dl>
        ${Object.entries(this.config.connections ?? {}).map(
          ([k, v]) =>
            html`<dt>
                ${{ office: "Офис", crm: "CRM", privacy: "Приватность", codex: "Codex", customers: "Клиенты", site: "Сайт" }[k] ?? k}
              </dt>
              <dd>
                ${{ ready: "Готово", login_required: "Требуется вход", signing_in: "Ожидается вход", error: "Ошибка", unavailable: "Недоступно" }[v] ?? v}
              </dd>`,
        )}
      </dl>`;
  }
}
class DesignProgress extends WorkspaceElement {
  render() {
    const { materialCount, materials = [], stages = [] } = this.config;
    const names = {
      research: "Исследование",
      brand: "Фирменное оформление",
      preview: "Предпросмотр",
      implementation: "Рабочий сайт",
      verification: "Проверка",
    };
    return html`<section class="office-block">
      <h2>Материалы и этапы</h2>
      <p>Исходных файлов · ${materialCount}</p>
      ${
        materials.length
          ? html`<ul>
              ${materials.map((name) => html`<li>${name}</li>`)}
            </ul>`
          : nothing
      }
      <ol>
        ${stages.map((s) => html`<li>${names[s.stage]} · ${{ complete: "готово", pending: "ожидает", stale: "источники изменились" }[s.status]}</li>`)}
      </ol>
    </section>`;
  }
}
class OfficeResults extends WorkspaceElement {
  render() {
    return html`<section class="artifacts">
      <h2>Результаты</h2>
      ${this.config.results?.map(
        (r) =>
          html`<article id=${"proposal-" + r.id} tabindex="-1">
            <p>${r.text}</p>
            ${r.files
              .filter((f) => f.endsWith(".md"))
              .map(
                (file) =>
                  html`<button
                    @click=${async () => {
                      const doc = await post("artifact", { proposal: r.id, file });
                      modal(r.title, html`<pre>${doc.text}</pre>`);
                    }}
                  >
                    ${file}
                  </button>`,
              )}
          </article>`,
      )}
    </section>`;
  }
}
const officeCatalog = new Catalog(officeCatalogId, "1.0", [
  entry("OperationProgress", "operation-progress", OperationProgress),
  entry("OfficeHeading", "office-heading", OfficeHeading),
  entry("OfficeActions", "office-actions", OfficeActions),
  entry("OfficeRecords", "office-records", OfficeRecords),
  entry("ApprovalCard", "office-approval", ApprovalCard),
  entry("OfficeTable", "office-table", OfficeTable),
  entry("OfficeJournal", "office-event-list", OfficeJournal),
  entry("DesignProgress", "office-design-progress", DesignProgress),
  entry("ConnectionStatus", "office-connections", ConnectionStatus),
  entry("OfficeResults", "office-results", OfficeResults),
]);
const processor = new MessageProcessor([sharedCatalog, officeCatalog, basicCatalog]);
function paint(msg) {
  const { surfaceId, components } = msg.createSurface;
  if (processor.model.getSurface(surfaceId))
    processor.processMessages([{ version: "1.0", updateComponents: { surfaceId, components } }]);
  else processor.processMessages([msg]);
  return processor.model.getSurface(surfaceId);
}
async function refresh() {
  const seq = ++epoch,
    current = route();
  const qs = new URLSearchParams({ tab: current.tab });
  if (current.params.has("topic")) qs.set("topic", current.params.get("topic"));
  let next;
  try {
    next = await fetchData("/api/panel/state?" + qs);
  } catch (e) {
    if (seq === epoch) showError(e);
    return;
  }
  if (seq !== epoch) return;
  snapshot = next;
  errorBox.hidden = true;
  if (!opened) {
    root.surface = paint(surface("layout", sharedCatalogId, "WorkspaceLayout", {}));
    await root.updateComplete;
    const element = root.querySelector("workspace-layout");
    await element.updateComplete;
    layout = connectLayout(element, next.layout);
    opened = true;
  }
  for (const msg of next.views) {
    const id = msg.createSurface.surfaceId,
      zone = root.querySelector('[data-zone="' + id + '"]');
    zone.surface = paint(msg);
    if (id === "work") {
      const commands = msg.createSurface.components.find((b) => b.component === "OfficeActions");
      siteUrl = commands ? JSON.parse(commands.config).site : null;
      requestAnimationFrame(() => {
        const records = document.querySelector("office-records .record-view");
        if (records && fixedRoutes.has(route().tab)) showRecords(records, route()).catch(showError);
      });
    }
  }
  document.querySelector("[data-business-name]").textContent = next.views[0]
    ? JSON.parse(next.views[0].createSurface.components[0].config).company
    : "Офис";
  if (!fixedRoutes.has(current.tab)) document.querySelector("[data-sync-text]").textContent = "Офис на связи";
  const message = current.params.get("message"),
    proposal = current.params.get("proposal");
  const target = message ? "msg-" + message : proposal ? "proposal-" + proposal : null;
  if (target && target !== lastMessage) {
    lastMessage = target;
    requestAnimationFrame(() => {
      const m = document.getElementById(target);
      m?.focus();
      m?.scrollIntoView({ block: "center" });
    });
  }
  if (!target) lastMessage = "";
}
function menu(id) {
  const tabs = JSON.parse(snapshot.views[0].createSurface.components[0].config).tabs;
  const index = tabs.findIndex((t) => t.id === id);
  const move = async (offset) => {
    const order = tabs.map((t) => t.id);
    [order[index], order[index + offset]] = [order[index + offset], order[index]];
    await post("reorder", { order });
    dismiss();
    await refresh();
  };
  modal(
    tabs[index].title,
    html`<div class="menu-stack">
      <button @click=${() => tabDialog(id)}>Редактировать задачу вкладки</button>
      <button ?disabled=${index === 0} @click=${() => move(-1)}>Переместить раньше</button>
      <button ?disabled=${index === tabs.length - 1} @click=${() => move(1)}>Переместить позже</button>
      ${
        tabs[index].builtin
          ? html`<button
              @click=${async () => {
                const current = await fetchData("/api/panel/state?tab=" + id);
                modal(
                  "Восстановить исходную вкладку?",
                  html`<p>История и офисные записи сохранятся.</p>
                    <button
                      @click=${async () => {
                        await post("resetTab", { revision: current.tab.revision }, current);
                        dismiss();
                        await refresh();
                      }}
                    >
                      Восстановить
                    </button>`,
                );
              }}
            >
              Восстановить исходную задачу
            </button>`
          : nothing
      }
    </div>`,
  );
}
async function tabDialog(id = null, trial = false) {
  const ctx = id ? await fetchData("/api/panel/state?tab=" + id) : snapshot,
    key = trial ? "trial" : (id ?? "+");
  modal(
    trial ? "Пробная вкладка" : id ? "Задача вкладки" : "Новая вкладка",
    html`<form
      @submit=${async (e) => {
        e.preventDefault();
        const form = e.currentTarget,
          text = form.elements.description.value;
        descriptions.set(key, text);
        const submit = form.querySelector("[type=submit]");
        submit.disabled = true;
        try {
          if (trial) {
            const proposal = await post("tabTrial", { description: text }, ctx);
            if (!form.isConnected || !dialog.open) return;
            modal(
              "Предпросмотр пробной вкладки",
              html`<h3>${proposal.plan.title}</h3>
                ${planDetails(proposal)}
                <data-blocks .plan=${proposal.plan} .sampleOnly=${true} .preview=${true}></data-blocks>
                <button @click=${() => tabDialog(null, true)}>Изменить описание</button>
                <button
                  @click=${() => {
                    descriptions.set("+", text);
                    tabDialog();
                  }}
                >
                  Перейти к созданию
                </button>`,
            );
            return;
          }
          await post("tabPlan", { edit: id, description: text }, ctx);
          dismiss();
          if (route().tab !== ctx.tab.id) location.hash = "#/" + ctx.tab.id;
          await refresh();
        } catch (err) {
          report(form.querySelector(".feedback"), err);
        } finally {
          submit.disabled = false;
        }
      }}
    >
      <label
        >Что вы будете делать в этом разделе?<textarea
          required
          maxlength="6500"
          name="description"
          aria-describedby="field-help"
          rows="6"
          @input=${(e) => descriptions.set(key, e.target.value)}
          .value=${descriptions.get(key) ?? (id ? ctx.tab.description : "")}
        ></textarea>
      </label>
      <p class="feedback" role="alert"></p>
      <p id="field-help">
        Чтобы сверить нужные колонки по названию, добавьте строку «Поля: …» и перечислите их через запятую.
      </p>
      <button type="submit" class="accent-button">
        ${id ? "Сохранить описание · предпросмотр" : "Подготовить предпросмотр"}
      </button>
    </form>`,
  );
}
function layoutDialog() {
  modal(
    "Компоновка",
    layoutControls({
      layout,
      saved: snapshot.layout,
      save: (value) => post("layout", { layout: value }),
      dismiss,
    }),
  );
}
function referenceDialog() {
  return new Promise((resolve) => {
    const tabs = new Map(
      JSON.parse(snapshot.views[0].createSurface.components[0].config).tabs.map((t) => [t.id, t.title]),
    );
    let generation = 0;
    const search = async (query, offset = 0) => {
      const seq = ++generation,
        target = dialog.querySelector(".search-results");
      try {
        const hits = await post("search", { query, offset });
        if (seq !== generation || !dialog.open) return;
        render(
          html`${hits.map(
            (r) =>
              html`<button
                @click=${() => {
                  resolve(r);
                  dismiss();
                }}
              >
                <strong>${tabs.get(r.tab) ?? r.tab} · ${r.name}</strong><br />${r.text.slice(0, 180)}
              </button>`,
          )}
          ${hits.length ? nothing : html`<p>Сообщений по запросу нет</p>`}
          ${offset ? html`<button @click=${() => search(query, Math.max(0, offset - 30))}>Более новые</button>` : nothing}
          ${hits.length === 30 ? html`<button @click=${() => search(query, offset + 30)}>Более ранние</button>` : nothing}`,
          target,
        );
      } catch (e) {
        if (seq === generation && dialog.open) target.textContent = e.message;
      }
    };
    dialog.addEventListener("close", () => resolve(null), { once: true });
    modal(
      "Сослаться на обсуждение",
      html`<label
          >Поиск по истории офиса<input type="search" @input=${(e) => search(e.target.value)}
        /></label>
        <div class="search-results"></div>`,
    );
    search("");
  });
}
async function command(kind, params) {
  switch (kind) {
    case "actionForm": {
      const commands = snapshot.views
        .find((v) => v.createSurface.surfaceId === "work")
        .createSurface.components.find((b) => b.component === "OfficeActions");
      if (!commands) return;
      const config = JSON.parse(commands.config);
      const op = config.operations.find((o) => o.id === params.id);
      if (op) return actionDialog(op, config);
      return;
    }
    case "move": {
      const tabs = JSON.parse(snapshot.views[0].createSurface.components[0].config).tabs.map((t) => t.id);
      if (!tabs.includes(params.id) || !tabs.includes(params.before) || params.id === params.before) return;
      tabs.splice(tabs.indexOf(params.id), 1);
      tabs.splice(tabs.indexOf(params.before), 0, params.id);
      await post("reorder", { order: tabs });
      break;
    }
    case "dictationSettings":
      location.hash = "#/settings";
      return;
    case "transcribeDictation": {
      const result = await fetchData("/api/panel/dictation/transcribe", {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream", "X-Frontsmith-Office": "1" },
        body: params.pcm,
        signal: params.signal,
      });
      return result.text;
    }
    case "tabMenu":
      return menu(params.id);
    case "tabPlanDialog":
      return tabDialog();
    case "findReference":
      return referenceDialog();
    case "openSite":
      if (siteUrl && /^http:\/\/127\.0\.0\.1:\d+\/?$/.test(siteUrl))
        window.open(siteUrl, "_blank", "noopener");
      return;
    case "selectTopic":
      await post(kind, params);
      location.hash = "#/" + snapshot.tab.id + "?topic=" + params.topic;
      break;
    case "newTopicDialog": {
      const ctx = snapshot;
      modal(
        "Новая тема",
        html`<form
          @submit=${async (e) => {
            e.preventDefault();
            const t = await post("newTopic", { name: e.currentTarget.elements.name.value }, ctx);
            dismiss();
            location.hash = "#/" + ctx.tab.id + "?topic=" + t.id;
          }}
        >
          <label>Название<input name="name" maxlength="80" required /></label><button>Начать тему</button>
        </form>`,
      );
      return;
    }
    default:
      await post(kind, params);
  }
  await refresh();
}
root.addEventListener("workspace-command", (e) => {
  const d = e.detail;
  command(d.kind, d.params)
    .then(d.resolve)
    .catch((err) => {
      if (d.kind !== "transcribeDictation") showError(err);
      d.reject(err);
    });
});
document.querySelector("#layout-toggle").onclick = () => layout && layoutDialog();
document.querySelector("#compact-toggle").onclick = () => document.body.classList.toggle("compact-chat");
document.querySelector("[data-refresh]").onclick = () => {
  refresh();
  refreshRecords();
};
window.addEventListener("hashchange", refresh);
document.querySelector(".skip-link").onclick = (e) => {
  e.preventDefault();
  document.querySelector(".work-zone")?.focus();
};
import "./data-blocks.js";
await refresh();
const events = new EventSource("/api/panel/events");
let timer;
events.onmessage = () => {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    await refresh();
    refreshRecords();
    window.dispatchEvent(new Event("office-data"));
  }, 80);
};
events.onerror = () => showError(new Error("Связь с офисом прервана. Подключаемся повторно…"));
