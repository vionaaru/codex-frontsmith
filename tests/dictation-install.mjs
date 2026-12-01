import assert from "node:assert/strict";
import { mkdtemp, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { createLocalDictation } from "../office/panel/local-dictation.mjs";
import { followDraftEdit, insertSpeech } from "../packages/workspace-ui/src/dictation.js";

const tmp = await mkdtemp(path.join(os.tmpdir(), "frontsmith-dictation-install-"));
process.env.FRONTSMITH_DATA_ROOT = tmp;
const anchor = { start: 3, end: 8 };
followDraftEdit(anchor, "до теста тут", "Х до теста тут");
assert.equal(insertSpeech("Х до теста тут", anchor.start, anchor.end, "речь").text, "Х до речь тут");
if (process.platform === "win32" && process.arch === "x64") {
  const module = createLocalDictation();
  assert.equal(module.status().phase, "missing");
  assert.deepEqual(await readdir(tmp), []);
  let mode = "network",
    calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    calls++;
    if (mode === "network") return new Response(null, { status: 503 });
    // Correct length, wrong digest. No network or model is needed for this test.
    let remaining = 144193371;
    const zeros = new Uint8Array(1024 * 1024);
    return new Response(
      new ReadableStream({
        pull(controller) {
          if (!remaining) return controller.close();
          const chunk = zeros.subarray(0, Math.min(remaining, zeros.length));
          remaining -= chunk.length;
          controller.enqueue(chunk);
        },
      }),
    );
  };
  try {
    for (mode of ["network", "digest"]) {
      assert.equal(module.start().phase, "installing");
      assert.equal(module.start().phase, "installing");
      const deadline = Date.now() + 20000;
      while (module.status().phase === "installing" && Date.now() < deadline) await pause(25);
      assert.equal(module.status().phase, "error");
      assert.match(module.status().message, mode === "network" ? /HTTP 503/ : /контрольная сумма/);
      assert.deepEqual(await readdir(path.join(tmp, "modules", "dictation")), []);
      await assert.rejects(module.transcribe(Buffer.alloc(2), new AbortController().signal), /Подключите/);
    }
    assert.equal(calls, 2);
  } finally {
    module.close();
    globalThis.fetch = original;
  }
}
console.log("PASS диктовка: отсутствие автозагрузки, ошибка и повтор, SHA-256, очистка и позиция курсора");
