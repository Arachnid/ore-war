// Whether this machine is idle, for `orewar home` (src/devbox/home.ts): nobody at it for a while, its GPU not busy with
// someone else's work, and running on mains power. Each is read the way its operating system offers without root:
//
//   no input   macOS: ioreg's HIDIdleTime. Linux: xprintidle (an X session), else logind's IdleHint for the session.
//              Windows: GetLastInputInfo, through PowerShell.
//   GPU        nvidia-smi, rocm-smi, or (macOS) the accelerator's "Device Utilization %" in ioreg.
//   power      macOS: pmset. Linux: /sys/class/power_supply. Windows: Win32_Battery.
//
// A reading this machine has no way to take is not a reason to wait: a server with no screen has no input to wait
// for, one with no GPU tool has no GPU to share, one with no battery is on mains. Each says so, once, in `orewar home
// --check`. Readings are commands with a short timeout; nothing here needs to be installed.
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** What a probe found: a number, or null with why it could not tell. */
export interface Reading<T> { value: T | null; how: string }
export interface Probes {
  /** Seconds since the last keyboard or mouse input. */
  inputIdle(): Promise<Reading<number>>;
  /** The busiest GPU's utilisation, 0 to 100. */
  gpuBusy(): Promise<Reading<number>>;
  /** Whether the machine is on mains power. */
  onMains(): Promise<Reading<boolean>>;
}
export interface IdleRules {
  /** Minutes without input before the machine counts as idle. */
  idleMinutes: number;
  /** GPU utilisation (%) at or above which the GPU counts as busy. */
  gpuBusyPercent: number;
}
export const IDLE_DEFAULTS: IdleRules = { idleMinutes: 10, gpuBusyPercent: 20 };

export interface IdleState {
  idle: boolean;
  /** Why it is not idle, in words, or what it is idle by. */
  why: string;
  input: Reading<number>; gpu: Reading<number> | null; mains: Reading<boolean>;
}

/**
 * Whether the machine is idle now. `ownGpu`: this process is using the GPU itself (its model is thinking), so the GPU
 * is not read: only whether a person has come back, and the power.
 */
export async function idleNow(p: Probes, rules: IdleRules, ownGpu = false): Promise<IdleState> {
  const [input, gpu, mains] = await Promise.all([p.inputIdle(), ownGpu ? Promise.resolve(null) : p.gpuBusy(), p.onMains()]);
  const why: string[] = [];
  if (input.value !== null && input.value < rules.idleMinutes * 60) why.push(`in use (input ${Math.floor(input.value)} s ago, waiting for ${rules.idleMinutes} min)`);
  if (gpu && gpu.value !== null && gpu.value >= rules.gpuBusyPercent) why.push(`GPU busy (${Math.round(gpu.value)}%)`);
  if (mains.value === false) why.push('on battery');
  return { idle: !why.length, why: why.length ? why.join('; ') : 'idle', input, gpu, mains };
}

type Run = (cmd: string, args: string[]) => Promise<string | null>;
/** A command's output, or null if it is not there, fails or takes too long. */
const run: Run = (cmd, args) => new Promise((ok) => {
  execFile(cmd, args, { timeout: 5_000, maxBuffer: 4 << 20, windowsHide: true }, (e, out) => ok(e ? null : String(out)));
});

/** HIDIdleTime (nanoseconds) in `ioreg -c IOHIDSystem` output. */
export function macIdle(ioreg: string): number | null {
  const m = /"HIDIdleTime"\s*=\s*(\d+)/.exec(ioreg);
  return m ? Number(m[1]) / 1e9 : null;
}
/** The busiest GPU in `nvidia-smi --query-gpu=utilization.gpu --format=csv,noheader,nounits` output. */
export function nvidiaBusy(out: string): number | null {
  const v = out.split('\n').map((l) => Number.parseFloat(l.trim())).filter(Number.isFinite);
  return v.length ? Math.max(...v) : null;
}
/** The busiest GPU in `rocm-smi --showuse --csv` output ("card0,23" and the like). */
export function rocmBusy(out: string): number | null {
  const v = out.split('\n').slice(1).map((l) => Number.parseFloat(l.split(',').at(-1) ?? '')).filter(Number.isFinite);
  return v.length ? Math.max(...v) : null;
}
/** The accelerator's "Device Utilization %" in `ioreg -r -d 1 -c IOAccelerator` output (Apple silicon and others). */
export function macGpuBusy(ioreg: string): number | null {
  const v = [...ioreg.matchAll(/"Device Utilization %"\s*=\s*(\d+)/g)].map((m) => Number(m[1]));
  return v.length ? Math.max(...v) : null;
}
/** Whether `pmset -g batt` says the power is from the mains ("Now drawing from 'AC Power'"). */
export function macMains(pmset: string): boolean | null {
  if (/'AC Power'/.test(pmset)) return true;
  if (/'Battery Power'/.test(pmset)) return false;
  return null;
}
/** Whether Linux's power supplies say mains: any mains supply online, or no battery at all. */
export function linuxMains(dir = '/sys/class/power_supply'): boolean | null {
  if (!existsSync(dir)) return true;
  const read = (n: string, f: string): string => { try { return readFileSync(join(dir, n, f), 'utf8').trim(); } catch { return ''; } };
  const supplies = readdirSync(dir).map((n) => ({ type: read(n, 'type'), online: read(n, 'online'), status: read(n, 'status') }));
  const mains = supplies.filter((s) => s.type === 'Mains' || s.type === 'USB');
  if (mains.some((s) => s.online === '1')) return true;
  const batteries = supplies.filter((s) => s.type === 'Battery');
  if (!batteries.length) return true;
  if (mains.length) return false;
  return batteries.every((s) => s.status !== 'Discharging');
}

