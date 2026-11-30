import { build } from "esbuild";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("./", import.meta.url));
const port = Number(process.env.EXAMPLE_PORT ?? 4188);
const bundled = await build({
  absWorkingDir: root,
  entryPoints: ["example.js"],
  bundle: true,
  format: "esm",
  write: false,
  target: "chrome115",
});
const css = await readFile(new URL("./workspace.css", import.meta.url));
const server = createServer((req, res) => {
  switch (req.url) {
    case "/":
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.end(
        '<!doctype html><html lang="ru"><meta charset="utf-8"><title>Пример рабочего пространства</title><link rel="stylesheet" href="/workspace.css"><body><button id="layout-toggle">Компоновка</button><dialog></dialog><a2ui-surface id="workspace"></a2ui-surface><script src="/example.js" type="module"></script></body></html>',
      );
    case "/workspace.css":
      res.setHeader("Content-Type", "text/css");
      return res.end(css);
    case "/example.js":
      res.setHeader("Content-Type", "text/javascript");
      return res.end(bundled.outputFiles[0].contents);
    default:
      res.writeHead(404).end();
  }
}).listen(port, "127.0.0.1", () => console.log("http://127.0.0.1:" + server.address().port));
