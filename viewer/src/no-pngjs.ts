// Stands in for pngjs in the viewer's bundle. The faction view reuses the harness's FactionView
// (src/harness/observe.ts), which shares a file with the code that draws an agent's map image with pngjs, a
// Node library. The viewer never draws that image, so it gets this instead (see vite.config.ts).
export class PNG {
  constructor() { throw new Error('pngjs is not part of the viewer'); }
}
