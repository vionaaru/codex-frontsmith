import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { createWriteStream, existsSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { assertDataRootOutsideRepo } from "../../scripts/lib/installation.mjs";

const run = promisify(execFile);
const revision = "106f3b0b32a9e107eb613312e4ebc61ff3d53926";
const release = "t-one-" + revision.slice(0, 7) + "-ort-1.23.2-v1";
const modelUrl = "https://huggingface.co/t-tech/T-one/resolve/" + revision + "/";
const artifacts = [
  [
    "model.onnx",
    modelUrl + "model.onnx",
    144193371,
    "sha256",
    "707e4a282d5036304a0b8603ad83945840c3075f53c49911ef88c19bcc5a7d52",
  ],
  [
    "vocab.json",
    modelUrl + "vocab.json",
    415,
    "sha256",
    "9b5c1255eb3d2e2bcd3021fd9edb606fef735c3a3fc9841e56f3014829ea25a6",
  ],
  [
    "native.tgz",
    "https://registry.npmjs.org/onnxruntime-node/-/onnxruntime-node-1.23.2.tgz",
    97134627,
    "sha512",
    "OBTsG0W8ddBVOeVVVychpVBS87A9YV5sa2hJ6lc025T97Le+J4v++PwSC4XFs1C62SWyNdof0Mh4KvnZgtt4aw==",
  ],
  [
    "common.tgz",
    "https://registry.npmjs.org/onnxruntime-common/-/onnxruntime-common-1.23.2.tgz",
    65554,
    "sha512",
    "5LFsC9Dukzp2WV6kNHYLNzp8sT6V02IubLCbzw2Xd6X5GOlr65gAX6xiJwyi2URJol/s71gaQLC5F2C25AAR2w==",
  ],
  [
    "msvc.whl",
    "https://files.pythonhosted.org/packages/ce/92/5a10262c2a489d5854f96d69e287923d6f720c4935dd26634deb7a5426e9/msvc_runtime-14.44.35112-cp311-cp311-win_amd64.whl",
    1921911,
    "sha256",
    "aba7fbe71897d25ed53fbb7f391e9f50289378a8a9ae218ba18530c663448391",
  ],
];
const bin = "bin/napi-v6/win32/x64";
const native = "node_modules/onnxruntime-node";
const common = "node_modules/onnxruntime-common";
const worker = fileURLToPath(new URL("./tone-worker.mjs", import.meta.url));
const problem = (message, status = 503) => Object.assign(new Error(message), { status });
export const maxPcmBytes = 120 * 8000 * 2;

async function download(dir, [name, url, size, algorithm, digest], signal, report) {
  const response = await fetch(url, { signal });
  if (!response.ok || !response.body)
    throw Error("Не удалось загрузить " + name + " (HTTP " + response.status + ").");
  const hash = createHash(algorithm);
  let length = 0,
    lastPercent = 0;
  const check = new Transform({
    transform(chunk, _, next) {
      length += chunk.length;
      if (length > size) return next(Error("Размер загрузки не совпадает: " + name));
      hash.update(chunk);
      const percent = Math.floor((10 * length) / size) * 10;
      if (percent >= lastPercent + 10) {
        lastPercent = percent;
        report(percent);
      }
      next(null, chunk);
    },
  });
  await pipeline(
    Readable.fromWeb(response.body),
    check,
    createWriteStream(path.join(dir, name), { flags: "wx" }),
    { signal },
  );
  if (length !== size || hash.digest(algorithm === "sha512" ? "base64" : "hex") !== digest)
    throw Error("Не совпала контрольная сумма или размер файла " + name + ".");
}

async function unpack(stage, signal) {
  const tar = path.join(process.env.SystemRoot, "System32", "tar.exe");
  const extract = async (archive, dir, strip, entries) => {
    await mkdir(dir, { recursive: true });
    await run(tar, ["-xf", archive, "-C", dir, "--strip-components", String(strip), ...entries], {
      windowsHide: true,
      signal,
    });
  };
  await extract(path.join(stage, "native.tgz"), path.join(stage, native), 1, [
    "package/package.json",
    "package/dist",
    "package/" + bin,
  ]);
  await extract(path.join(stage, "common.tgz"), path.join(stage, common), 1, [
    "package/package.json",
    "package/dist",
  ]);
  // Extract only the pinned app-local MSVC libraries. Python is not installed or invoked.
  await extract(path.join(stage, "msvc.whl"), path.join(stage, native, bin), 3, [
    "msvc_runtime-14.44.35112.data/data/Scripts/*.dll",
  ]);
  for (const name of ["native.tgz", "common.tgz", "msvc.whl"]) await rm(path.join(stage, name));
}

function recognize(dir, pcm, signal) {
  signal.throwIfAborted();
  // ORT 1.23's Node binding uses Uint16Array storage for float16 tensors.
  // Select that representation only in the inference process on newer V8 versions.
  const flags = typeof Float16Array === "function" ? ["--no-js-float16array"] : [];
  const task = run(process.execPath, [...flags, worker, dir], {
    windowsHide: true,
    signal,
    timeout: 120_000,
    maxBuffer: 64000,
    env: {
      SystemRoot: process.env.SystemRoot,
      PATH: path.join(dir, native, bin) + ";" + path.join(process.env.SystemRoot, "System32"),
    },
  });
  task.child.stdin.on("error", () => {});
  task.child.stdin.end(pcm);
  return task.then((result) => result.stdout.trim());
}

export function createLocalDictation(onChange = () => {}) {
  const parent = path.join(assertDataRootOutsideRepo(), "modules", "dictation");
  const dir = path.join(parent, release);
  let installing = null,
    failure = "",
    step = "",
    busy = false;
  const lifetime = new AbortController();
  const installed = () =>
    existsSync(path.join(dir, "ready.json")) &&
    statSync(path.join(dir, "model.onnx"), { throwIfNoEntry: false })?.size === artifacts[0][2] &&
    [
      "vocab.json",
      native + "/" + bin + "/onnxruntime.dll",
      native + "/" + bin + "/onnxruntime_binding.node",
      common + "/package.json",
    ].every((f) => existsSync(path.join(dir, f)));
  function status() {
    if (installing) return { phase: "installing", message: step };
    if (failure) return { phase: "error", message: failure };
    if (installed()) return { phase: "ready", message: "Русская диктовка T-one подключена" };
    return { phase: "missing", message: "Для русской диктовки потребуется загрузить около 243 МБ." };
  }
  async function prepare(signal) {
    await mkdir(parent, { recursive: true });
    const stage = await mkdtemp(path.join(parent, "install-"));
    try {
      for (const artifact of artifacts) {
        step = "Загружаю и проверяю " + artifact[0] + "…";
        onChange();
        await download(stage, artifact, signal, (percent) => {
          step = artifact[0] + " · " + percent + " %";
          onChange();
        });
      }
      step = "Устанавливаю и проверяю распознаватель…";
      onChange();
      try {
        await unpack(stage, signal);
      } catch {
        throw Error(
          "Не удалось распаковать библиотеки Windows. Проверьте комплект Frontsmith и свободное место.",
        );
      }
      try {
        await recognize(stage, Buffer.alloc(4800), signal);
      } catch {
        throw Error("Не удалось выполнить проверочное распознавание T-one на этом компьютере.");
      }
      await writeFile(path.join(stage, "ready.json"), JSON.stringify({ revision, runtime: "1.23.2" }));
      // A completed copy from another office can win the race to install this release.
      if (installed() && !failure) return;
      let replaced;
      if (existsSync(dir)) {
        replaced = path.join(parent, "replaced-" + randomUUID());
        await rename(dir, replaced);
      }
      try {
        await rename(stage, dir);
      } catch (e) {
        if (!installed()) {
          if (replaced && !existsSync(dir)) await rename(replaced, dir);
          throw e;
        }
      }
      if (replaced) await rm(replaced, { recursive: true, force: true }).catch(() => {});
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }
  return {
    status,
    start() {
      if (process.platform !== "win32" || process.arch !== "x64")
        throw problem("Модуль доступен в Windows x64.");
      if (installing || (!failure && installed())) return status();
      step = "Подготовка загрузки…";
      installing = prepare(AbortSignal.any([lifetime.signal, AbortSignal.timeout(900_000)]))
        .then(() => {
          failure = "";
        })
        .catch((e) => {
          failure = /^(Не удалось|Не совпала|Размер загрузки|Повреждён комплект)/.test(e.message)
            ? e.message
            : "Установка не завершена. Проверьте подключение к интернету, свободное место и доступ к каталогу данных, затем повторите.";
        })
        .finally(() => {
          installing = null;
          onChange();
        });
      return status();
    },
    async transcribe(pcm, signal) {
      if (status().phase !== "ready") throw problem("Подключите модуль диктовки в настройках.");
      if (busy) throw problem("Распознаватель занят. Повторите запись чуть позже.", 409);
      busy = true;
      try {
        return await recognize(dir, pcm, AbortSignal.any([signal, lifetime.signal]));
      } catch (e) {
        if (signal.aborted || lifetime.signal.aborted) throw problem("Диктовка отменена.", 409);
        failure = "Не удалось запустить T-one. Проверьте свободную память или повторите установку.";
        onChange();
        throw problem(failure);
      } finally {
        busy = false;
      }
    },
    async close() {
      lifetime.abort();
      await installing;
    },
  };
}
