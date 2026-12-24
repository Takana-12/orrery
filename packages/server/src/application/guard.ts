// Which work was steered from the phone while 厳格モード was on: what its agent does is asked about, one request at a time
// (core/guard.ts judges; the provider adapter enforces). It is remembered across restarts, and only the human at the PC
// turns it off.
import type { GuardLevel } from '#core';
import type { Runtime } from './runtime.ts';

export class Guard {
  private readonly on: Map<string, GuardLevel>;
  private readonly rt: Runtime;

  constructor(rt: Runtime) {
    this.rt = rt;
    this.on = new Map(rt.store.readGuarded().map((g) => [g.id, g.level]));
  }

  levelOf(sessionId: string): GuardLevel | null {
    return this.on.get(sessionId) ?? null;
  }

  /** True when it changed. Written down first: a crash in between leaves the work guarded. */
  set(sessionId: string, level: GuardLevel | null): boolean {
    if (this.levelOf(sessionId) === level) return false;
    this.rt.store.setGuarded(sessionId, level);
    if (level) this.on.set(sessionId, level);
    else this.on.delete(sessionId);
    this.rt.notify();
    return true;
  }
}
