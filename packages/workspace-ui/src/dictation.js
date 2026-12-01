// Decode and downmix the browser recording in memory. The office receives only mono PCM at 8 kHz.
export async function voicePcm(blob) {
  const decoder = new OfflineAudioContext(1, 1, 8000);
  const clip = await decoder.decodeAudioData(await blob.arrayBuffer());
  const length = Math.min(clip.length, 120 * 8000);
  const pcm = new DataView(new ArrayBuffer(length * 2));
  const channels = Array.from({ length: clip.numberOfChannels }, (_, i) => clip.getChannelData(i));
  for (let i = 0; i < length; i++) {
    let v = 0;
    for (const channel of channels) v += channel[i];
    pcm.setInt16(i * 2, Math.round(Math.max(-1, Math.min(1, v / channels.length)) * 32767), true);
  }
  return pcm.buffer;
}

// Track the insertion point across edits made while recognition is outstanding.
export function followDraftEdit(r, before, after) {
  let left = 0,
    right = 0;
  while (left < Math.min(before.length, after.length) && before[left] === after[left]) left++;
  while (
    right < Math.min(before.length, after.length) - left &&
    before.at(-1 - right) === after.at(-1 - right)
  )
    right++;
  const end = before.length - right;
  const shift = (point) =>
    point < left ? point : point >= end ? point + after.length - before.length : after.length - right;
  r.start = shift(r.start);
  r.end = shift(r.end);
}
export function insertSpeech(current, start, end, transcript) {
  const left = current.slice(0, start),
    right = current.slice(end);
  const word = transcript.trim();
  const inserted = (left && !/[\s(«—-]$/.test(left) ? " " : "") + word;
  const gap = right && !/^[\s.,!?;:)»—-]/.test(right) ? " " : "";
  return { text: left + inserted + gap + right, caret: left.length + inserted.length };
}
