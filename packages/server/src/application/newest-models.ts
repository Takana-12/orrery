// Which of the models an agent lists are the newest of their family. The one place that decides it: the pickers on the PC
// and on the phone, and こだわり診断, all go by this.
import type { ModelChoice } from '#core';

const NUMBER = /\d+(?:\.\d+)*/;
type Named = { id: string; label: string };

/** "GPT-6.3-Astra" and "GPT-6.2 Astra" are one family; "Opus 5.5" and "Opus 5.5 (1M context)" are two. */
const familyOf = (m: Named): string => (m.label || m.id).replace(NUMBER, '').replace(/[\s_-]+/g, ' ').trim().toLowerCase();
/** A name without a number means whichever is the newest. */
const versionOf = (m: Named): number[] => NUMBER.exec(m.label || m.id)?.[0].split('.').map(Number) ?? [Infinity];

function isLater(a: number[], b: number[]): boolean {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const [x, y] = [a[i] ?? 0, b[i] ?? 0];
    if (x !== y) return x > y;
  }
  return false;
}

function newestByFamily<T extends Named>(list: T[]): Map<string, T> {
  const best = new Map<string, T>();
  for (const m of list) {
    const had = best.get(familyOf(m));
    if (!had || isLater(versionOf(m), versionOf(had))) best.set(familyOf(m), m);
  }
  return best;
}

/** Of models named by family and version (GPT-6.3-Astra, GPT-6.2-Astra, GPT-6 Luna), only the newest of each family. */
export function newestOfEach<T extends Named>(list: T[]): T[] {
  const newest = new Set(newestByFamily(list).values());
  return list.filter((m) => newest.has(m));
}

/** The whole list (work begun with an older model still needs it), each older one naming what replaced it. */
export function withNewer(list: ModelChoice[]): (ModelChoice & { newer?: string })[] {
  const best = newestByFamily(list);
  return list.map((m) => {
    const newest = best.get(familyOf(m))!;
    return newest === m ? m : { ...m, newer: newest.id };
  });
}
