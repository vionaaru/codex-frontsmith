import { fileURLToPath } from "node:url";
import { freePort } from "../services/crm/runtime.mjs";
import { startDelayedOffice } from "./panel-delayed-office.mjs";
import { exerciseDictationTurn } from "./panel-dictation-turn.mjs";
import { createServer, request } from "node:http";
import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

async function exercise(mode) {
  const errors = [];
  window.addEventListener("error", (e) => errors.push(e.message));
  const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
  async function until(fn, label) {
    for (let i = 0; i < 200; i++) {
      const found = fn();
      if (found) return found;
      await sleep(50);
    }
    throw Error(label + " · " + document.body.innerText.slice(-900) + " · " + errors.join(" | "));
  }
  const button = (label, ctx = document) =>
    [...ctx.querySelectorAll("button")].find(
      (b) => (b.getAttribute("aria-label") || b.textContent.trim()) === label,
    );
  const click = async (label, ctx) => {
    const b = await until(
      () => button(label, ctx) && !button(label, ctx).disabled && button(label, ctx),
      "Кнопка " + label,
    );
    b.click();
  };
  const editor = () => document.querySelector(".composer textarea");
  const input = (el, val) => {
    el.value = val;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const active = (title) => document.querySelector(".chat-head span")?.textContent === title;
  document.addEventListener("securitypolicyviolation", (e) => {
    if (e.violatedDirective.startsWith("script")) errors.push(e.violatedDirective);
  });
  try {
    if (mode === "example") {
      await until(() => editor(), "Самостоятельный чат");
      input(editor(), "Сообщение примера");
      await click("Отправить");
      await until(
        () => document.querySelector(".chat-log")?.innerText.includes("Сообщение примера"),
        "Событие компонента",
      );
      const log = document.querySelector(".chat-log");
      for (let i = 0; i < 18; i++) {
        const message = "История примера " + i + " " + "Длинное сообщение. ".repeat(14);
        input(editor(), message);
        await click("Отправить");
        await until(
          () => log.lastElementChild?.lastElementChild?.innerText.includes(message.trim()),
          "Добавление истории",
        );
      }
      if (log.scrollHeight <= log.clientHeight) throw Error("Нужна длинная история");
      log.scrollTop = 30;
      await until(() => !document.querySelector(".chat-latest").hidden, "Кнопка новых сообщений");
      const readPosition = log.scrollTop;
      input(editor(), "Новое внизу");
      await click("Отправить");
      await until(() => log.innerText.includes("Новое внизу"), "Новое сообщение ниже места чтения");
      if (Math.abs(log.scrollTop - readPosition) > 3) throw Error("Новое сообщение сдвинуло место чтения");
      document.querySelector(".chat-latest").focus();
      await click("К новым сообщениям ↓");
      await until(() => log.scrollHeight - log.scrollTop - log.clientHeight < 28, "Переход вниз");
      await click("Компоновка");
      await until(() => document.querySelector("dialog").open, "Переключатель примера");
      await fetch("/_result", {
        method: "POST",
        body: JSON.stringify({ ok: true, mode, catalog: document.querySelectorAll("a2ui-surface").length }),
      });
      return;
    }
    await until(() => button("Настроить компанию"), "Открытие компании");
    if (mode === "restart") {
      await until(
        () => document.querySelector('workspace-layout[data-chat="bottom"]'),
        "Восстановление компоновки",
      );
      await click("Чат / раздел");
      if (!editor().getBoundingClientRect().height || document.body.scrollWidth > innerWidth)
        throw Error("Компактный режим");
    } else {
      const theme = await until(() => document.querySelector(".brand-theme-control"), "Выбор темы");
      const luminance = (rgb) => {
        const [r, g, b] = rgb
          .match(/[\d.]+/g)
          .slice(0, 3)
          .map((x) => Number(x) / 255)
          .map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const backgrounds = new Set();
      for (const mode of ["light", "dark"]) {
        theme.value = mode;
        theme.dispatchEvent(new Event("change", { bubbles: true }));
        await until(() => document.documentElement.dataset.theme === mode, "Применение темы");
        const css = getComputedStyle(editor()),
          bg = luminance(css.backgroundColor),
          fg = luminance(css.color);
        backgrounds.add(css.backgroundColor);
        if ((Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05) < 4.5)
          throw Error("Контраст поля сообщения: " + mode);
      }
      if (backgrounds.size !== 2) throw Error("Поле ввода не реагирует на смену темы");
      const chat = document.querySelector("workspace-chat");
      chat.dictationProvider = {
        label: "Сценарная диктовка",
        needsAudio: false,
        transcribe: async () => "Тестовая расшифровка",
      };
      input(editor(), "Черновик компании");
      await click("Диктовать");
      await click("Завершить");
      await until(() => editor()?.value.includes("Тестовая расшифровка"), "Диктовка");
      location.hash = "#/tasks";
      await until(() => active("Задачи"), "Вкладка задач");
      if (editor().value) throw Error("Смешаны черновики");
      location.hash = "#/company";
      await until(() => active("Компания"), "Вкладка компании");
      if (!editor().value.includes("Черновик компании Тестовая")) throw Error("Потерян черновик");
      const previous = chat.dictationProvider;
      let finish;
      chat.dictationProvider = {
        label: "Проверка задержки",
        needsAudio: true,
        transcribe: ({ audio }) => {
          if (!(audio instanceof Blob)) throw Error("Передача записи");
          return new Promise((ok) => (finish = ok));
        },
      };
      await click("Диктовать");
      await click("Завершить");
      await until(() => finish, "Ожидание результата");
      location.hash = "#/tasks";
      await until(() => active("Задачи"), "Смена темы во время распознавания");
      finish("Исходная тема");
      await until(() => !chat.recording, "Получение текста");
      if (editor().value) throw Error("Расшифровка попала в другую тему");
      location.hash = "#/company";
      await until(
        () => active("Компания") && editor().value.endsWith("Исходная тема"),
        "Расшифровка исходной темы",
      );
      chat.dictationProvider = previous;
      const beforeCancel = editor().value;
      await click("Диктовать");
      const tracks = await until(() => chat.recording?.stream?.getTracks(), "Доступ к микрофону");
      await click("Отменить");
      await until(() => !chat.recording, "Отмена диктовки");
      if (tracks.some((t) => t.readyState !== "ended")) throw Error("Микрофон не освобождён");
      await click("Диктовать");
      const lost = await until(() => chat.recording?.stream?.getAudioTracks()[0], "Запись перед отключением");
      lost.dispatchEvent(new Event("ended"));
      await until(
        () => !chat.recording && chat.innerText.includes("Микрофон отключён"),
        "Отключение устройства",
      );
      if (lost.readyState !== "ended") throw Error("Потерянный микрофон не освобождён");
      if (editor().value !== beforeCancel) throw Error("Отмена повредила ввод");
      const media = navigator.mediaDevices,
        originalCapture = media.getUserMedia;
      media.getUserMedia = async () => {
        throw new DOMException("Denied", "NotAllowedError");
      };
      await click("Диктовать");
      await until(() => chat.innerText.includes("Микрофон недоступен"), "Отказ микрофона");
      media.getUserMedia = originalCapture;
      chat.dictationProvider = {
        label: "Проверка ошибки",
        needsAudio: false,
        transcribe: async () => {
          throw Error("Синтетическая ошибка распознавания");
        },
      };
      await click("Диктовать");
      await click("Завершить");
      await until(
        () => chat.innerText.includes("Синтетическая ошибка распознавания"),
        "Ошибка распознавания",
      );
      if (editor().value !== beforeCancel) throw Error("Ошибка распознавания повредила черновик");
      chat.dictationProvider = previous;
      const nav = () => Array.from(document.querySelectorAll("[data-nav][draggable]"), (a) => a.dataset.nav);
      const firstNav = nav();
      const companyLink = document.querySelector('[draggable][data-nav="company"]');
      companyLink.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }));
      await click(
        firstNav.at(-1) === "company" ? "Переместить раньше" : "Переместить позже",
        document.querySelector("dialog"),
      );
      await until(
        () =>
          !document.querySelector("dialog").open && nav().indexOf("company") !== firstNav.indexOf("company"),
        "Перестановка клавиатурой",
      );
      const target = document.querySelector('[draggable][data-nav="tasks"]'),
        transfer = new DataTransfer();
      companyLink.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: transfer }));
      target.dispatchEvent(
        new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }),
      );
      await until(() => nav().indexOf("company") === nav().indexOf("tasks") - 1, "Перетаскивание вкладки");
      const side = document.querySelector(".chat-zone"),
        sideHeight = side.getBoundingClientRect().height;
      const sideWidth = side.getBoundingClientRect().width;
      const vertical = document.querySelector(".chat-divider");
      vertical.focus();
      vertical.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      if (
        side.getBoundingClientRect().height !== sideHeight ||
        side.getBoundingClientRect().width <= sideWidth
      )
        throw Error("Размер бокового чата");
      await click("Компоновка");
      const select = await until(() => document.querySelector("dialog [name=chat]"), "Настройка положения");
      select.value = "bottom";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await click("Закрепить");
      await until(() => !document.querySelector("dialog").open, "Закрепление");
      const divider = document.querySelector(".chat-divider"),
        before = Number(divider.getAttribute("aria-valuenow"));
      const inputBottom = editor().getBoundingClientRect().bottom;
      divider.focus();
      divider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
      if (Number(divider.getAttribute("aria-valuenow")) <= before) throw Error("Разделитель с клавиатуры");
      if (Math.abs(editor().getBoundingClientRect().bottom - inputBottom) > 1)
        throw Error("Поле ввода сдвинулось при изменении высоты");
      location.hash = "#/settings";
      await until(() => active("Настройки"), "Настройки");
      const promptBox = await until(() => document.querySelector(".planner-settings details"), "Промпт");
      promptBox.querySelector("summary").click();
      const plannerState = await (await fetch("/api/panel/state?tab=settings")).json();
      const plannerConfig = JSON.parse(
        plannerState.data.views
          .flatMap((v) => v.createSurface.components)
          .find((c) => c.component === "ConnectionStatus").config,
      );
      if (!promptBox.open || promptBox.querySelector("pre").textContent !== plannerConfig.plannerInstruction)
        throw Error("Промпт скрыт");
      const beforeTrial = nav();
      await click("Попробовать создать вкладку");
      const trialInput = await until(
        () => document.querySelector("dialog [name=description]"),
        "Описание пробы",
      );
      const request = "  Выезды\nПоля: Задача, Срок, Код ворот  ";
      input(trialInput, request);
      await click("Подготовить предпросмотр");
      const trial = await until(
        () => document.querySelector("dialog .planner-description"),
        "Пробный предпросмотр",
      );
      if (trial.textContent !== request) throw Error("Изменён исходный запрос");
      const trialText = document.querySelector("dialog").innerText;
      for (const text of [
        "задача — включено: tasks.title",
        "срок — не включено · в каталоге: tasks.due_at",
        "код ворот — не включено · точного совпадения в каталоге нет",
        "Как модель поняла задачу",
      ])
        if (!trialText.includes(text)) throw Error("Нет результата сравнения: " + text);
      if (JSON.stringify(nav()) !== JSON.stringify(beforeTrial)) throw Error("Проба создала вкладку");
      await click("Изменить описание");
      const retry = document.querySelector("dialog [name=description]");
      if (retry.value !== request) throw Error("Потерян исходный запрос");
      input(retry, "Проверка отклонения поля");
      await click("Подготовить предпросмотр");
      await until(
        () => document.querySelector("dialog .feedback")?.innerText.includes("CustomerProvider"),
        "Причина отклонения",
      );
      await click("Закрыть окно", document.querySelector("dialog"));
      location.hash = "#/company";
      await until(() => active("Компания"), "Возврат к обычному созданию");
      await click("Создать вкладку");
      const desc = await until(
        () => document.querySelector("dialog textarea[name=description]"),
        "Описание вкладки",
      );
      input(desc, "Список следующих действий");
      await click("Подготовить предпросмотр");
      await until(
        () => [...document.querySelectorAll("h3")].some((h) => h.textContent === "Предпросмотр вкладки"),
        "Предпросмотр вкладки",
      );
      await click("Применить вкладку");
      await until(() => location.hash.startsWith("#/tab-"), "Создание вкладки");
      await until(() => document.querySelector("data-blocks table"), "Динамическая таблица");
      location.hash = "#/tasks";
      await until(() => active("Задачи"), "Возврат на задачи");
      await click("Добавить задачу");
      const title = await until(() => document.querySelector("dialog [name=title]"), "Форма задачи");
      input(title, "Проверка из окна");
      await click("Предпросмотр", document.querySelector("dialog"));
      await until(() => !document.querySelector("dialog").open, "Предложение задачи");
      await click("Применить", document.querySelector(".proposal"));
      await until(
        () => document.querySelector(".record-view")?.innerText.includes("Проверка из окна"),
        "Обновление списка задач",
      );
      location.hash = "#/services";
      await until(() => active("Услуги и цены") && document.querySelector(".record-view table"), "Каталог");
      const section = (await (await fetch("/api/panel/state?tab=services")).json()).data;
      const action = async (kind, params) => {
        const r = await fetch("/api/panel/action", {
          method: "POST",
          headers: { "content-type": "application/json", "x-frontsmith-office": "1" },
          body: JSON.stringify({
            tab: "services",
            topic: section.topic,
            requestId: crypto.randomUUID(),
            kind,
            ...params,
          }),
        });
        const body = await r.json();
        if (!r.ok) throw Error(body.error.message);
        return body.data;
      };
      const comment = "Новое условие из второго окна";
      const proposal = await action("preview", {
        operation: "service.description",
        args: { code: "visit", description: comment },
      });
      input(editor(), "Незавершённый ввод при обновлении");
      await action("apply", { proposal: proposal.id });
      await until(
        () => document.querySelector(".record-view table")?.innerText.includes(comment),
        "Событие от второго оператора",
      );
      if (editor().value !== "Незавершённый ввод при обновлении") throw Error("Обновление сбросило ввод");
    }
    if (errors.length) throw Error(errors.join(" | "));
    await fetch("/_result", {
      method: "POST",
      body: JSON.stringify({
        ok: true,
        mode,
        width: innerWidth,
        catalog: document.querySelectorAll("a2ui-surface").length,
      }),
    });
  } catch (e) {
    await fetch("/_result", {
      method: "POST",
      body: JSON.stringify({ error: e.stack, console: errors, body: document.body.innerText.slice(-900) }),
    });
  }
}
export async function checkBrowser({ root, url }) {
  const candidates = [
    process.env.FRONTSMITH_TEST_BROWSER,
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    path.join(process.env.ProgramFiles ?? "", "Google/Chrome/Application/chrome.exe"),
    path.join(process.env["ProgramFiles(x86)"] ?? "", "Microsoft/Edge/Application/msedge.exe"),
  ];
  const binary = candidates.find((p) => p && existsSync(p));
  if (!binary) throw Error("Нужен установленный Chrome или Edge.");
  let resolve,
    upstreamUrl = url;
  let delayedOffice, checkpoint, turnScript;
  const delayedPort = await freePort();
  const proxy = createServer(async (req, res) => {
    if (delayedOffice && req.url === "/_turns") {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify(delayedOffice.turns));
    }
    if (delayedOffice && req.url === "/_turn-release" && req.method === "POST") {
      delayedOffice.release();
      res.writeHead(204);
      return res.end();
    }
    if (req.url?.startsWith("/_exercise.js")) {
      res.setHeader("content-type", "text/javascript");
      if (turnScript) return res.end(turnScript);
      return res.end("(" + exercise.toString() + ")(new URLSearchParams(location.search).get('mode'));");
    }
    if (req.url === "/_result" && req.method === "POST") {
      let text = "";
      for await (const chunk of req) text += chunk;
      res.end("ok");
      resolve(JSON.parse(text));
      return;
    }
    if (req.url === "/" || req.url?.startsWith("/?")) {
      const page = await fetch(upstreamUrl + "/");
      res.setHeader("content-type", "text/html;charset=utf-8");
      const policy = page.headers.get("content-security-policy");
      if (policy) res.setHeader("content-security-policy", policy);
      return res.end(
        (await page.text()).replace("</body>", '<script src="/_exercise.js" defer></script></body>'),
      );
    }
    const headers = { ...req.headers, host: new URL(upstreamUrl).host };
    if (headers.origin) headers.origin = upstreamUrl;
    const forwarded = request(upstreamUrl + req.url, { method: req.method, headers }, (upstream) => {
      res.writeHead(upstream.statusCode, upstream.headers);
      upstream.pipe(res);
      res.on("close", () => upstream.destroy());
    });
    forwarded.on("error", () => res.destroy());
    req.pipe(forwarded);
  });
  await new Promise((ok) => proxy.listen(0, "127.0.0.1", ok));
  const example = spawn(
    process.execPath,
    [fileURLToPath(new URL("../packages/workspace-ui/example-server.mjs", import.meta.url))],
    { env: { ...process.env, EXAMPLE_PORT: "0" }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  );
  try {
    const exampleUrl = await new Promise((ok, no) => {
      example.once("error", no);
      example.stdout.once("data", (d) => ok(String(d).trim()));
      example.once("exit", () => no(Error("Не запустился независимый пример")));
    });
    for (const [mode, size] of [
      ["wide", "1366,920"],
      ["restart", "390,844"],
      ["example", "900,750"],
      ["delayed-turn", "1366,920"],
      ["reopened-turn", "1366,920"],
    ]) {
      let entry = "http://127.0.0.1:" + proxy.address().port + "/?mode=" + mode + "#/company";
      if (mode === "example") upstreamUrl = exampleUrl;
      if (mode === "delayed-turn" || mode === "reopened-turn") {
        const previousPid = delayedOffice?.pid;
        await delayedOffice?.stop();
        delayedOffice = await startDelayedOffice(path.join(root, "delayed-office"), delayedPort);
        assert.notEqual(delayedOffice.pid, previousPid);
        upstreamUrl = delayedOffice.url;
        entry = checkpoint?.aUrl ?? "http://127.0.0.1:" + proxy.address().port + "/#/company";
        turnScript =
          "(" + exerciseDictationTurn.toString() + ")(" + JSON.stringify(checkpoint ?? null) + ");";
      }
      let timer;
      const result = new Promise((ok, no) => {
        resolve = ok;
        timer = setTimeout(() => no(Error("Браузер не вернул результат за 60 секунд.")), 60000);
      });
      const args = [
        "--headless=new",
        "--disable-gpu",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-networking",
        "--use-fake-device-for-media-stream",
        "--use-fake-ui-for-media-stream",
        "--autoplay-policy=no-user-gesture-required",
        "--window-size=" + size,
        "--user-data-dir=" + path.join(root, "browser-" + mode),
        entry,
      ];
      const proc = spawn(binary, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
      const closed = new Promise((ok) => proc.once("close", ok));
      let log = "";
      proc.stderr.on("data", (data) => (log = (log + data).slice(-2000)));
      proc.on("error", (e) => resolve({ error: e.message }));
      try {
        const evidence = await result;
        if (delayedOffice) evidence.officePid = delayedOffice.pid;
        await writeFile(path.join(root, "browser-" + mode + ".json"), JSON.stringify(evidence, null, 2));
        assert(evidence.ok, JSON.stringify(evidence) + " " + log);
        assert(evidence.catalog >= 4);
        if (mode === "delayed-turn") checkpoint = evidence;
        if (mode === "reopened-turn")
          console.log(
            "✓ Chrome: диктовка → исправление → поздний ответ → согласование → запись; ссылка и обе ленты восстановлены после перезапуска",
          );
      } finally {
        clearTimeout(timer);
        proc.kill();
        await closed;
      }
    }
  } finally {
    await delayedOffice?.stop();
    example.kill();
    proxy.closeAllConnections();
    await new Promise((ok) => proxy.close(ok));
  }
}
