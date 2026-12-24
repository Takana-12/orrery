// The rows of "送ったメッセージ": the record's messages plus those sent from here that it does not have yet.

/** Newest first. `messages`: from the record, oldest first; `outbox`: provisional copies (store.outbox). */
export function sentRows(messages, outbox) {
  // The record may be read before its provisional copy is dropped: one message is never shown twice.
  const left = [...messages];
  const waiting = outbox.filter((o) => {
    const at = left.findIndex((m) => m.at >= o.at && m.text.trim() === o.text.trim());
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
  return [
    ...messages.map((m) => ({ key: `r${m.seq}`, seq: m.seq, at: m.at, text: m.text })),
    ...waiting.map((o) => ({ key: `o${o.id}`, seq: null, at: o.at, text: o.text })),
  ].reverse();
}
