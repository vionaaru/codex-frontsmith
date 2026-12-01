// Runs in the actual page. All writes go through the panel's own controls.
export async function exerciseDictationTurn(saved) {
  const wait = async (read, label) => {
    for (let i = 0; i < 160; i++) {
      const value = await read();
      if (value) return value;
      await new Promise((ok) => setTimeout(ok, 50));
    }
    throw Error(label + " · " + document.body.innerText.slice(-800));
  };
  const same = (actual, expected, label) => {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
      throw Error(label + " · " + JSON.stringify({ actual, expected }));
  };
  const click = async (name) =>
    (
      await wait(
        () =>
          [...document.querySelectorAll("button")].find(
            (b) => !b.disabled && (b.getAttribute("aria-label") || b.innerText.trim()) === name,
          ),
        "Кнопка " + name,
      )
    ).click();
  const set = (el, text) => {
    el.value = text;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const editor = () => document.querySelector(".composer textarea");
  const topic = () => document.querySelector(".chat-topics select")?.value;
  const workText = () => document.querySelector(".work-zone").innerText;
  const topicFrom = (url) => new URLSearchParams(new URL(url).hash.split("?")[1]).get("topic");
  const open = async (url) => {
    location.hash = new URL(url).hash;
    await wait(() => topic() === topicFrom(url) && location.href === url, "Открытие сохранённой темы");
  };
  const navOrder = () => [...document.querySelectorAll("[draggable][data-nav]")].map((a) => a.dataset.nav);
  const messages = () =>
    [...document.querySelectorAll(".chat-log article")].map((el) => ({
      id: el.id,
      role: el.querySelector("small").textContent,
      text: el.querySelector("p").textContent,
      links: [...el.querySelectorAll("a")].map((a) => a.getAttribute("href")),
    }));
  const makeTopic = async (section, name) => {
    (
      await wait(
        () => document.querySelector('[data-nav="' + section + '"][draggable]'),
        "Вкладка " + section,
      )
    ).click();
    await wait(
      () => document.querySelector("[aria-current=page]")?.dataset.nav === section && editor(),
      "Раздел " + section,
    );
    await click("Новая тема");
    set(await wait(() => document.querySelector("dialog[open] [name=name]"), "Название темы"), name);
    await click("Начать тему");
    await wait(
      () =>
        document.querySelector(".chat-topics select")?.selectedOptions[0]?.textContent === name &&
        topic() === topicFrom(location.href),
      "Адрес темы",
    );
    return location.href;
  };
  const turns = async () => await (await fetch("/_turns")).json();
  const baseline = "Контрольная заметка компании";
  const spoken = "Перенеси выезд на четверг",
    corrected = "Перенеси выезд на пятницу";
  const answer = "Подготовил изменение условий выезда на пятницу.";
  const checkLink = async (recordLink) => {
    const anchor = [...document.querySelectorAll(".chat-log a")].find(
      (a) => a.getAttribute("href") === recordLink,
    );
    if (!anchor) throw Error("В сообщении отсутствует ссылка на изменённую услугу");
    anchor.click();
    const id = new URLSearchParams(recordLink.split("?")[1]).get("record");
    const row = await wait(
      () => document.querySelector('[data-record="' + CSS.escape(id) + '"]'),
      "Связанная строка каталога",
    );
    await wait(() => row.innerText.includes("Выезд в пятницу"), "Применённое условие в каталоге");
    same(location.hash, recordLink, "Адрес записи");
  };
  const complete = async (evidence) =>
    fetch("/_result", {
      method: "POST",
      body: JSON.stringify({
        ok: true,
        catalog: document.querySelectorAll("a2ui-surface").length,
        ...evidence,
      }),
    });
  try {
    if (saved) {
      await wait(
        () => topic() === topicFrom(saved.aUrl) && messages().some((m) => m.text === answer),
        "История после перезапуска",
      );
      same(location.href, saved.aUrl, "Исходный полный адрес A");
      same(messages(), saved.aMessages, "Сообщения, идентификаторы и ссылки A после перезапуска");
      same(navOrder(), saved.order, "Порядок после перезапуска");
      await checkLink(saved.recordLink);
      await open(saved.bUrl);
      same(messages(), saved.bMessages, "История B после перезапуска");
      same(workText(), saved.bWork, "Рабочая область B после перезапуска");
      same(await turns(), [], "Чтение сохранённых данных после перезапуска");
      await complete({ restored: saved.aUrl, recordLink: saved.recordLink });
      return;
    }
    const bUrl = await makeTopic("company", "Б · Компания");
    set(editor(), baseline);
    await click("Отправить");
    await wait(() => messages().some((m) => m.text === "Заметка компании сохранена"), "Контрольный ответ B");
    const bMessages = messages();
    const bWork = workText();
    same(
      bMessages.map((m) => m.text),
      [baseline, "Заметка компании сохранена"],
      "Начальная история B",
    );
    const aUrl = await makeTopic("services", "А · Условия выезда");
    const chat = document.querySelector("workspace-chat");
    let finishTranscript;
    chat.dictationProvider = {
      label: "Сценарная диктовка",
      needsAudio: true,
      transcribe: ({ topic: source, audio }) => {
        same(source, topicFrom(aUrl), "Источник диктовки");
        if (!(audio instanceof Blob)) throw Error("Не получена запись микрофона");
        return new Promise((ok) => (finishTranscript = ok));
      },
    };
    await click("Диктовать");
    await click("Завершить");
    await wait(() => finishTranscript, "Задержка расшифровки");
    await open(bUrl);
    set(editor(), "Незаконченная заметка Б");
    finishTranscript(spoken);
    await wait(
      () => !document.querySelector(".composer").innerText.includes("Распознаю…"),
      "Завершение диктовки при открытом B",
    );
    same(editor().value, "Незаконченная заметка Б", "Черновик B при диктовке в A");
    same(messages(), bMessages, "Лента B при диктовке");
    await open(aUrl);
    await wait(() => editor().value === spoken, "Текст диктовки в A");
    same(messages(), [], "Диктовка до отправки");
    same(await turns(), [baseline], "Диктовка не запускает turn");
    set(editor(), corrected);
    same(await turns(), [baseline], "Правка черновика не запускает turn");
    let finished = false;
    const observe = (e) => {
      if (e.detail.kind !== "chat" || e.detail.params.topic !== topicFrom(aUrl)) return;
      document.removeEventListener("workspace-command", observe, true);
      const resolve = e.detail.resolve;
      e.detail.resolve = (value) => {
        resolve(value);
        finished = true;
      };
    };
    document.addEventListener("workspace-command", observe, true);
    await click("Отправить");
    await wait(async () => (await turns()).length === 2, "Запрос дошёл до тестового Host");
    same(await turns(), [baseline, corrected], "Ровно один исправленный запрос");
    await open(bUrl);
    const before = navOrder(),
      index = before.indexOf("company");
    document
      .querySelector("[draggable][data-nav=company]")
      .dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }));
    await click(index === 0 ? "Переместить позже" : "Переместить раньше");
    await wait(
      () => !document.querySelector("dialog").open && navOrder().indexOf("company") !== index,
      "Перестановка во время ожидания Codex",
    );
    const order = navOrder();
    if (!(await fetch("/_turn-release", { method: "POST" })).ok)
      throw Error("Не удалось отпустить ответ Host");
    // Wait for durable completion in A while B remains the current, observable screen.
    await wait(async () => {
      const state = await (await fetch("/api/panel/state?tab=services&topic=" + topicFrom(aUrl))).json();
      const surface = state.data.views.find((v) => v.createSurface.surfaceId === "chat");
      return JSON.parse(surface.createSurface.components[0].config).messages.some((m) => m.text === answer);
    }, "Ответ сохранён в A");
    await wait(() => finished, "Панель получила и обработала ответ");
    same(location.href, bUrl, "Поздний ответ оставляет оператора в B");
    same(messages(), bMessages, "Лента B после ответа");
    same(workText(), bWork, "Рабочая область B после позднего ответа");
    same(editor().value, "Незаконченная заметка Б", "Черновик B после ответа");
    same(document.querySelectorAll(".proposal").length, 0, "Согласование отсутствует в B");
    await open(aUrl);
    await wait(
      () => document.querySelector(".proposal")?.innerText.includes("Выезд в пятницу"),
      "Предпросмотр в A",
    );
    same(
      messages()
        .filter((m) => m.role === "Вы")
        .map((m) => m.text),
      [corrected],
      "Единственный запрос в A",
    );
    same(
      messages()
        .filter((m) => m.role === "Codex")
        .map((m) => m.text),
      [answer],
      "Единственный ответ в A",
    );
    if (
      workText().includes("четверг") ||
      messages().some((m) => m.text.includes("четверг"))
    )
      throw Error("Исходная диктовка попала в результат");
    await click("Применить");
    const recordLink = await wait(
      () =>
        messages()
          .flatMap((m) => m.links)
          .find((h) => h.startsWith("#/services?record=")),
      "Ссылка на услугу в истории A",
    );
    const aMessages = messages();
    await checkLink(recordLink);
    await open(bUrl);
    same(messages(), bMessages, "Лента B после согласования");
    same(await turns(), [baseline, corrected], "Согласование не дублирует turn");
    await complete({ aUrl, bUrl, aMessages, bMessages, bWork, order, recordLink, turns: await turns() });
  } catch (error) {
    await fetch("/_result", {
      method: "POST",
      body: JSON.stringify({ error: error.stack, body: document.body.innerText.slice(-700) }),
    });
  }
}
