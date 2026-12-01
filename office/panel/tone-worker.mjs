// The only inputs to this offline process are a verified local release and PCM on stdin.
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import path from "node:path";

const root = process.argv[2];
const require = createRequire(path.join(root, "runtime.cjs"));
const ort = require("onnxruntime-node");
const vocab = JSON.parse(await readFile(path.join(root, "vocab.json"), "utf8"));
const labels = Object.fromEntries(Object.entries(vocab).map(([label, index]) => [index, label]));
const session = await ort.InferenceSession.create(path.join(root, "model.onnx"), {
  executionProviders: ["cpu"],
  intraOpNumThreads: 2,
  interOpNumThreads: 1,
});
const parts = [];
for await (const part of process.stdin) parts.push(part);
const pcm = Buffer.concat(parts);
let state = new ort.Tensor("float16", new Uint16Array(219729), [1, 219729]);
let previous = -1;
const words = [];
// Upstream consumes 300 ms of signed 8 kHz audio per call. Flush the final delayed frames with silence.
for (let offset = 0; offset < pcm.length / 2 + 4800; offset += 2400) {
  const block = new Int32Array(2400);
  for (let i = 0; i < block.length && (offset + i) * 2 < pcm.length; i++)
    block[i] = pcm.readInt16LE((offset + i) * 2);
  const output = await session.run({ signal: new ort.Tensor("int32", block, [1, 2400, 1]), state });
  const scores = output[session.outputNames[0]];
  state = output[session.outputNames[1]];
  const width = scores.dims.at(-1);
  // Float16 outputs are exposed as raw half-floats on some supported Node versions.
  const bits =
    scores.type === "float16"
      ? new Uint16Array(scores.data.buffer, scores.data.byteOffset, scores.data.length)
      : null;
  const value = (i) => (bits ? (bits[i] & 0x8000 ? -(bits[i] & 0x7fff) : bits[i]) : scores.data[i]);
  for (let frame = 0; frame < scores.data.length; frame += width) {
    let best = 0;
    for (let i = 1; i < width; i++) if (value(frame + i) > value(frame + best)) best = i;
    if (best !== previous && best !== vocab["[PAD]"]) words.push(best === vocab["|"] ? " " : labels[best]);
    previous = best;
  }
}
process.stdout.write(words.join("").trim());
await session.release();
