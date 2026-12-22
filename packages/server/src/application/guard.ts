// Which work was steered from the phone, and how much of what its agent does is therefore asked about, one request at a
// time (the two levels: core/guard.ts, which judges; the provider adapter enforces). It is remembered across restarts,
// and only the human at the PC turns it off.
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

  /** An instruction came from the phone: at least this level from now on, never less than it already has. True when it changed. */
  raise(sessionId: string, level: GuardLevel): boolean {
    const now = this.levelOf(sessionId);
    return now !== 'strict' && now !== level && this.set(sessionId, level);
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
