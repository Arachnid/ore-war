// Looks for the example designs every faction starts with. Pale hulls, so the team colour does the telling apart:
// factions that keep the examples differ only by it.
import type { Livery, Look } from './types';

export const EXAMPLE_LIVERY: Livery = { primary: '#c4c9cf', accent: '#4a5560' };

export const EXAMPLE_LOOKS: Record<string, Look> = {
  // A dump truck: cab in front under a team-colour band, a deep bin of ore behind.
  miner: {
    colour: ['........', '....PPPP', '...PWWWW', '.D.PWWWW', '.DDPTTTT', '.D.PPPPP', '..SSSSSS', '..SDDDDD', '..SDOODD', '.DSDDOOD', '.DSDOODO', '.DSDDDOO', '..SDODDD', '..SSSSSS', '...T.GG.', '........'],
    height: ['00000000', '00003333', '00034444', '02034444', '02233333', '02033333', '00444444', '00411111', '00412211', '02411221', '02412212', '02411122', '00412111', '00444444', '00020110', '00000000'],
  },
  // A small post: a tall dish mast in the middle, a panel out each side.
  relay: {
    colour: ['........', '........', '........', '......PP', '.....PPP', 'BBB..PTT', 'BBBSSPLL', 'BBBSSPLL', 'BBB..PTT', '.....PPP', '......GG', '........', '........', '........', '........', '........'],
    height: ['00000000', '00000000', '00000000', '00000022', '00000222', '11100233', '11122355', '11122355', '11100233', '00000222', '00000011', '00000000', '00000000', '00000000', '00000000', '00000000'],
  },
  // A tracked wedge with a team-colour prow and flanks, and twin guns.
  raider: {
    colour: ['........', '.......T', '......PT', '.DD..PPP', '.DD.PPPP', '.DDPPPSS', '.DDPPSSS', '.DDPPSSS', '.DDPPSSS', '.DDPPSSS', '.DDPTPSS', '.DDPTPPP', '.DD.PPPP', '.DD..GG.', '........', '........'],
    height: ['00000000', '00000002', '00000022', '02200223', '02202233', '02222333', '02223444', '02223444', '02223444', '02223444', '02223333', '02223222', '02202222', '02200110', '00000000', '00000000'],
    turret: {
      colour: ['..L.', '..L.', '..L.', '..L.', '.SLS', 'SSSS', 'STTS', '.SS.'],
      height: ['0010', '0010', '0010', '0010', '0121', '1222', '1232', '0110'],
      pivot_row: 5, mount_row: 8,
    },
  },
  // A squat slab of armour: plated all round in dark steel, a team-colour stripe down the spine, one heavy gun. The
  // heavy wears it: crystal armour and the crystal gun.
  heavy: {
    colour: ['........', '......DD', '.....DDD', '.DD.DDDS', '.DDDDDSS', '.DDDDSSS', '.DDDDSST', '.DDDDSST', '.DDDDSST', '.DDDDSST', '.DDDDSSS', '.DDDDDSS', '.DD.DDDS', '.DD..GG.', '........', '........'],
    height: ['00000000', '00000022', '00000233', '02202334', '02223344', '02233444', '02233445', '02233445', '02233445', '02233445', '02233444', '02223344', '02202334', '02200110', '00000000', '00000000'],
    turret: {
      colour: ['.LL.', '.LL.', '.LL.', '.LL.', 'SLLS', 'SSSS', 'STTS', 'SSSS'],
      height: ['0110', '0110', '0110', '0110', '1221', '1222', '1232', '1221'],
      pivot_row: 5, mount_row: 8,
    },
  },
};
// The rush's fighter has a raider's parts and wears a raider's hull, with a single long gun and no team colour on the prow.
EXAMPLE_LOOKS.fighter = {
  colour: EXAMPLE_LOOKS.raider.colour.map((row, i) => (i < 3 ? row.replace(/T/g, 'P') : row)),
  height: EXAMPLE_LOOKS.raider.height,
  turret: {
    colour: ['..L.', '..L.', '..L.', '..L.', '..L.', 'SSSS', 'STTS', '.SS.'],
    height: ['0010', '0010', '0010', '0010', '0020', '1222', '1232', '0110'],
    pivot_row: 5, mount_row: 8,
  },
};