const PS_IDLE = `Add-Type @'
using System; using System.Runtime.InteropServices;
public static class OrewarIdle { [StructLayout(LayoutKind.Sequential)] struct L { public uint cb; public uint t; }
[DllImport("user32.dll")] static extern bool GetLastInputInfo(ref L l);
public static uint Ms() { var l = new L(); l.cb = (uint)Marshal.SizeOf(l); GetLastInputInfo(ref l); return (uint)Environment.TickCount - l.t; } }
'@; [OrewarIdle]::Ms()`;

/** The probes of the machine this runs on. */
export function systemProbes(platform = process.platform, exec: Run = run): Probes {
  return {
    async inputIdle() {
      if (platform === 'darwin') { const s = await exec('ioreg', ['-c', 'IOHIDSystem', '-d', '4']); const v = s ? macIdle(s) : null; return { value: v, how: v === null ? 'ioreg gave no HIDIdleTime' : 'ioreg HIDIdleTime' }; }
      if (platform === 'win32') { const s = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS_IDLE]); const ms = s ? Number.parseInt(s.trim(), 10) : NaN; return Number.isFinite(ms) ? { value: ms / 1000, how: 'GetLastInputInfo' } : { value: null, how: 'GetLastInputInfo could not be read' }; }
      const x = await exec('xprintidle', []);
      if (x && Number.isFinite(Number.parseInt(x, 10))) return { value: Number.parseInt(x, 10) / 1000, how: 'xprintidle' };
      const session = process.env.XDG_SESSION_ID;
      if (session) {
        const s = await exec('loginctl', ['show-session', session, '-p', 'IdleHint', '-p', 'IdleSinceHintMonotonic']);
        if (s && /IdleHint=no/.test(s)) return { value: 0, how: 'logind IdleHint' };
        const since = /IdleSinceHintMonotonic=(\d+)/.exec(s ?? '');
        if (s && /IdleHint=yes/.test(s) && since) return { value: Math.max(0, performance.now() / 1000 - Number(since[1]) / 1e6), how: 'logind IdleHint' };
      }
      return { value: null, how: 'no screen session to read (xprintidle, logind): taken as nobody at it' };
    },
    async gpuBusy() {
      const nv = await exec('nvidia-smi', ['--query-gpu=utilization.gpu', '--format=csv,noheader,nounits']);
      const n = nv ? nvidiaBusy(nv) : null;
      if (n !== null) return { value: n, how: 'nvidia-smi' };
      const rocm = await exec('rocm-smi', ['--showuse', '--csv']);
      const r = rocm ? rocmBusy(rocm) : null;
      if (r !== null) return { value: r, how: 'rocm-smi' };
      if (platform === 'darwin') { const s = await exec('ioreg', ['-r', '-d', '1', '-c', 'IOAccelerator']); const v = s ? macGpuBusy(s) : null; if (v !== null) return { value: v, how: 'ioreg IOAccelerator' }; }
      return { value: null, how: 'no GPU tool found (nvidia-smi, rocm-smi): the GPU is not checked' };
    },
    async onMains() {
      if (platform === 'darwin') { const s = await exec('pmset', ['-g', 'batt']); const v = s ? macMains(s) : null; return { value: v ?? true, how: v === null ? 'pmset gave no power source: taken as mains' : 'pmset' }; }
      if (platform === 'win32') {
        const s = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Get-CimInstance Win32_Battery | Select-Object -First 1).BatteryStatus']);
        const v = s?.trim() ? Number.parseInt(s.trim(), 10) : null;
        // BatteryStatus 1 is "discharging"; no battery at all is a desktop on mains.
        return { value: v === null || !Number.isFinite(v) ? true : v !== 1, how: v === null ? 'no battery: mains' : 'Win32_Battery' };
      }
      const v = linuxMains();
      return { value: v ?? true, how: '/sys/class/power_supply' };
    },
  };
}
