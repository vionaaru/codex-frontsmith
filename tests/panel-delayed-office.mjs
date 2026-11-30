// A fresh local office process for each half of the browser persistence check.
import { fork } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export async function startDelayedOffice(root, port) {
  const child = fork(fileURLToPath(import.meta.url), ["serve", String(port)], {
    env: {
      ...process.env,
      FRONTSMITH_BUSINESS_ROOT: path.join(root, "business"),
      FRONTSMITH_DATA_ROOT: path.join(root, "data"),
      FRONTSMITH_CODEX_HOST_ROOT: path.join(root, "host"),
    },
    stdio: ["ignore", "ignore", "inherit", "ipc"],
    windowsHide: true,
  });
  const turns = [];
  const exited = once(child, "exit");
  child.on("message", (m) => {
    if (m.kind === "turn") turns.push(m.text);
  });
  try {
    const message = await Promise.race([
      once(child, "message"),
      exited.then(([code]) => {
        throw Error("Офис проверки завершился при запуске: " + code);
      }),
    ]);
    if (message[0].kind !== "ready") throw Error("Офис не подтвердил запуск");
    return {
      pid: child.pid,
      url: "http://127.0.0.1:" + port,
      turns,
      release: () => child.send("release"),
      async stop() {
        if (child.connected) child.send("stop");
        await exited;
      },
    };
  } catch (e) {
    child.kill();
    throw e;
  }
}

if (process.argv[2] === "serve") {
  const { createOfficeServer } = await import("../office/server.mjs");
  const { openOfficeDb, migrate } = await import("../office/lib/db.mjs");
  const { importCatalog, syncBusinessProjection } = await import("../office/lib/import.mjs");
  const profileFile = path.join(process.env.FRONTSMITH_BUSINESS_ROOT, "business.json");
  if (!existsSync(profileFile)) {
    await mkdir(path.dirname(profileFile), { recursive: true });
    const profile = JSON.parse(
      await readFile(new URL("../blueprints/generic-service/business.example.json", import.meta.url), "utf8"),
    );
    profile.businessName = "Мастерская проверки диктовки";
    profile.services = [
      { id: "visit", name: "Выезд", priceFrom: 500, durationMinutes: 30, description: "По договорённости" },
    ];
    await writeFile(profileFile, JSON.stringify(profile));
    const db = openOfficeDb();
    try {
      migrate(db);
      syncBusinessProjection(db, profile);
      importCatalog(db, profile);
    } finally {
      db.close();
    }
  }
  let release;
  const host = {
    async openConversation() {
      return { conversationId: "test-turn", privacySessionId: "test-session" };
    },
    async send(_id, text) {
      const inB = text === "Контрольная заметка компании";
      const wait = inB ? null : new Promise((ok) => (release = ok));
      process.send({ kind: "turn", text });
      if (wait) await wait;
      const response = JSON.stringify(
        inB
          ? { text: "Заметка компании сохранена" }
          : {
              text: "Подготовил изменение условий выезда на пятницу.",
              operation: "service.description",
              arguments: { code: "visit", description: "Выезд в пятницу" },
            },
      );
      return { text: response, modelText: response };
    },
  };
  const port = Number(process.argv[3]);
  const office = createOfficeServer({
    port,
    connectProvider: async () => ({ provider: null, stop: async () => {} }),
    panelOptions: { ai: () => ({ host, privacy: { prepare: async ({ text }) => ({ text }) } }) },
  });
  process.on("message", async (command) => {
    if (command === "release") {
      release?.();
      release = null;
    }
    if (command === "stop") {
      release?.();
      await office.close();
      process.disconnect();
    }
  });
  office.server.listen(port, "127.0.0.1", () => process.send({ kind: "ready" }));
}
