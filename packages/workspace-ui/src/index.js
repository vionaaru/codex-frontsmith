import { A2uiLitElement } from "@a2ui/lit";
import { Catalog } from "@a2ui/web_core";
import { html, nothing } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { z } from "zod";
import { catalogId } from "./schema.js";
import { testDictationProvider } from "./dictation.js";

export class WorkspaceElement extends A2uiLitElement {
  createRenderRoot() {
    return this;
  }
  get config() {
    return JSON.parse(this.controller?.props.config ?? "{}");
  }
  command(kind, params = {}) {
    return new Promise((resolve, reject) => {
      this.dispatchEvent(
        new CustomEvent("workspace-command", {
          bubbles: true,
          composed: true,
          detail: { kind, params, resolve, reject },
        }),
      );
    });
  }
}
export const entry = (name, tagName, element) => ({
  name,
  tagName,
  element,
  schema: z.object({ config: z.string() }),
});
class Navigation extends WorkspaceElement {
  render() {
    const { tabs = [], active } = this.config;
    const move = (id, before) => this.command("move", { id, before });
    return html`<nav aria-label="Разделы офиса">
      ${this.config.status ? html`<span class="ai-status">AI · ${{ ready: "подключён", login_required: "требуется вход", signing_in: "ожидается вход", unavailable: "недоступен", error: "ошибка подключения" }[this.config.status] ?? "недоступен"}</span>` : nothing}${repeat(
        tabs,
        (t) => t.id,
        (t) =>
          html` <a
            href=${"#/" + t.id}
            data-nav=${t.id}
            draggable="true"
            aria-current=${t.id === active ? "page" : nothing}
            @dragstart=${(e) => e.dataTransfer.setData("text/plain", t.id)}
            @dragover=${(e) => e.preventDefault()}
            @drop=${(e) => {
              e.preventDefault();
              move(e.dataTransfer.getData("text/plain"), t.id);
            }}
            @contextmenu=${(e) => {
              e.preventDefault();
              this.command("tabMenu", { id: t.id });
            }}
            @keydown=${(e) => {
              if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
                e.preventDefault();
                this.command("tabMenu", { id: t.id });
              }
            }}
            >${t.title}</a
          >`,
      )}
      <button
        aria-label="Создать вкладку"
        title="Создать вкладку"
        @click=${() => this.command("tabPlanDialog")}
      >
        ＋
      </button>
    </nav>`;
  }
}
export class SectionChat extends WorkspaceElement {
  constructor() {
    super();
    this.drafts = new Map();
    this.references = new Map();
    this.busy = new Set();
    this.errors = new Map();
    this.atEnd = true;
    this.recording = null;
    this.dictationProvider = testDictationProvider;
  }
  get editor() {
    return this.querySelector("textarea");
  }
  get log() {
    return this.querySelector(".chat-log");
  }
  willUpdate(changed) {
    this.previousTop = this.log?.scrollTop ?? 0;
    super.willUpdate(changed);
  }
  updated(changed) {
    super.updated(changed);
    const topic = this.config.topic;
    if (!topic || !this.log) return;
    const select = this.querySelector(".chat-topics select");
    if (select && select.value !== topic) select.value = topic;
    const switched = this.lastTopic !== topic;
    if (switched || this.atEnd) this.log.scrollTop = this.log.scrollHeight;
    else this.log.scrollTop = this.previousTop;
    this.lastTopic = topic;
    if (!this.resizeObserver) {
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.log?.clientHeight) return;
        if (this.atEnd) this.log.scrollTop = this.log.scrollHeight;
        else if (this.anchor?.item.isConnected) {
          this.log.scrollTop +=
            this.anchor.item.getBoundingClientRect().top -
            this.log.getBoundingClientRect().top -
            this.anchor.offset;
        }
      });
      this.resizeObserver.observe(this.log);
    }
    this.rememberAnchor();
  }
  rememberAnchor() {
    if (!this.log?.clientHeight || this.atEnd) {
      this.anchor = null;
      return;
    }
    const top = this.log.getBoundingClientRect().top;
    const item = [...this.log.querySelectorAll("article")].find(
      (el) => el.getBoundingClientRect().bottom > top,
    );
    this.anchor = item ? { item, offset: item.getBoundingClientRect().top - top } : null;
  }
  draft(topic) {
    return this.drafts.get(topic) ?? "";
  }
  async send(c) {
    const text = this.draft(c.topic);
    if (!text.trim() || this.busy.has(c.topic)) return;
    this.busy.add(c.topic);
    this.errors.delete(c.topic);
    this.requestUpdate();
    try {
      await this.command("chat", {
        tab: c.tab,
        topic: c.topic,
        text,
        references: (this.references.get(c.topic) ?? []).map((r) => r.id),
      });
      if (this.draft(c.topic) === text) this.drafts.delete(c.topic);
      this.references.delete(c.topic);
    } catch (e) {
      this.errors.set(c.topic, e.message);
    } finally {
      this.busy.delete(c.topic);
      this.requestUpdate();
    }
  }
  async dictate(c) {
    if (this.recording) return;
    const provider = this.dictationProvider;
    const session = {
      topic: c.topic,
      cancelled: false,
      media: null,
      chunks: [],
      abort: new AbortController(),
    };
    this.recording = session;
    this.errors.delete(c.topic);
    this.requestUpdate();
    try {
      session.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (session.cancelled || !this.isConnected) {
        session.stream.getTracks().forEach((t) => t.stop());
        return;
      }
      session.media = new MediaRecorder(session.stream);
      session.media.ondataavailable = ({ data }) => {
        if (provider.needsAudio && !session.cancelled && data.size) session.chunks.push(data);
      };
      session.media.onstop = async () => {
        session.stream.getTracks().forEach((t) => t.stop());
        try {
          if (!session.cancelled) {
            session.recognizing = true;
            this.requestUpdate();
            const audio = provider.needsAudio
              ? new Blob(session.chunks, { type: session.media.mimeType })
              : undefined;
            session.chunks.length = 0;
            const transcript = await provider.transcribe({
              topic: session.topic,
              audio,
              signal: session.abort.signal,
            });
            if (session.cancelled) return;
            if (typeof transcript !== "string" || !transcript.trim())
              throw Error("Не удалось распознать речь. Можно повторить запись.");
            const current = this.draft(session.topic);
            this.drafts.set(
              session.topic,
              current + (current && !/\s$/.test(current) ? " " : "") + transcript,
            );
          }
        } catch (e) {
          if (!session.cancelled) this.errors.set(session.topic, e.message);
        } finally {
          session.chunks.length = 0;
          if (this.recording === session) this.recording = null;
          this.requestUpdate();
        }
      };
      // The test provider discards every audio chunk locally.
      session.media.onerror = () => {
        session.cancelled = true;
        this.errors.set(session.topic, "Запись прервана.");
        this.stopVoice(true);
      };
      session.media.start();
      this.requestUpdate();
    } catch (e) {
      session.stream?.getTracks().forEach((t) => t.stop());
      this.errors.set(c.topic, "Микрофон недоступен. Проверьте разрешение на запись.");
      this.recording = null;
      this.requestUpdate();
    }
  }
  stopVoice(cancelled) {
    const r = this.recording;
    if (!r) return;
    r.cancelled = cancelled;
    if (cancelled) {
      r.abort.abort();
      r.chunks.length = 0;
    }
    if (r.media?.state === "recording") r.media.stop();
    else if (cancelled) {
      r.stream?.getTracks().forEach((t) => t.stop());
      this.recording = null;
    }
    this.requestUpdate();
  }
  disconnectedCallback() {
    this.stopVoice(true);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    super.disconnectedCallback();
  }
  async attach(c) {
    const ref = await this.command("findReference", {});
    if (ref)
      this.references.set(c.topic, [
        ...(this.references.get(c.topic) ?? []).filter((x) => x.id !== ref.id),
        ref,
      ]);
    this.requestUpdate();
  }
  render() {
    const c = this.config;
    if (!c.topic) return nothing;
    const voice = this.recording;
    return html`<header class="chat-head"><strong>Чат раздела</strong><span>${c.title}</span></header>
      <div class="chat-topics">
        <select
          aria-label="Тема чата"
          .value=${c.topic}
          @change=${(e) => this.command("selectTopic", { topic: e.target.value })}
        >
          ${c.topics.map((t) => html`<option value=${t.id} ?selected=${t.id === c.topic}>${t.name}</option>`)}
        </select>
        <button title="Новая тема" aria-label="Новая тема" @click=${() => this.command("newTopicDialog")}>
          ＋
        </button>
      </div>
      <div
        class="chat-log"
        tabindex="0"
        aria-label="История темы"
        @scroll=${() => {
          this.atEnd = this.log.scrollHeight - this.log.scrollTop - this.log.clientHeight < 28;
          this.querySelector(".chat-latest").hidden = this.atEnd;
          this.rememberAnchor();
        }}
      >
        <div class="chat-messages">
          ${repeat(
            c.messages,
            (m) => m.id,
            (m) =>
              html`<article tabindex="-1" id=${"msg-" + m.id} class=${"bubble " + m.role}>
                <small>${{ user: "Вы", assistant: "Codex", system: "Офис" }[m.role]}</small>
                <p>${m.text}</p>
                ${m.refs.map((r) => (r.id ? html`<a href=${"#/" + r.tab + "?topic=" + r.topic + "&message=" + r.id}>К сообщению</a>` : r.route ? html`<a href=${"#/" + r.route}>${r.title ?? (r.record ? "К записи" : "Открыть раздел")}</a>` : r.action ? html`<button @click=${() => this.command("actionForm", { id: r.action })}>${r.title}</button>` : nothing))}
              </article>`,
          )}
        </div>
      </div>
      <button
        class="chat-latest"
        ?hidden=${this.atEnd}
        @click=${() => {
          this.log.scrollTop = this.log.scrollHeight;
        }}
      >
        К новым сообщениям ↓
      </button>
      <div class="composer">
        ${(this.references.get(c.topic) ?? []).map(
          (ref) =>
            html`<button
              @click=${() => {
                this.references.set(
                  c.topic,
                  this.references.get(c.topic).filter((x) => x.id !== ref.id),
                );
                this.requestUpdate();
              }}
            >
              ${ref.name} ×
            </button>`,
        )}
        <label
          ><span class="visually-hidden">Сообщение</span
          ><textarea
            rows="3"
            placeholder="Сообщение по этому разделу"
            .value=${this.draft(c.topic)}
            @input=${(e) => this.drafts.set(c.topic, e.target.value)}
            @keydown=${(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                this.send(c);
              }
            }}
          ></textarea>
        </label>
        <div class="composer-actions">
          <button
            title="Сослаться на обсуждение"
            aria-label="Сослаться на обсуждение"
            @click=${() => this.attach(c)}
          >
            ↗
          </button>
          ${
            voice
              ? html`<button
                    ?disabled=${!voice.media || voice.recognizing}
                    @click=${() => this.stopVoice(false)}
                  >
                    Завершить</button
                  ><button @click=${() => this.stopVoice(true)}>Отменить</button>`
              : html`<button
                  title=${"Диктовать · " + this.dictationProvider.label}
                  aria-label="Диктовать"
                  @click=${() => this.dictate(c)}
                >
                  🎙
                </button>`
          }
          ${this.busy.has(c.topic) ? html`<button @click=${() => this.command("stopChat", { tab: c.tab, topic: c.topic })}>Остановить ответ</button>` : nothing}
          <button class="accent-button" ?disabled=${this.busy.has(c.topic)} @click=${() => this.send(c)}>
            ${this.busy.has(c.topic) ? "Ожидаем…" : "Отправить"}
          </button>
        </div>
        <small
          >${voice ? (voice.recognizing ? "Распознаём · " : "Идёт запись · ") : ""}${this.dictationProvider.label}</small
        >
        ${this.errors.has(c.topic) ? html`<p class="feedback" role="alert">${this.errors.get(c.topic)}</p>` : nothing}
      </div>`;
  }
}
class Layout extends WorkspaceElement {
  render() {
    return html`<div class="zones">
      <div class="nav-zone"><a2ui-surface data-zone="navigation"></a2ui-surface></div>
      <div class="nav-divider" role="separator" tabindex="0" aria-label="Размер панели вкладок"></div>
      <div class="content-zones">
        <aside class="chat-zone"><a2ui-surface data-zone="chat"></a2ui-surface></aside>
        <div class="chat-divider" role="separator" tabindex="0" aria-label="Размер чата"></div>
        <main class="work-zone" tabindex="-1"><a2ui-surface data-zone="work"></a2ui-surface></main>
      </div>
    </div>`;
  }
}
export const sharedCatalog = new Catalog(catalogId, "1.0", [
  entry("WorkspaceLayout", "workspace-layout", Layout),
  entry("WorkspaceNavigation", "workspace-navigation", Navigation),
  entry("SectionChat", "workspace-chat", SectionChat),
]);
