/** Voice "Ask the match": Web Speech API recognition in, speech synthesis out. */
const Recognition = typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null;

export const voiceInputSupported = () => Boolean(Recognition);
export const voiceOutputSupported = () => typeof window !== 'undefined' && 'speechSynthesis' in window;

export function listen({ onResult, onInterim, onEnd, onError, lang = 'en-IN' }) {
  const rec = new Recognition();
  rec.lang = lang;
  rec.interimResults = true;
  rec.maxAlternatives = 1;
  rec.onresult = (e) => {
    let finalText = '';
    let interim = '';
    for (const r of e.results) {
      if (r.isFinal) finalText += r[0].transcript;
      else interim += r[0].transcript;
    }
    if (interim) onInterim?.(interim);
    if (finalText) onResult?.(finalText.trim());
  };
  rec.onerror = (e) => onError?.(e.error === 'not-allowed' ? 'Microphone access was blocked.' : e.error === 'no-speech' ? "I didn't catch that. Try again." : 'Voice input failed.');
  rec.onend = () => onEnd?.();
  rec.start();
  return () => rec.abort();
}

export function speak(text) {
  if (!voiceOutputSupported()) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'en-IN';
  u.rate = 1.05;
  window.speechSynthesis.speak(u);
}
