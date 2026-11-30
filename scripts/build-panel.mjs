import { build } from "esbuild";
import { mkdir, copyFile } from "node:fs/promises";
await mkdir("office/public/dist", { recursive: true });
await copyFile("packages/workspace-ui/workspace.css", "office/public/dist/workspace.css");
await build({
  entryPoints: { panel: "office/panel/client.js" },
  bundle: true,
  format: "esm",
  outdir: "office/public/dist",
  minify: true,
  legalComments: "eof",
  target: "chrome115",
});
