import { createServer } from "node:http";
import { spawn, fork } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const desktopRoot = path.join(process.env.LOCALAPPDATA ?? os.homedir(), "Frontsmith Office");
const env = { ...process.env, FRONTSMITH_DESKTOP: "1" };
env.FRONTSMITH_BUSINESS_ROOT ??= path.join(desktopRoot, "business");
env.FRONTSMITH_DATA_ROOT ??= path.join(desktopRoot, "data");
env.FRONTSMITH_CODEX_HOST_ROOT ??= path.join(env.FRONTSMITH_DATA_ROOT, "codex-host");
if (existsSync(path.join(root, "bin", "codex.exe"))) env.CODEX_BIN = path.join(root, "bin", "codex.exe");
const token = randomBytes(24).toString("hex");
let child = null,
  office = null,
  stopping = false,
  address,
  ready = false,
  phase = "setup",
  feedback = "",
  officeUrl;
const browser = process.argv.includes("--browser");
function systemBrowser(url) {
  if (!/^http:\/\/127\.0\.0\.1:\d+(?:\/.*)?$/.test(url)) throw Error("Недопустимый адрес предпросмотра");
  const proc = spawn("rundll32.exe", ["url.dll,FileProtocolHandler", url], {
    windowsHide: true,
    stdio: "ignore",
  });
  proc.unref();
}
async function freePort() {
  const server = createServer();
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const port = server.address().port;
  await new Promise((ok) => server.close(ok));
  return String(port);
}
function run(script, args, onMessage) {
  const proc = fork(path.join(root, script), args, {
    env,
    cwd: root,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  for (const stream of [proc.stdout, proc.stderr])
    stream.on("data", (chunk) => {
      // Only progress headlines reach the setup UI. Credentials and device codes stay with Codex login.
      const last = chunk
        .toString()
        .trim()
        .split(/\r?\n/)
        .filter((s) => /^\d+\. |^✓ |^✗ |^! CODEX_NOT/.test(s))
        .at(-1);
      if (last) feedback = last.slice(0, 250);
      else if (chunk.toString().includes("ERR_MODULE_NOT_FOUND"))
        feedback = "Неполная поставка приложения. Установите исправленную сборку.";
    });
  proc.on("message", (msg) => onMessage?.(msg));
  return proc;
}
async function startOffice() {
  feedback = "Запускаем службы";
  for (const name of ["OFFICE", "SITE", "CRM", "PRIVACY"])
    env["FRONTSMITH_" + name + "_PORT"] ??= await freePort();
  phase = "starting";
  office = run("scripts/frontsmith.mjs", [], (msg) => {
    if (msg.type === "ready") {
      officeUrl = msg.office;
      ready = true;
      phase = "ready";
      feedback = msg.aiReady ? "Codex подключён" : "Локальные операции доступны";
    }
    if (msg.type === "failed") {
      phase = "error";
      feedback = msg.code;
    }
  });
  office.on("exit", () => {
    ready = false;
    office = null;
    if (!stopping && phase !== "login") {
      phase = "error";
      feedback ||= "Сервер офиса остановлен";
    }
  });
}
function bootstrap(name, blueprint) {
  phase = "preparing";
  child = run("scripts/bootstrap.mjs", ["--yes", "--business-name", name, "--blueprint", blueprint]);
  child.once("exit", (code) => {
    child = null;
    if (stopping) return;
    if (code !== 0) {
      phase = "error";
      return;
    }
    startOffice().catch((e) => {
      phase = "error";
      feedback = e.message;
    });
  });
}
function login() {
  phase = "login";
  feedback = "Завершите вход в открывшемся браузере";
  child = run("services/codex-host/login.mjs", []);
  child.once("exit", async (code) => {
    child = null;
    if (stopping) return;
    if (code !== 0) {
      phase = ready ? "ready" : "error";
      feedback = "Вход не завершён";
      return;
    }
    if (office) {
      const stopped = new Promise((ok) => office.once("exit", ok));
      office.send({ type: "shutdown" });
      await stopped;
    }
    await startOffice();
  });
}
const html =
  '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Цифровой офис · Frontsmith</title><link rel="stylesheet" href="/setup.css"><main><h1>Цифровой офис</h1><p id="state"></p><form id="setup"><label>Название компании<input required name="name" maxlength="100"></label><label>Профиль<select name="blueprint"><option value="generic-service">Сервисная компания</option><option value="auto-service">Автосервис</option></select></label><button>Подготовить офис</button></form><button id="login" hidden>Войти в ChatGPT</button> <a id="open" hidden>Открыть офисную панель</a></main><script src="/setup.js" defer></script></html>';
const js = `
const key=location.hash.slice(1);const headers={"content-type":"application/json","x-frontsmith-launch":key};
async function send(kind,args={}){const r=await fetch("/action",{method:"POST",headers,body:JSON.stringify({kind,...args})});if(!r.ok)throw Error(await r.text());await draw();}
async function draw(){const r=await fetch("/state",{headers});if(!r.ok)return;const s=await r.json();
document.querySelector("#state").textContent=({setup:"Настройка первого запуска",preparing:"Подготовка служб",starting:"Запуск офиса",ready:"Офис готов",login:"Вход в ChatGPT",error:"Не удалось завершить подготовку"})[s.phase]+" · "+s.feedback;
document.querySelector("#setup").hidden=!["setup","error"].includes(s.phase);document.querySelector("#login").hidden=s.phase!=="ready";
const link=document.querySelector("#open");link.hidden=!s.ready;link.href=s.officeUrl??"#";}
document.querySelector("form").onsubmit=e=>{e.preventDefault();send("prepare",Object.fromEntries(new FormData(e.target))).catch(e=>document.querySelector("#state").textContent=e.message);};
document.querySelector("#login").onclick=()=>send("login");draw();setInterval(draw,1200);`;
const server = createServer(async (req, res) => {
  const url = req.url;
  if (req.headers.host !== new URL(address).host) {
    res.writeHead(421).end();
    return;
  }
  res.setHeader("cache-control", "no-store");
  res.setHeader("content-security-policy", "default-src 'self'; base-uri 'none'; frame-ancestors 'none'");
  res.setHeader("referrer-policy", "no-referrer");
  if (req.method === "GET" && url === "/") {
    res.setHeader("content-type", "text/html;charset=utf-8");
    return res.end(html);
  }
  if (req.method === "GET" && url === "/setup.css") {
    res.setHeader("content-type", "text/css");
    return res.end(
      "body{font:16px/1.5 Segoe UI,sans-serif;background:#f5f2eb;color:#16212b}main{max-width:560px;margin:10vh auto;padding:32px;background:#fffdf8;border-radius:12px}label{display:grid;gap:4px;margin:14px 0}button,a,input,select{font:inherit;padding:8px}a,button{cursor:pointer}",
    );
  }
  if (req.method === "GET" && url === "/setup.js") {
    res.setHeader("content-type", "text/javascript;charset=utf-8");
    return res.end(js);
  }
  if (
    req.headers["x-frontsmith-launch"] !== token ||
    (req.headers.origin && req.headers.origin !== address)
  ) {
    res.writeHead(403).end();
    return;
  }
  if (req.method === "GET" && url === "/state") {
    res.setHeader("content-type", "application/json");
    return res.end(JSON.stringify({ phase, feedback, ready, officeUrl }));
  }
  if (req.method === "POST" && url === "/action") {
    try {
      let input = "";
      for await (const chunk of req) {
        input += chunk;
        if (input.length > 1024) throw Error("Слишком большой запрос");
      }
      const data = JSON.parse(input);
      if (
        data.kind === "prepare" &&
        ["setup", "error"].includes(phase) &&
        !child &&
        !office &&
        typeof data.name === "string" &&
        data.name.trim() &&
        data.name.length <= 100 &&
        ["generic-service", "auto-service"].includes(data.blueprint)
      )
        bootstrap(data.name.trim(), data.blueprint);
      else if (data.kind === "login" && phase === "ready" && !child) login();
      else throw Error("Действие сейчас недоступно");
      return res.end("ok");
    } catch (e) {
      res.writeHead(400);
      return res.end(e.message);
    }
  }
  res.writeHead(404).end();
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
address = "http://127.0.0.1:" + server.address().port;
const entry = address + "/#" + token;
console.log(entry);
if (browser) systemBrowser(entry);
if (existsSync(path.join(env.FRONTSMITH_BUSINESS_ROOT, "business.json")))
  bootstrap("Компания", "generic-service");
async function shutdown() {
  if (stopping) return;
  stopping = true;
  child?.kill();
  if (office) {
    const stopped = new Promise((ok) => office.once("exit", ok));
    office.send({ type: "shutdown" });
    await stopped;
  }
  server.closeAllConnections();
  server.close(() => process.exit(0));
}
if (!browser) {
  process.stdin.resume();
  process.stdin.on("end", shutdown);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
