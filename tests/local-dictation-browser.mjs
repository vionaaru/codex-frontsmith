// Opt-in real ASR acceptance. Supply a freshly prepared synthetic office, two WAVs and their known text.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { freePort } from "../services/crm/runtime.mjs";

const [office, first, expectedFirst, second, expectedSecond] = process.argv.slice(2);
if (
  !/^http:\/\/127\.0\.0\.1:\d+$/.test(office ?? "") ||
  !expectedFirst ||
  !expectedSecond ||
  expectedFirst === expectedSecond
)
  throw Error("Ожидаются адрес тестового офиса, WAV и ожидаемый текст для каждой из двух разных записей");
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function wait(read, label, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await read();
    if (result) return result;
    await pause(150);
  }
  throw Error("Истекло время ожидания: " + label);
}
for (const [file, expected, install] of [
  [first, expectedFirst, true],
  [second, expectedSecond, false],
]) {
  const clip = await readFile(file);
  const port = await freePort();
  const profile = await mkdtemp(path.join(os.tmpdir(), "frontsmith-dictation-browser-"));
  const child = spawn(
    process.env.FRONTSMITH_TEST_BROWSER ?? "chrome",
    [
      "--headless=new",
      "--no-first-run",
      "--disable-gpu",
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      "--autoplay-policy=no-user-gesture-required",
      "--use-file-for-fake-audio-capture=" + path.resolve(file) + "%noloop",
      "--remote-debugging-address=127.0.0.1",
      "--remote-debugging-port=" + port,
      "--user-data-dir=" + profile,
      "about:blank",
    ],
    { windowsHide: true, stdio: "ignore" },
  );
  const exited = once(child, "exit");
  let socket;
  try {
    const page = await wait(async () => {
      try {
        return (await (await fetch("http://127.0.0.1:" + port + "/json/list")).json()).find(
          (p) => p.type === "page",
        );
      } catch {
        return false;
      }
    }, "браузер");
    socket = new WebSocket(page.webSocketDebuggerUrl);
    await once(socket, "open");
    let id = 0;
    const pending = new Map(),
      businessPosts = [];
    socket.onmessage = ({ data }) => {
      const m = JSON.parse(data);
      if (m.id) {
        pending.get(m.id)?.(m);
        pending.delete(m.id);
      }
      if (m.method === "Network.requestWillBeSent" && m.params.request.method === "POST")
        businessPosts.push(m.params.request.url);
    };
    const send = (method, params = {}) =>
      new Promise((ok) => {
        pending.set(++id, ok);
        socket.send(JSON.stringify({ id, method, params }));
      });
    const js = async (expression) => {
      const reply = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (reply.error || reply.result.exceptionDetails)
        throw Error(
          reply.error?.message ?? reply.result.exceptionDetails.exception?.description ?? expression,
        );
      return reply.result.result.value;
    };
    const button = (label) =>
      "Array.from(document.querySelectorAll('button')).find(b=>!b.disabled&&(b.getAttribute('aria-label')||b.textContent.trim())===" +
      JSON.stringify(label) +
      ")";
    const click = async (label) => {
      await wait(() => js("!!" + button(label)), label);
      await js(button(label) + ".click()");
    };
    await send("Network.enable");
    if (!install)
      await send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-reduced-motion", value: "reduce" }],
      });
    await send("Page.navigate", { url: office + "/#/company" });
    if (install && !process.argv.includes("--installed")) {
      await click("Диктовка в настройках");
      await click("Подключить модуль диктовки");
      let last = "";
      await wait(
        async () => {
          const status = await js("document.querySelector('.dictation-settings [role=status]')?.innerText");
          if (status && status !== last) {
            console.log(status);
            last = status;
          }
          if (status && (await js("!!" + button("Подключить модуль диктовки"))) && !status.includes("около"))
            throw Error(status);
          return status?.includes("подключена");
        },
        "установка T-one",
        920000,
      );
      await js("location.hash='#/company'");
    }
    await wait(
      () =>
        js(
          "document.querySelector('[aria-current=page]')?.dataset.nav==='company' && !!document.querySelector('.composer textarea') && !!" +
            button("Диктовать"),
        ),
      "готовый чат компании",
    );
    const count = await js("document.querySelectorAll('.chat-log article').length");
    await js(
      "(()=>{const e=document.querySelector('.composer textarea');e.value='До после';e.dispatchEvent(new Event('input',{bubbles:true}));e.setSelectionRange(2,2);})()",
    );
    await click("Диктовать");
    await wait(() => js("!!document.querySelector('.voice-level meter')"), "запись");
    // Finite fake input followed by silence, never a physical microphone.
    const duration = Math.max(3200, (1000 * clip.length) / 32000 + 1200);
    const meter = await js(`(async()=>{
      const end=performance.now()+${duration};let peak=0;
      while(performance.now()<end){peak=Math.max(peak,document.querySelector('.voice-level meter').value);await new Promise(r=>setTimeout(r,60));}
      return {peak,timer:document.querySelector('.voice-level [role=timer]').innerText,animation:getComputedStyle(document.querySelector('.voice-level i')).animationName};
    })()`);
    assert(meter.peak > 0, "Индикатор уровня должен отреагировать на звуковую дорожку");
    assert.notEqual(meter.timer, "0:00");
    if (!install) assert.equal(meter.animation, "none");
    console.log(
      "Микрофон WAV · уровень",
      meter.peak.toFixed(2),
      "· таймер",
      meter.timer,
      "· анимация",
      meter.animation,
    );
    await click("Завершить");
    await wait(
      () => js("document.querySelector('.voice-status')?.textContent.includes('Распознаю')"),
      "распознавание",
    );
    if (install) {
      await js("location.hash='#/tasks'");
      await wait(
        () =>
          js(
            "document.querySelector('[aria-current=page]')?.dataset.nav==='tasks' && !document.querySelector('workspace-chat').recording",
          ),
        "завершение в исходной теме",
      );
      assert.equal(await js("document.querySelector('.composer textarea').value"), "");
      await js("location.hash='#/company'");
      await wait(
        () => js("document.querySelector('[aria-current=page]')?.dataset.nav==='company'"),
        "возврат в исходную тему",
      );
    }
    const received = await wait(
      async () => {
        const error = await js("document.querySelector('.composer [role=alert]')?.innerText");
        if (error) throw Error(error);
        const value = await js("document.querySelector('.composer textarea')?.value");
        return value && value !== "До после" ? value : null;
      },
      "черновик",
      130000,
    );
    assert.equal(received, "До " + expected + " после");
    assert.equal(await js("document.querySelectorAll('.chat-log article').length"), count);
    assert(businessPosts.every((url) => new URL(url).origin === office));
    assert.equal(businessPosts.filter((url) => url.endsWith("/api/panel/action")).length, 0);
    assert.equal(businessPosts.filter((url) => url.endsWith("/api/panel/dictation/transcribe")).length, 1);
    console.log("PASS редактируемый черновик:", received, "· отправок в чат: 0");
  } finally {
    socket?.close();
    child.kill();
    await exited;
  }
}
