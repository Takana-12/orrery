// Instructions Orrery accepted but has not handed to the agent yet: held until its turn ends, or waiting for a free slot.
// They live in memory; what is written down here is so that, if Orrery ends before they go, the next start says which
// ones were never sent. They are not sent by themselves then: the human decides, knowing what the work looks like now.
import type { Journal } from './journal.ts';
import type { Runtime } from './runtime.ts';

export class Held {
  private readonly rt: Runtime;
  private readonly redact: (text: string) => string;

  constructor(rt: Runtime, redact: (text: string) => string) {
    this.rt = rt;
    this.redact = redact;
  }

  set(sessionId: string, text: string | null): void {
    if (!this.rt.closing) this.rt.store.setHeld(sessionId, text === null ? null : this.redact(text));
  }

  /** At start: say, in each work's own record, what was accepted and never sent. */
  reportLost(journal: Journal): void {
    for (const { sessionId, text } of this.rt.store.readHeld()) {
      if (this.rt.core.state.sessions.has(sessionId)) journal.write(sessionId, 'system', `Orreryが終了したため、次の指示はエージェントに届いていません。必要ならもう一度送ってください。\n\n${text}`);
      this.rt.store.setHeld(sessionId, null);
    }
  }
}
