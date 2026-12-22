// What past requests in each workspace were like, to say where a new one that names no place may belong. Counting only
// (which pairs and triples of letters each workspace's requests are made of): no AI, a few milliseconds. The answer is
// an order to offer workspaces in, never a decision.

/** The letter pairs and triples of a request, each once; links and attachment notes say nothing about where. */
function pieces(text: string): Set<string> {
  const t = text.normalize('NFKC').toLowerCase().replace(/添付ファイル（次のパスにあります[\s\S]*$/, '').replace(/https?:\S+/g, ' ').replace(/[\s\p{P}\p{S}]+/gu, ' ').slice(0, 1200);
  const out = new Set<string>();
  for (const w of t.split(' ')) for (const n of [2, 3]) for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n));
  return out;
}

export class PlaceHistory {
  private readonly by = new Map<string, { requests: number; seen: Map<string, number> }>();
  private readonly everywhere = new Map<string, number>();
  private total = 0;
  private last: { projectId: string; at: number } | null = null;

  add(projectId: string, text: string, at: number): void {
    let b = this.by.get(projectId);
    if (!b) this.by.set(projectId, (b = { requests: 0, seen: new Map() }));
    b.requests++;
    this.total++;
    for (const g of pieces(text)) {
      b.seen.set(g, (b.seen.get(g) ?? 0) + 1);
      this.everywhere.set(g, (this.everywhere.get(g) ?? 0) + 1);
    }
    if (!this.last || at >= this.last.at) this.last = { projectId, at };
  }

  /** The workspaces, likeliest first. `mentioned`: those whose name appears in the text. The one used last counts a little, less with every hour. */
  rank(text: string, projectIds: string[], now: number, mentioned: string[] = []): string[] {
    const known = [...pieces(text)].filter((g) => this.everywhere.has(g));
    const raw = projectIds.map((id) => {
      const b = this.by.get(id);
      const n = b?.requests ?? 0;
      let fit = Math.log((n + 1) / (this.total + projectIds.length));
      for (const g of known) fit += Math.log(((b?.seen.get(g) ?? 0) + (0.3 * this.everywhere.get(g)!) / Math.max(1, this.total)) / (n + 0.3));
      return { id, fit };
    });
    const best = Math.max(...raw.map((r) => r.fit));
    const soft = Math.max(6, known.length / 6);
    const shares = raw.map((r) => Math.exp((r.fit - best) / soft));
    const sum = shares.reduce((a, b) => a + b, 0) || 1;
    return raw
      .map((r, i) => ({ id: r.id, score: (1.5 * shares[i]!) / sum + (mentioned.includes(r.id) ? 1.5 : 0) + (this.last?.projectId === r.id ? 0.4 * Math.exp(-Math.max(0, now - this.last.at) / 3_600_000) : 0) }))
      .sort((a, b) => b.score - a.score)
      .map((r) => r.id);
  }
}
