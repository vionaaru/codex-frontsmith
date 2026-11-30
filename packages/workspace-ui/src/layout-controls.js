import { html } from "lit";
import { initialLayout } from "./layout.js";
export function layoutControls({ layout, saved, save, dismiss }) {
  const start = layout.get();
  return html`<form
    @change=${(e) => layout.set(Object.fromEntries(new FormData(e.currentTarget)))}
    @submit=${async (e) => {
      e.preventDefault();
      await save(layout.get());
      dismiss();
    }}
  >
    <label
      >Вкладки<select name="nav">
        <option value="top" ?selected=${start.nav === "top"}>Сверху</option>
        <option value="side" ?selected=${start.nav === "side"}>Сбоку</option>
      </select></label
    >
    <label
      >Чат<select name="chat">
        ${[
          ["left", "Слева"],
          ["right", "Справа"],
          ["bottom", "Под рабочей областью"],
        ].map(([v, l]) => html`<option value=${v} ?selected=${v === start.chat}>${l}</option>`)}
      </select></label
    >
    <button type="submit" class="accent-button">Закрепить</button>
    <button
      type="button"
      @click=${() => {
        layout.set(saved);
        dismiss();
      }}
    >
      Вернуть сохранённые размеры
    </button>
    <button
      type="button"
      @click=${async () => {
        layout.set(initialLayout);
        await save(layout.get());
        dismiss();
      }}
    >
      Исходная компоновка
    </button>
  </form>`;
}
