// The shipped provider exercises the editable-draft lifecycle without retaining audio.
export const testDictationProvider = Object.freeze({
  label: "Тестовая расшифровка",
  needsAudio: false,
  async transcribe() {
    return "Тестовая расшифровка для проверки черновика.";
  },
});
