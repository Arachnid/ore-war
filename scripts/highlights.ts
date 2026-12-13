// Find the fights in a replay: clusters of shots and deaths close together in space and time.
// usage: npx tsx scripts/highlights.ts <replay> [count=6]      prints one JSON object per line, best first
import { readFileSync } from 'node:fs';
import { parseReplay } from '../src/replay/reader';

const r = parseReplay(readFileSync(process.argv[2]));
const count = Number(process.argv[3] ?? 6);
const F = r.header.factions;
interface Cluster { from: number; to: number; sx: number; sy: number; n: number; minX: number; maxX: number; minY: number; maxY: number; score: number; kills: number[]; baseDamage: number[]; shooters: Set<number>; eliminated: number[] }
const clusters: Cluster[] = [];
const open: Cluster[] = [];
const add = (t: number, x: number, y: number, weight: number, note: (c: Cluster) => void) => {
  let c = open.find((k) => t - k.to <= 60 && Math.abs(k.sx / k.n - x) <= 9 && Math.abs(k.sy / k.n - y) <= 9);
  if (!c) { c = { from: t, to: t, sx: 0, sy: 0, n: 0, minX: x, maxX: x, minY: y, maxY: y, score: 0, kills: F.map(() => 0), baseDamage: F.map(() => 0), shooters: new Set(), eliminated: [] }; open.push(c); clusters.push(c); }
  c.to = t; c.sx += x; c.sy += y; c.n++; c.score += weight;
  c.minX = Math.min(c.minX, x); c.maxX = Math.max(c.maxX, x); c.minY = Math.min(c.minY, y); c.maxY = Math.max(c.maxY, y);
  note(c);
};
for (const t of r.ticks) {
  const at = new Map(t.units.map((u) => [u[0], u]));
  for (const s of t.shots) {
    const a = at.get(s[0]), b = at.get(s[1]);
    if (!a || !b) continue;
    add(t.t, b[3], b[4], s[2] * (b[1] === 1 ? 2 : 1), (c) => { c.shooters.add(a[2]); if (b[1] === 1) c.baseDamage[b[2]] += s[2]; });
  }
  for (const e of t.ev) {
    if (e.type === 'died' && e.x !== undefined) add(t.t, e.x, e.y!, 15, (c) => { c.kills[e.faction!]++; });
    if (e.type === 'eliminated') { const b = [...at.values()].find((u) => u[0] === e.id); const site = r.header.map.sites[F[e.faction!].site]; add(t.t, b?.[3] ?? site.x, b?.[4] ?? site.y, 2000, (c) => { c.eliminated.push(e.faction!); }); }
  }
  for (let i = open.length - 1; i >= 0; i--) if (t.t - open[i].to > 60) open.splice(i, 1);
}
for (const c of clusters.sort((a, b) => b.score - a.score).slice(0, count)) {
  const extent = Math.max(c.maxX - c.minX, c.maxY - c.minY);
  const parts = [
    ...c.eliminated.map((f) => `${F[f].name}'s base is destroyed`),
    ...c.baseDamage.map((d, f) => (d ? `${F[f].name}'s base takes ${d}` : '')),
    ...c.kills.map((k, f) => (k ? `${F[f].name} loses ${k}` : '')),
  ].filter(Boolean);
  console.log(JSON.stringify({
    from: Math.max(0, c.from - 25), to: Math.min(r.ticks.length - 1, c.to + 25),
    x: Math.round((c.minX + c.maxX) / 2), y: Math.round((c.minY + c.maxY) / 2), zoom: extent <= 7 ? 2.4 : extent <= 12 ? 1.8 : 1.4,
    score: c.score, shooters: [...c.shooters].map((f) => F[f].name), what: parts.join('; '),
  }));
}
