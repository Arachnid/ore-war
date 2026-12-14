// Which units' name tags to draw when they would overlap on the screen: tags are taken nearest-first, and one that
// would cover a tag already taken is left out, so "Fighter Victor" never runs into "Fighter Uniform".

export interface Tag {
  /** Centre of the tag's top edge, and its size, in screen pixels. */
  x: number; y: number; w: number; h: number;
  /** How far from what the viewer is looking at: lower is kept first. The selected unit's is -Infinity. */
  rank: number;
}

/** The tags to draw, as indices into `tags`, in the order taken. `gap`: room left round each tag, in pixels. */
export function placeTags(tags: readonly Tag[], gap = 2): number[] {
  const order = tags.map((_, i) => i).sort((a, b) => tags[a].rank - tags[b].rank || a - b), kept: number[] = [];
  for (const i of order) {
    const t = tags[i];
    const clash = kept.some((j) => {
      const o = tags[j];
      return Math.abs(t.x - o.x) * 2 < t.w + o.w + 2 * gap && t.y < o.y + o.h + gap && o.y < t.y + t.h + gap;
    });
    if (!clash) kept.push(i);
  }
  return kept;
}
