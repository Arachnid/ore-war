// A match with a team in it: a person and the agent they bring, playing from their own machine (src/harness/team.ts).
// Such a match is hidden while it is played, here and on the stand-in, because either team could watch the other
// (Nick, 2026-12-16). Nothing from Workers is used here.
export const teamMatch = (factions: readonly { adapter: string }[]): boolean => factions.some((f) => f.adapter === 'team');
