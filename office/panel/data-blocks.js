import { LitElement, html, nothing } from "lit";
import { sources } from "./source-schema.mjs";

class DataBlocks extends LitElement {
  static properties = {
    plan: { attribute: false },
    extra: { attribute: false },
    preview: { type: Boolean },
    sampleOnly: { type: Boolean },
    rows: { state: true },
    filter: { state: true },
    error: { state: true },
  };
  constructor() {
    super();
    this.rows = {};
    this.filter = "";
    this.generation = 0;
  }
  createRenderRoot() {
    return this;
  }
  willUpdate() {
    const signature = JSON.stringify([this.plan?.sources, this.plan?.revision]);
    if (signature !== this.signature) {
      this.signature = signature;
      this.load();
    }
  }
  connectedCallback() {
    super.connectedCallback();
    this.refresh = () => this.load();
    window.addEventListener("office-data", this.refresh);
  }
  disconnectedCallback() {
    window.removeEventListener("office-data", this.refresh);
    super.disconnectedCallback();
  }
  async load() {
    const seq = ++this.generation;
    if (this.sampleOnly) {
      this.rows = {};
      return;
    }
    try {
      const entries = await Promise.all(
        (this.plan?.sources ?? [])
          .filter((s) => Object.hasOwn(sources, s))
          .map(async (id) => {
            const route =
              id === "schedule" ? "schedule" : sources[id].api + (id === "results" ? "?performed=yes" : "");
            const r = await fetch("/api/" + route);
            const data = await r.json();
            if (!r.ok) throw Error(data.error?.message ?? "Источник недоступен");
            return [id, id === "schedule" ? data.data.appointments : data.data];
          }),
      );
      if (seq === this.generation) {
        this.rows = Object.fromEntries(entries);
        this.error = null;
      }
    } catch (e) {
      if (seq === this.generation) this.error = e.message;
    }
  }
  async edit(row, field, input) {
    const key = [field.source, row.id, field.key].join(".");
    await new Promise((resolve, reject) =>
      this.dispatchEvent(
        new CustomEvent("workspace-command", {
          bubbles: true,
          composed: true,
          detail: {
            kind: "extra",
            params: {
              source: field.source,
              field: field.key,
              record: row.id,
              value: input.value,
              before: this.extra?.[key] ?? "",
            },
            resolve,
            reject,
          },
        }),
      ),
    );
  }
  render() {
    if (!this.plan) return nothing;
    return html`${this.error ? html`<p role="alert">${this.error}</p>` : nothing}
    ${
      this.plan.filters?.length
        ? html`<label
            >Фильтр<select @change=${(e) => (this.filter = e.target.value)}>
              <option value="">Все записи</option>
              ${this.plan.filters.map((f, i) => html`<option value=${i}>${f.label}</option>`)}
            </select></label
          >`
        : nothing
    }
    ${this.plan.sources
      .filter((k) => sources[k])
      .map((k) => {
        const source = sources[k],
          selected = this.plan.fields.filter((f) => f.source === k);
        const fields = selected.length
          ? selected
          : Object.entries(source.columns).map(([key, label]) => ({ key, label }));
        const filter = this.filter !== "" ? this.plan.filters[Number(this.filter)] : null;
        const rows = (this.rows[k] ?? []).filter(
          (r) =>
            !filter ||
            filter.source !== k ||
            String(r[filter.key] ?? "")
              .toLocaleLowerCase()
              .includes(filter.value.toLocaleLowerCase()),
        );
        return html`<section class="office-block">
          <h3>${source.label}</h3>
          <div class="table-scroll">
            <table>
              <thead>
                <tr>
                  ${fields.map((f) => html`<th>${f.label}</th>`)}
                </tr>
              </thead>
              <tbody>
                ${rows.map(
                  (row) =>
                    html`<tr>
                      ${fields.map(
                        (f) =>
                          html`<td>
                            ${
                              f.storage
                                ? html`<label
                                      >${f.label}<input
                                        .value=${this.extra?.[[k, row.id, f.key].join(".")] ?? ""}
                                        ?disabled=${this.preview}
                                    /></label>
                                    ${!this.preview ? html`<button @click=${(e) => this.edit(row, f, e.currentTarget.previousElementSibling.querySelector("input")).catch((err) => (this.error = err.message))}>Сохранить</button>` : nothing}`
                                : String(row[f.key] ?? "—")
                            }
                          </td>`,
                      )}
                    </tr>`,
                )}
              </tbody>
            </table>
          </div>
          ${rows.length ? nothing : html`<p>Подходящих записей пока нет</p>`}
        </section>`;
      })}`;
  }
}
customElements.define("data-blocks", DataBlocks);
class Journal extends LitElement {
  static properties = { events: { state: true }, error: { state: true } };
  createRenderRoot() {
    return this;
  }
  connectedCallback() {
    super.connectedCallback();
    this.refresh = () => this.load();
    window.addEventListener("office-data", this.refresh);
    this.load();
  }
  disconnectedCallback() {
    window.removeEventListener("office-data", this.refresh);
    super.disconnectedCallback();
  }
  async load() {
    try {
      const r = await fetch("/api/events");
      const b = await r.json();
      if (!r.ok) throw Error(b.error.message);
      this.events = b.data;
    } catch (e) {
      this.error = e.message;
    }
  }
  render() {
    return html`<section class="office-block">
      ${this.error ?? ""}${this.events?.map((e) => html`<p><time>${new Date(e.occurred_at).toLocaleString("ru-RU")}</time> · ${e.summary}</p>`)}
    </section>`;
  }
}
customElements.define("office-journal", Journal);
