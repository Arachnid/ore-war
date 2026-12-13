import { parseReplay } from '../../src/replay/reader';
import { Controller } from './controller';
import { ReplayModel } from './model';
import { Scene } from './scene';
import { timelineEvents } from './timeline';
import { TimelineView } from './timeline-view';
import { Ui } from './ui';

const params = new URLSearchParams(location.search);
const message = document.getElementById('message')!;

function say(text: string, extra?: Node): void {
  const p = document.createElement('div');
  p.textContent = text;
  message.replaceChildren(p, ...(extra ? [extra] : []));
  message.hidden = false;
}

/** Offer to open a replay from disk; used when the page was not given one. */
function askForFile(why: string): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.gz,.jsonl';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (file) await start(new Uint8Array(await file.arrayBuffer()));
  });
  say(`${why} Choose a replay file (match-N.replay.gz) to watch it.`, input);
}

async function start(bytes: Uint8Array): Promise<void> {
  let model: ReplayModel;
  try { model = new ReplayModel(parseReplay(bytes)); } catch (e) { askForFile(`That file could not be read: ${(e as Error).message}.`); return; }
  if (!model.length) { askForFile('That replay has no ticks in it.'); return; }
  message.hidden = true;

  const controller = new Controller(model.length, { x: model.map.width / 2, y: model.map.height / 2, zoom: 1 });
  const scene = new Scene(model, controller);
  await scene.init(document.getElementById('map') as HTMLCanvasElement, document.getElementById('stage')!);
  const ui = new Ui(model, controller, scene);
  controller.useTimeline(timelineEvents(model));
  const timeline = new TimelineView(model, controller);
  ui.fit();
  scene.app.ticker.add(() => ui.flush());

  // A link can open at a moment: ?t=1500&select=12&x=20&y=14&zoom=2&speed=4&play=1
  const num = (k: string) => (params.has(k) && Number.isFinite(Number(params.get(k))) ? Number(params.get(k)) : undefined);
  const t = num('t'), select = num('select'), speed = num('speed'), cam = controller.state.camera;
  if (t !== undefined) controller.goTo(t);
  if (select !== undefined) controller.select(select);
  if (speed !== undefined && speed > 0) controller.setSpeed(speed);
  if (num('x') !== undefined || num('y') !== undefined || num('zoom') !== undefined) controller.setCamera(num('x') ?? cam.x, num('y') ?? cam.y, num('zoom') ?? cam.zoom);
  if (params.get('play') === '1') controller.play();
  ui.flush();

  (window as unknown as { __arena: unknown }).__arena = { model, controller, scene, timeline, ready: true };
}

async function load(): Promise<void> {
  say('Loading the replay…');
  try {
    const res = await fetch(params.get('replay') ?? 'replay.gz');
    if (!res.ok) throw new Error(String(res.status));
    await start(new Uint8Array(await res.arrayBuffer()));
  } catch { askForFile('No replay came with this page.'); }
}
void load();
