// Looks for designs whose agent gave none: one per class of bot the old placeholder sprites knew, and a base.
import type { Parts } from '../config';
import { LOOK, type Look, type Turret } from './types';

const GUN: Look = {
  colour: ['........', '........', '......PP', '.DD..PPP', '.DD.PPPP', '.DDPPPPP', '.DDPPSSS', '.DDPPSSS', '.DDPPSSS', '.DDPPSSS', '.DDPPPPP', '.DDPTTPP', '.DDPPPPP', '.DD.PPGG', '........', '........'],
  height: ['00000000', '00000000', '00000022', '02200222', '02202233', '02222333', '02223333', '02223333', '02223333', '02223333', '02222333', '02223322', '02222222', '02202211', '00000000', '00000000'],
};
const HAULER: Look = {
  colour: ['........', '....PPPP', '...PPWWW', '.D.PPWWW', '.DDPPPPP', '.D.PTTTT', '...PPPPP', '...PDDDD', '...PDOOD', '...PDDOO', '.D.PDOOD', '.DDPDDDD', '.D.PDODO', '...PPPPP', '....GG..', '........'],
  height: ['00000000', '00003333', '00034444', '02034444', '02233333', '02033333', '00033333', '00031111', '00031221', '00031122', '02031221', '02231111', '02031212', '00033333', '00001100', '00000000'],
};
const LIGHT: Look = {
  colour: ['........', '........', '........', '......PP', '.....PPW', '....PPWW', '....PPPP', '...PPTTP', '...PPPPP', '..PPPSSP', '..PP.PPP', '.....GG.', '........', '........', '........', '........'],
  height: ['00000000', '00000000', '00000000', '00000011', '00000122', '00001222', '00001222', '00011222', '00011222', '00111221', '00110111', '00000110', '00000000', '00000000', '00000000', '00000000'],
};

/** The gun every armed design gets when its look has none of its own. */
export function defaultTurret(): Turret {
  return {
    colour: ['...L', '...L', '...L', '...L', '..SL', '.SLL', '.SLL', '..SS'],
    height: ['0001', '0001', '0001', '0001', '0012', '0122', '0122', '0011'],
    pivot_row: 5, mount_row: 8,
  };
}

/** An eight-sided fort: walls, corner towers, a radio mast in the middle, the factory door at the rear. */
function base(): Look {
  const { rows, half } = LOOK.base, colour: string[] = [], height: string[] = [];
  for (let y = 0; y < rows; y++) {
    let c = '', h = '';
    for (let x = 0; x < half; x++) {
      const dx = half - 0.5 - x, dy = Math.abs(y - (rows - 1) / 2);
      let cell: [string, number];
      if (dx + dy > 17) cell = ['.', 0];
      else if (dx < 1 && dy < 1) cell = ['T', 7];
      else if (dx < 2.5 && dy < 2.5) cell = ['L', 6];
      else if (y >= rows - 3 && dx < 3) cell = ['A', 1];
      else if (dx + dy > 14.5 && dx > 6 && dy > 6) cell = ['D', 5];
      else if (dy < 1 && dx > 5 && dx < 9) cell = ['T', 3];
      else if (Math.max(dx, dy) > 9.5 || dx + dy > 15) cell = ['S', 3];
      else cell = ['P', 2];
      c += cell[0]; h += cell[1];
    }
    colour.push(c); height.push(h);
  }
  return { colour, height };
}

const copy = (l: Look): Look => ({ colour: [...l.colour], height: [...l.height] });

/** The look of a design that has none: by what the bot is for. `null` parts is a base. */
export function defaultLook(parts: Parts | null): Look {
  if (!parts) return base();
  if (parts.weapon > 0) return { ...copy(GUN), turret: defaultTurret() };
  return copy(parts.cargo > 0 ? HAULER : LIGHT);
}
