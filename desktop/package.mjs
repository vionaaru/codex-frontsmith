import { execFileSync, spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, copyFile, cp, mkdir, readFile, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
if (process.platform !== "win32" || process.arch !== "x64")
  throw Error("Сборка установщика поддерживается в Windows x64.");
process.chdir(root);
await import("../scripts/build-panel.mjs");
const tauri = path.join(root, "desktop", "src-tauri");
const payload = path.join(tauri, "payload");
const staging = path.join(tauri, "payload.preparing");
for (const dir of [payload, staging]) {
  if (path.dirname(path.resolve(dir)) !== tauri) throw Error("Неверная папка сборки");
}
await rm(staging, { recursive: true, force: true });
await mkdir(staging, { recursive: true });
async function copy(relative, target = relative) {
  const source = path.join(root, relative),
    dest = path.join(staging, target);
  await mkdir(path.dirname(dest), { recursive: true });
  await copyFile(source, dest, constants.COPYFILE_FICLONE);
}
// Git's tracked inventory excludes business files, CRM state, authorisation and backups.
const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 8_000_000 })
  .split("\0")
  .filter(Boolean);
const allowed =
  /^(?:api\/contact\.js$|vendor\/|blueprints\/|office\/(?:db|lib|customers|public)\/|services\/(?:codex-host|conversation|crm|privacy)\/|scripts\/|website\/|workflows\/|\.agents\/skills\/|package\.json$|frontsmith\.config\.json$|LICENSE(?:\.ru\.md)?$|THIRD_PARTY_NOTICES\.md$|AGENTS\.md$)/;
for (const file of tracked.filter((f) => allowed.test(f))) await copy(file);
for (const relative of [
  "packages/workspace-ui/src/schema.js",
  "office/server.mjs",
  "office/public/panel.css",
  "office/public/dist/panel.js",
  "office/public/dist/workspace.css",
  "desktop/launch.mjs",
])
  await copy(relative);
for (const file of await readdir(path.join(root, "office", "panel")))
  if (/\.mjs$/.test(file)) await copy("office/panel/" + file);
const lock = JSON.parse(await readFile("package-lock.json", "utf8"));
for (const [dir, pkg] of Object.entries(lock.packages)) {
  if (!dir || pkg.dev || (pkg.os && !pkg.os.includes("win32")) || (pkg.cpu && !pkg.cpu.includes("x64")))
    continue;
  try {
    await access(path.join(root, dir, "package.json"));
  } catch {
    if (pkg.optional) continue;
    throw Error("Установите " + dir);
  }
  await cp(path.join(root, dir), path.join(staging, dir), {
    recursive: true,
    filter: (source) => path.basename(source) !== "node_modules",
  });
}
if (process.version !== "v24.22.1")
  throw Error("Для этой версии дистрибутива требуется Node.js 24.22.1 x64.");
for (const name of await readdir("desktop/licenses"))
  await copy("desktop/licenses/" + name, "licenses/" + name);
for (const [name, dir] of [
  ["A2UI", "@a2ui/lit"],
  ["Lit", "lit"],
  ["Zod", "zod"],
])
  await copy("node_modules/" + dir + "/LICENSE", "licenses/" + name + "-LICENSE.txt");
await copyFile(process.execPath, path.join(staging, "node.exe"));
const codexRoot = path.join(
  root,
  "node_modules",
  "@openai",
  "codex-win32-x64",
  "vendor",
  "x86_64-pc-windows-msvc",
  "bin",
);
await cp(codexRoot, path.join(staging, "bin"), { recursive: true });
await rm(payload, { recursive: true, force: true });
await rename(staging, payload);
if (!process.argv.includes("--stage-only")) {
  const cli = path.join(root, "node_modules", "@tauri-apps", "cli", "tauri.js");
  const temporary = path.join(tauri, "target", "bundle-tmp");
  await mkdir(temporary, { recursive: true });
  const child = spawn(process.execPath, [cli, "build", "--bundles", "nsis"], {
    cwd: path.dirname(tauri),
    env: { ...process.env, TEMP: temporary, TMP: temporary },
    stdio: "inherit",
    windowsHide: true,
  });
  process.exitCode = await new Promise((ok, no) => {
    child.once("error", no);
    child.once("exit", (code) => ok(code ?? 1));
  });
}
