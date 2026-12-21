// Vector maths for topics. Pure, unit-tested. Embeddings arrive unit length,
// so cosine similarity is a dot product.

export type Vec = number[];

export function dot(a: Vec, b: Vec): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

export function unit(v: Vec): Vec {
  const n = Math.sqrt(dot(v, v)) || 1;
  return v.map(x => x / n);
}

/** Mean direction of several unit vectors. */
export function centroidOf(vs: Vec[]): Vec {
  const out = new Array<number>(vs[0]!.length).fill(0);
  for (const v of vs) for (let i = 0; i < v.length; i++) out[i]! += v[i]!;
  return unit(out);
}

/** Moves a centroid built from n vectors to take in one more. */
export function addToCentroid(c: Vec, n: number, v: Vec): Vec {
  return unit(c.map((x, i) => x * n + v[i]!));
}

export type TopicVec = { id: string; centroid: Vec };

/** The nearest topic at or above `min`, else null. */
export function nearest(v: Vec, topics: TopicVec[], min: number): { id: string; score: number } | null {
  let best: { id: string; score: number } | null = null;
  for (const t of topics) {
    const s = dot(v, t.centroid);
    if (s >= min && (!best || s > best.score)) best = { id: t.id, score: s };
  }
  return best;
}

export type Cluster = { members: number[]; centroid: Vec };

/**
 * Groups vectors that sit together: each joins the closest cluster within
 * `threshold` or starts its own, then everyone is placed again against the
 * final centroids (a second pass undoes order effects). Clusters smaller than
 * `minSize` are dropped: too few to call a topic. Largest first.
 */
export function greedyClusters(vs: Vec[], threshold: number, minSize: number): Cluster[] {
  let clusters: Array<{ sum: Vec; c: Vec; members: number[] }> = [];
  for (let i = 0; i < vs.length; i++) {
    const v = vs[i]!;
    let best = -1, bestS = threshold;
    for (let k = 0; k < clusters.length; k++) {
      const s = dot(v, clusters[k]!.c);
      if (s >= bestS) { best = k; bestS = s; }
    }
    if (best < 0) clusters.push({ sum: [...v], c: v, members: [i] });
    else {
      const cl = clusters[best]!;
      for (let d = 0; d < v.length; d++) cl.sum[d]! += v[d]!;
      cl.c = unit(cl.sum);
      cl.members.push(i);
    }
  }
  const finals = clusters.filter(c => c.members.length >= Math.max(2, Math.floor(minSize / 2))).map(c => c.c);
  const regrouped = finals.map(() => [] as number[]);
  vs.forEach((v, i) => {
    const hit = nearest(v, finals.map((c, k) => ({ id: String(k), centroid: c })), threshold);
    if (hit) regrouped[Number(hit.id)]!.push(i);
  });
  return regrouped
    .map(members => ({ members, centroid: members.length ? centroidOf(members.map(i => vs[i]!)) : [] }))
    .filter(c => c.members.length >= minSize)
    .sort((a, b) => b.members.length - a.members.length);
}

/** Sentiment for display: the model's, else the star rating mapped to -1..1. */
export function ratingSentiment(rating: number | null): number | null {
  return rating == null ? null : (rating - 3) / 2;
}
