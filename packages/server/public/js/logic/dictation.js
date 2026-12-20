// Dictation: what is said goes straight into a text box, while it is said. The microphone chip of a box starts it;
// the words appear where the cursor was, a fraction of a second behind the voice, and are the box's own text from
// then on (sent, kept and corrected like anything typed). Nothing is planned and no AI reads them: this is the
// keyboard's work done by voice. (Holding Space is the other way to speak: the voice layer, where what was said
// becomes work with its workspace and AI chosen for it. See voice.js.)
//
// One box at a time. The box is reached through a `sink`, so this file knows nothing of the page:
//   sink.read()               -> { value, start, end }   the box's text and its selection
//   sink.write(value, caret)                              put the text and the cursor
//   sink.alive()              -> boolean                  the box is still on screen
//   sink.state(on, live, settling)                        what the chip shows: listening or not; `live` once it hears;
//                                                         `settling` while better words for what was said are awaited
// The box is only ever written to while it still holds what was written last: the moment the human types into it,
// sends it or leaves, the dictation is over and the words stay as they are.
import { api, upload } from './api.js';
import { store } from './store.js';
import { micProblem } from './voice-capture.js';
import { closeFeed, newRecordingId, openFeed, pumpFeed, voiceHooks, voiceIo } from './voice.js';

/** The server reads at most five minutes; stop a little before. */
const MAX_SECONDS = 290;

/** The dictation going on: { key, sink, id, mic, feed, before, after, wrote, limit, over }, or null. */
let now = null;
/** The one that ended last: its last words may still be on their way to its box. */
let ending = null;

/** Which box is being dictated into ('' = none). */
export const dictationKey = () => now?.key ?? '';
/** How loud the microphone is right now, 0..1. */
export const dictationLevel = () => now?.mic?.level() ?? 0;

/**
 * What was said, placed between what stood before the cursor and what stood after it. Words said after text that
 * does not end in a space or a Japanese character get a space first ("fix" + "the tests").
 */
export function placeWords(before, words, after) {
  const gap = (a, b) => (a && b && /[A-Za-z0-9.,!?)]$/.test(a) && /^[A-Za-z0-9(]/.test(b) ? ' ' : '');
  const head = before + gap(before, words) + words;
  return { value: head + gap(words, after) + after, caret: head.length };
}

/** Put the words so far into run `d`'s box, unless the box is no longer as this left it. True: written. */
function show(d, words) {
  // A newer dictation has the microphone: words that come this late would write over what it is writing.
  if (d.over || !d.sink.alive()) return false;
  if (d.sink.read().value !== d.wrote) return false;
  const { value, caret } = placeWords(d.before, words, d.after);
  if (value !== d.wrote) {
    d.wrote = value;
    d.sink.write(value, caret);
  }
  return true;
}

/** Start dictating into box `key`, or stop if that is the box being dictated into. */
export function toggleDictation(key, sink) {
  if (now?.key === key) return endDictation();
  beginDictation(key, sink);
}

export function beginDictation(key, sink) {
  if (store.voice.phase !== 'off' || store.shuttingDown) return;
  endDictation();
  if (ending) {
    ending.over = true;
    ending.sink.state(false, false, false);
    ending = null;
  }
  const d = { key, sink, id: newRecordingId(), mic: null, feed: null, before: '', after: '', wrote: '', limit: null, over: false };
  now = d;
  sink.state(true, false, false);
  // The first time, the recogniser's model is still to be fetched: no words can show until it is here. Said at once,
  // so a box that stays empty is not a mystery.
  const model = store.state?.voice?.waiting ?? store.state?.voice?.model;
  if (model && model.state !== 'ready') store.notice('音声認識モデルを準備しています（初回のみ）。終わると、話した言葉が入力欄に入ります', 'info');
  // Wake the recogniser while the microphone opens (its model is fetched the first time).
  void api('/api/voice/prepare', { id: d.id, dictate: true });
  voiceIo.openMic().then((m) => {
    if (now !== d || !sink.alive()) return void m.cancel();
    d.mic = m;
    // Where the words go is where the cursor is when the microphone starts to hear. Text that is selected stays: it
    // is not typed over by a voice (it could not be brought back), the words go after it.
    const at = sink.read();
    d.before = at.value.slice(0, at.end);
    d.after = at.value.slice(at.end);
    d.wrote = at.value;
    d.feed = openFeed(d.id, m, (words) => {
      // The human took the box back (typed, sent, cleared): the words stay as they are and the microphone closes.
      if (now === d && !show(d, words)) endDictation();
    });
    d.limit = setTimeout(() => { if (now === d) endDictation(); }, MAX_SECONDS * 1000);
    d.limit.unref?.();
    sink.state(true, true, false);
  }, (e) => {
    if (now !== d) return;
    now = null;
    sink.state(false, false, false);
    store.notice(micProblem(e));
  });
}

/**
 * Stop dictating. The chip goes back at once; the last words (and, where a slower recogniser is chosen, its better
 * reading of all of them) still arrive in the box if nothing else has touched it meanwhile.
 */
export function endDictation() {
  const d = now;
  if (!d) return;
  now = null;
  clearTimeout(d.limit);
  d.sink.state(false, false, false);
  const m = d.mic;
  if (!m) return; // the microphone had not opened yet: beginDictation closes it when it does
  closeFeed(d.feed);
  const rec = m.stop();
  ending = d;
  const untouched = () => d.sink.alive() && d.sink.read().value === placeWords(d.before, '', d.after).value;
  void (async () => {
    let heard = d.feed?.ok ? await pumpFeed(d.feed, true) : null;
    // The pieces did not get through: the whole recording is sent, as it always can be.
    if (heard?.status !== 200) heard = await upload('/api/voice/transcribe', rec.pcm);
    if (heard.status !== 200) {
      // Words already in the box are not lost; only if there are none is there something to say.
      if (!d.over && untouched()) store.notice(heard.status === 0 ? 'Orreryに接続できません' : heard.body.error || '聞き取れませんでした');
      return;
    }
    const text = String(heard.body.text ?? '').trim();
    // Nothing was heard at all (a muted microphone, not a word said): said, as the voice layer says it.
    if (!text && !d.over && untouched()) store.notice('聞き取れませんでした');
    if (!show(d, text) || !heard.body.pending) return;
    // The recogniser chosen in settings is still writing it out: the chip shows that more is to come.
    d.sink.state(false, false, true);
    const better = await api('/api/voice/settled', { id: d.id });
    if (better.status === 200) show(d, String(better.body.text ?? '').trim());
    if (!d.over) d.sink.state(false, false, false);
  })().finally(() => { if (ending === d) ending = null; });
}

// The voice layer and dictation never listen at the same time.
voiceHooks.begin = endDictation;
