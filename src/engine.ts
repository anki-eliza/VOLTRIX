/**
 * Voltrix physics + AI-decision engine (TypeScript port of engine.py).
 * Lumped 12-node thermal model, parallel current sharing, observer, FDI, sweeps, Monte Carlo, calibration.
 */

export type DesignPath = 'A' | 'B' | 'C';
export type StatusLevel = 'ok' | 'warn' | 'bad';
export type FaultType = 'open' | 'stuck' | 'drift' | 'cool' | 'rrise' | 'dropout';

export interface PackConfig {
  Np: number;
  Ta: number;
  P: number;
  R25: number;
  Td0: number;
  path: DesignPath;
  est: boolean;
  sens: number[];
}

export interface SimHistory {
  t: number[];
  T: number[][];
  Ig: number[][];
  mx: number[];
  me: number[];
  y: number[][];
  E: number[][];
}

export interface SimResult {
  E: number;
  pk: number;
  spr: number;
  Imax: number;
  minP: number;
  dur: number;
  sensPk: number;
  H: SimHistory;
  ev: [number, string][];
}

export interface ChargeResult {
  pk: number;
  rapid: boolean;
  min: number;
}

export interface EvalResult extends SimResult {
  ch: ChargeResult;
  bom: number;
  mass: number;
  vol: number;
}

export interface SweepCandidate {
  id: string;
  Np: number;
  p: DesignPath;
  Td: number;
  feas: boolean;
  par: boolean;
  pk: number;
  bom: number;
  mass: number;
  E: number;
  tch: number;
  I: number;
}

export interface PlannerResult {
  c: PackConfig;
  H: SimHistory;
  best: number[];
  err: number;
  idrate: number;
  corner_err: number;
  corner_id: number;
}

export interface MonteCarloResult {
  pk: number[];
  med: number;
  p95: number;
  mx: number;
  pex: number;
  sens: [string, number][];
}

export interface CalibrateResult {
  best: number;
  rmse: number;
  rmse_before: number;
  lo: number;
  hi: number;
  t: number[];
  meas: number[];
  before: number[];
  after: number[];
  fit: [number, number][];
}

export interface FaultSpec {
  type: FaultType;
  k: number;
  cell: number;
}

const OS = [0, 0.05, 0.1, 0.2, 0.4, 0.6, 0.8, 1];
const OV = [2.8, 3.3, 3.45, 3.55, 3.65, 3.85, 4.02, 4.2];

interface PathParams {
  g0: number;
  gf: number;
  gcc: number;
  gpl: number;
  gpa: number;
  cpl: number;
  cx: number;
  lat: number;
}

const PATH: Record<DesignPath, PathParams> = {
  A: { g0: 0.015, gf: 0.045, gcc: 0.03, gpl: 0, gpa: 0, cpl: 0, cx: 0, lat: 0 },
  B: { g0: 0.015, gf: 0.045, gcc: 0.03, gpl: 0.2, gpa: 0.9, cpl: 117, cx: 0, lat: 0 },
  C: { g0: 0.015, gf: 0.06, gcc: 0.08, gpl: 0, gpa: 0, cpl: 0, cx: 36, lat: 2520 },
};

const BASE = { Np: 3, Ta: 35.0, P: 500.0, R25: 0.022, Td0: 50.0 };
export const DT = 2;

export function arrScalar(T: number): number {
  return Math.exp(1200 * (1 / (T + 273.15) - 1 / 298.15));
}

export function arr(T: number[]): number[] {
  return T.map(arrScalar);
}

export function med(a: number[]): number {
  if (a.length === 0) return 0.0;
  const s = [...a].sort((x, y) => x - y);
  return s[s.length >> 1];
}

export interface GeomData {
  N: number;
  A: number[][];
  deg: number[];
  ex: number[];
  off: number[];
  W: number[][];
}

const geomCache = new Map<number, GeomData>();

export function geom(Np: number): GeomData {
  const cached = geomCache.get(Np);
  if (cached) return cached;

  const N = 4 * Np;
  const A: number[][] = Array.from({ length: N }, () => new Array(N).fill(0));
  const ex: number[] = new Array(N).fill(0);
  const xy: [number, number][] = [];

  for (let i = 0; i < N; i++) {
    const r = Math.floor(i / 4);
    const c = i % 4;
    xy.push([c, r]);
    ex[i] = (r === 0 ? 1 : 0) + (r === Np - 1 ? 1 : 0) + (c === 0 ? 1 : 0) + (c === 3 ? 1 : 0);
    if (c > 0) A[i][i - 1] = 1;
    if (c < 3) A[i][i + 1] = 1;
    if (r > 0) A[i][i - 4] = 1;
    if (r < Np - 1) A[i][i + 4] = 1;
  }

  const deg = A.map((row) => row.reduce((acc, v) => acc + v, 0));
  const off = Array.from({ length: N }, (_, i) => 1 + 0.04 * Math.sin(i * 12.99 + 1.3));
  const W: number[][] = Array.from({ length: N }, (_, i) =>
    Array.from({ length: N }, (__, j) => {
      const dx = xy[i][0] - xy[j][0];
      const dy = xy[i][1] - xy[j][1];
      return Math.exp(-Math.hypot(dx, dy) / 1.2);
    }),
  );

  const g: GeomData = { N, A, deg, ex, off, W };
  geomCache.set(Np, g);
  return g;
}

export function auto_sensors(Np: number): number[] {
  const g = geom(Np);
  return Array.from({ length: g.N }, (_, i) => i)
    .sort((a, b) => (g.ex[a] !== g.ex[b] ? g.ex[a] - g.ex[b] : a - b))
    .slice(0, 3);
}

export function mk(
  path: DesignPath,
  o: Partial<Omit<PackConfig, 'path' | 'est'>> = {},
): PackConfig {
  const Np = o.Np ?? BASE.Np;
  const est = path !== 'A';
  const sens =
    path === 'A'
      ? [0]
      : o.sens && o.sens.length > 0
        ? [...o.sens]
        : auto_sensors(Np);
  return {
    Np,
    Ta: o.Ta ?? BASE.Ta,
    P: o.P ?? BASE.P,
    R25: o.R25 ?? BASE.R25,
    Td0: o.Td0 ?? BASE.Td0,
    path,
    est,
    sens,
  };
}

export function adv(
  T: number[],
  Tp: number,
  q: number[],
  c: PackConfig,
  Ta: number,
  gs = 1.0,
): [number[], number] {
  const p = PATH[c.path];
  const g = geom(c.Np);
  const N = g.N;
  const nextT = new Array<number>(N);
  let sumDiff = 0;

  for (let i = 0; i < N; i++) {
    const Ti = T[i];
    const C = 39.4 + p.cx + (p.lat ? (p.lat / 6) * (Ti > 44 && Ti < 50 ? 1 : 0) : 0);
    let ATi = 0;
    const row = g.A[i];
    for (let j = 0; j < N; j++) {
      if (row[j]) ATi += row[j] * T[j];
    }
    let f =
      q[i] +
      (p.g0 + p.gf * g.ex[i]) * gs * (Ta - Ti) +
      p.gcc * gs * (ATi - g.deg[i] * Ti);
    if (p.gpl) {
      f += p.gpl * gs * (Tp - Ti);
      sumDiff += Ti - Tp;
    }
    nextT[i] = Ti + (f / C) * DT;
  }

  let nextTp = Tp;
  if (p.gpl) {
    nextTp =
      Tp +
      ((-p.gpa * gs * (Tp - Ta) + p.gpl * gs * sumDiff) / p.cpl) * DT;
  }

  return [nextT, nextTp];
}

export function corr(
  ob: number[],
  c: PackConfig,
  S: number[],
  y: number[],
  idx: number[],
): number[] {
  const W = geom(c.Np).W;
  const s = idx.map((k) => S[k]);
  const inn = idx.map((k, m) => y[k] - ob[s[m]]);
  const N = ob.length;
  const out = new Array<number>(N);

  for (let i = 0; i < N; i++) {
    const Wi = W[i];
    let a = 0;
    let w = 0;
    for (let m = 0; m < s.length; m++) {
      const weight = Wi[s[m]];
      a += weight * inn[m];
      w += weight;
    }
    out[i] = ob[i] + (0.25 * a) / Math.max(1, w);
  }
  return out;
}

export function ocvScalar(soc: number): number {
  const x = Math.min(1, Math.max(0, soc));
  if (x <= OS[0]) return OV[0];
  if (x >= OS[OS.length - 1]) return OV[OV.length - 1];
  for (let i = 0; i < OS.length - 1; i++) {
    if (x >= OS[i] && x <= OS[i + 1]) {
      const t = (x - OS[i]) / (OS[i + 1] - OS[i]);
      return OV[i] + t * (OV[i + 1] - OV[i]);
    }
  }
  return OV[OV.length - 1];
}

export interface SimOptions {
  off?: number[];
  R25?: number;
  Ta?: number;
  gs?: number;
  fault?: FaultSpec | null;
  ft?: number;
  nofdi?: boolean;
}

interface FaultState {
  bad: number;
  fz: number;
  rs: number;
  prev: number | null;
  hold: number | null;
}

export function sim(c: PackConfig, opts: SimOptions = {}): SimResult {
  const Np = c.Np;
  const N = 4 * Np;
  const g = geom(Np);
  const S = [...c.sens];
  const Ta = opts.Ta ?? c.Ta;
  const off = opts.off ?? g.off;
  const R25 = opts.R25 ?? c.R25;
  const gs = opts.gs ?? 1.0;
  const fault = opts.fault ?? null;
  const ft = opts.ft ?? 150;
  const nofdi = opts.nofdi ?? false;

  let T = new Array<number>(N).fill(Ta);
  let Tp = Ta;
  let ob = [...T];
  let obp = Ta;
  let o0 = [...T];
  let o0p = Ta;
  const soc = new Array<number>(N).fill(0.98);

  const fl: FaultState[] = S.map(() => ({
    bad: 0,
    fz: 0,
    rs: 0,
    prev: null,
    hold: null,
  }));

  let Igp = new Array<number>(4).fill(c.P / 4 / 3.9);
  const colidx = Array.from({ length: N }, (_, i) => i % 4);

  let E = 0.0;
  let pk = 0.0;
  let spr = 0.0;
  let Imax = 0.0;
  let sensPk = -1e9;
  let minP = c.P;
  let Td0 = c.Td0;

  const ev: [number, string][] = [];
  let cm = 0;
  let r0: number | null = null;
  let limp = 0;
  let lastY: number[] | null = null;
  let t = 0;

  const H: SimHistory = {
    t: [],
    T: [],
    Ig: [],
    mx: [],
    me: [],
    y: [],
    E: [],
  };

  while (t < 4000) {
    const act = fault !== null && t >= ft;
    let y = S.map((cellIdx, k) => T[cellIdx] + 0.12 * Math.sin(t * 0.37 + k * 5.1));
    if (act && fault) {
      const k = fault.k;
      const ty = fault.type;
      if (ty === 'open') {
        y[k] = -40;
      } else if (ty === 'stuck') {
        if (fl[k].hold === null) fl[k].hold = y[k];
        y[k] = fl[k].hold as number;
      } else if (ty === 'drift') {
        y[k] -= 0.06 * (t - ft);
      } else if (ty === 'dropout' && lastY !== null) {
        y = [...lastY];
      }
    }
    lastY = [...y];

    const qn = new Array<number>(N);
    const q0 = new Array<number>(N);
    for (let i = 0; i < N; i++) {
      const baseI = (Igp[colidx[i]] / Np) ** 2 * c.R25;
      qn[i] = baseI * arrScalar(ob[i]);
      q0[i] = baseI * arrScalar(o0[i]);
    }
    [ob, obp] = adv(ob, obp, qn, c, Ta);
    [o0, o0p] = adv(o0, o0p, q0, c, Ta);

    if (c.est && !nofdi) {
      const valid: number[] = [];
      for (let k = 0; k < S.length; k++) {
        if (!fl[k].bad) valid.push(k);
      }
      const r = valid.map((k) => y[k] - o0[S[k]]);
      const md = med(r);
      if (t === 60) r0 = md;

      for (let m = 0; m < valid.length; m++) {
        const k = valid[m];
        const f = fl[k];
        const v = y[k];
        let why = '';
        if (v < -20 || v > 110) {
          why = 'range check';
        } else {
          f.fz = f.prev !== null && Math.abs(v - f.prev) < 0.003 ? f.fz + 1 : 0;
          f.rs = r.length > 1 && Math.abs(r[m] - md) > 5 ? f.rs + 1 : 0;
          if (f.fz >= 8) why = 'frozen-value check';
          else if (f.rs >= 6) why = 'residual outlier vs peers (observer bank)';
        }
        f.prev = v;
        if (why) {
          f.bad = 1;
          ev.push([t, `NTC${k + 1} flagged by ${why}, isolated`]);
        }
      }

      cm = r0 !== null && valid.length > 0 && md - r0 > 4 ? cm + 1 : 0;
      if (cm === 8) {
        Td0 -= 5;
        ev.push([
          t,
          'Common-mode residual on all sensors: process fault (e.g. cooling loss). Derating brought forward 5 °C',
        ]);
      }
    }

    const vv: number[] = [];
    for (let k = 0; k < S.length; k++) {
      if (!fl[k].bad) vv.push(k);
    }

    if (c.est && vv.length > 0) {
      ob = corr(ob, c, S, y, vv);
    }

    let Pw = c.P;
    let fac = 1.0;
    if (c.est) {
      let Th = -Infinity;
      for (let i = 0; i < N; i++) {
        if (ob[i] > Th) Th = ob[i];
      }
      const sig = 1.5 + (S.length - vv.length) * 1.2;
      fac = Math.min(1, Math.max(0, (60 - Th) / (60 - Td0)));
      if (vv.length < S.length && (vv.length === 0 || Th + 2 * sig >= 58)) {
        if (!limp) {
          limp = 1;
          ev.push([
            t,
            'Sufficiency check failed: remaining sensors cannot bound the hottest cell. Limp mode, 30 % power',
          ]);
        }
        fac = Math.min(fac, 0.3);
      }
      Pw = c.P * fac;
    } else {
      const maxValidY = vv.length > 0 ? Math.max(...vv.map((k) => y[k])) : -1e9;
      if (maxValidY >= 60) break;
    }

    const R = new Array<number>(N);
    for (let i = 0; i < N; i++) {
      R[i] = R25 * off[i] * arrScalar(T[i]);
    }
    if (act && fault && fault.type === 'rrise') {
      R[fault.cell] *= 1.5;
    }

    const Rg = new Array<number>(4);
    const Oe = new Array<number>(4);
    const Ig = new Array<number>(4);
    const Vg = new Array<number>(4);
    let elecBreak = false;

    for (let col = 0; col < 4; col++) {
      let sumInvR = 0;
      let sumOvDivR = 0;
      for (let r = 0; r < Np; r++) {
        const idx = r * 4 + col;
        const invR = 1 / R[idx];
        sumInvR += invR;
        sumOvDivR += ocvScalar(soc[idx]) * invR;
      }
      Rg[col] = 1 / sumInvR;
      Oe[col] = sumOvDivR * Rg[col];
      const d = Oe[col] ** 2 - Rg[col] * Pw;
      if (d < 0) {
        elecBreak = true;
        break;
      }
      Ig[col] = (Oe[col] - Math.sqrt(d)) / (2 * Rg[col]);
      Vg[col] = Oe[col] - Ig[col] * Rg[col];
      if (Vg[col] < 3) {
        elecBreak = true;
        break;
      }
    }
    if (elecBreak) break;

    Igp = Ig;
    const q = new Array<number>(N);
    for (let r = 0; r < Np; r++) {
      for (let col = 0; col < 4; col++) {
        const idx = r * 4 + col;
        const Icell = (ocvScalar(soc[idx]) - Vg[col]) / R[idx];
        q[idx] = Icell * Icell * R[idx];
        soc[idx] -= (Icell * DT) / 9000;
        if (Icell > Imax) Imax = Icell;
      }
    }

    E += (Pw * DT) / 3600;
    if (Pw < minP) minP = Pw;

    const effGs = act && fault && fault.type === 'cool' ? gs * 0.25 : gs;
    [T, Tp] = adv(T, Tp, q, c, Ta, effGs);

    let mx = -Infinity;
    let mn = Infinity;
    let me = -Infinity;
    for (let i = 0; i < N; i++) {
      if (T[i] > mx) mx = T[i];
      if (T[i] < mn) mn = T[i];
      if (ob[i] > me) me = ob[i];
    }
    if (mx > pk) pk = mx;
    if (mx - mn > spr) spr = mx - mn;
    if (y[0] > sensPk) sensPk = y[0];

    H.t.push(t);
    H.T.push([...T]);
    H.Ig.push([...Igp]);
    H.mx.push(mx);
    H.me.push(me);
    H.y.push([...y]);
    H.E.push([...ob]);

    if (fac <= 0) break;
    t += DT;
  }

  return { E, pk, spr, Imax, minP, dur: t, sensPk, H, ev };
}

export function chg(c: PackConfig): ChargeResult {
  const g = geom(c.Np);
  let T = new Array<number>(g.N).fill(c.Ta);
  let Tp = c.Ta;
  let pk = c.Ta;

  for (let t = 0; t < 3300; t += 2) {
    const I = t < 1800 ? 4 : 4 * Math.exp(-(t - 1800) / 700);
    const R = new Array<number>(g.N);
    for (let i = 0; i < g.N; i++) {
      R[i] = g.off[i] * arrScalar(T[i]);
    }
    const m = [0, 0, 0, 0];
    for (let col = 0; col < 4; col++) {
      let sumInv = 0;
      for (let r = 0; r < c.Np; r++) {
        sumInv += 1 / R[r * 4 + col];
      }
      m[col] = sumInv / c.Np;
    }
    const q = new Array<number>(g.N);
    for (let r = 0; r < c.Np; r++) {
      for (let col = 0; col < 4; col++) {
        const idx = r * 4 + col;
        q[idx] = 2 * (I / (R[idx] * m[col])) ** 2 * R[idx] * c.R25;
      }
    }
    [T, Tp] = adv(T, Tp, q, c, c.Ta);
    for (let i = 0; i < g.N; i++) {
      if (T[i] > pk) pk = T[i];
    }
  }

  return { pk, rapid: pk <= 45, min: pk <= 45 ? 60 : 180 };
}

export function bom(c: PackConfig): number {
  const N = 4 * c.Np;
  const p = c.path;
  return (
    200 * N +
    (p === 'A' ? 350 : 700) +
    600 +
    (p === 'B' ? 330 : 0) +
    (p === 'C' ? 60 * N : 0)
  );
}

export function mass(c: PackConfig): number {
  const N = 4 * c.Np;
  const p = c.path;
  return (
    0.0438 * N +
    0.2544 +
    (p === 'B' ? 0.15 : 0) +
    (p === 'C' ? 0.018 * N : 0)
  );
}

export function vol(c: PackConfig): number {
  const f = c.Np / 3;
  const p = c.path;
  return 0.46 * f + (p === 'B' ? 0.04 : 0) + (p === 'C' ? 0.19 * f : 0);
}

const evalCache = new Map<string, EvalResult>();

export function evaluate(c: PackConfig): EvalResult {
  const k = JSON.stringify([c.Np, c.Ta, c.P, c.R25, c.Td0, c.path, c.est, c.sens]);
  const hit = evalCache.get(k);
  if (hit) return hit;

  const r = sim(c);
  const res: EvalResult = {
    ...r,
    ch: chg(c),
    bom: bom(c),
    mass: mass(c),
    vol: vol(c),
  };
  evalCache.set(k, res);
  return res;
}

export function reqs(
  c: PackConfig,
  r: EvalResult,
): [string, string, string, StatusLevel][] {
  const s = (ok: boolean, w = false): StatusLevel =>
    ok && !w ? 'ok' : ok ? 'warn' : 'bad';
  return [
    ['R1', 'Delivered energy ≥ 100 Wh', `${r.E.toFixed(1)} Wh`, s(r.E >= 100)],
    ['R2', 'Pack 12–16.8 V, < 60 V', '4S, 16.8 V max', 'ok'],
    [
      'R3',
      '500 W for ≥ 10 min',
      `${r.minP.toFixed(0)} W min`,
      r.dur < 600 ? 'bad' : r.minP >= c.P - 1 ? 'ok' : 'warn',
    ],
    [
      'R4',
      'Cell T ≤ 60 °C discharge, ≤ 45 °C charge',
      `${r.pk.toFixed(1)} / ${r.ch.pk.toFixed(1)} °C`,
      r.pk > 60
        ? 'bad'
        : r.pk > 55 || (r.ch.rapid && r.ch.pk > 43)
          ? 'warn'
          : 'ok',
    ],
    ['R5', 'Cell current ≤ 20 A', `${r.Imax.toFixed(1)} A`, s(r.Imax <= 20)],
    ['R6', 'Cell voltage 2.5–4.2 V (cut-off 3.0 V)', '3.0 V cut-off', 'ok'],
    [
      'R7',
      'Charge time ≤ 90 min',
      r.ch.rapid ? 'rapid ≈ 60 min' : 'standard ≈ 180 min',
      r.ch.rapid ? (r.ch.pk > 43 ? 'warn' : 'ok') : 'bad',
    ],
    [
      'R8',
      'Mass ≤ 1.0 kg, volume ≤ 0.7 L',
      `${r.mass.toFixed(2)} kg, ${r.vol.toFixed(2)} L`,
      r.mass > 1 || r.vol > 0.7
        ? 'bad'
        : r.mass > 0.97 || r.vol > 0.63
          ? 'warn'
          : 'ok',
    ],
    [
      'R9',
      'BOM ≤ ₹4,500 (placeholder prices)',
      `₹${r.bom.toLocaleString('en-IN')}`,
      r.bom > 4500 ? 'bad' : r.bom > 4400 ? 'warn' : 'ok',
    ],
    [
      'R10',
      'Protection functions',
      c.est
        ? 'estimator-driven derating'
        : 'fixed cut-offs, sensor not representative',
      c.est ? 'ok' : 'warn',
    ],
  ];
}

export function conflicts(
  c: PackConfig,
  r: EvalResult,
  calibrated = false,
): [string, string, StatusLevel, string][] {
  const rep = c.est || Math.abs(r.pk - r.sensPk) <= 3;
  return [
    [
      'C1',
      'Hottest cell covered by a sensor or estimator',
      rep ? 'ok' : 'bad',
      c.est
        ? 'Covered by the estimator'
        : rep
          ? 'Sensor tracks hottest cell'
          : `Sensor reads ${r.sensPk.toFixed(1)} °C, hottest cell reaches ${r.pk.toFixed(1)} °C`,
    ],
    [
      'C2',
      'Per-cell current ≤ rated 20 A',
      r.Imax <= 20 ? 'ok' : 'bad',
      `Peak ${r.Imax.toFixed(1)} A`,
    ],
    [
      'C3',
      'Charge temperature ≤ 45 °C for chosen profile',
      r.ch.rapid ? 'ok' : 'bad',
      `Rapid 4 A peak ${r.ch.pk.toFixed(1)} °C` +
        (r.ch.rapid ? '' : ': not allowed, falls back to 1.25 A'),
    ],
    [
      'C4',
      'Unit and range check of library values',
      c.R25 >= 0.015 && c.R25 <= 0.03 ? 'ok' : 'bad',
      `R₂₅ ${(c.R25 * 1000).toFixed(1)} mΩ (allowed 15–30)`,
    ],
    [
      'C5',
      'BMS cut-off inside datasheet window',
      'warn',
      '3.0 V cut-off vs 2.5 V minimum: documented design margin',
    ],
    [
      'C6',
      'Remaining sensors bound the hottest cell under fault',
      c.sens.length >= 3 && c.est ? 'ok' : 'bad',
      c.est
        ? '3 sensors plus estimator survive loss of one NTC'
        : 'After NTC loss the hotspot is unbounded: derate',
    ],
    [
      'C7',
      'Safety result built on unvalidated assumption',
      calibrated ? 'ok' : 'warn',
      calibrated
        ? 'R₂₅ calibrated from bench data'
        : 'R4 uses an assumed R₂₅: unvalidated',
    ],
  ];
}

export function sweep(P: number, Ta: number, R25: number): SweepCandidate[] {
  const out: SweepCandidate[] = [];
  for (const Np of [2, 3, 4, 5]) {
    for (const p of ['A', 'B', 'C'] as DesignPath[]) {
      const tds = p === 'A' ? [50] : [45, 50, 55];
      for (const Td of tds) {
        const c = mk(p, { Np, P, Ta, R25, Td0: Td });
        const r = evaluate(c);
        const feas =
          r.E >= 100 &&
          r.Imax <= 20 &&
          r.bom <= 4500 &&
          r.mass <= 1 &&
          r.vol <= 0.7 &&
          r.pk <= 60 &&
          r.ch.rapid;
        out.push({
          id: `${Np}P ${p}${p === 'A' ? '' : ` Td0=${Td}`}`,
          Np,
          p,
          Td,
          feas,
          par: false,
          pk: r.pk,
          bom: r.bom,
          mass: r.mass,
          E: r.E,
          tch: r.ch.min,
          I: r.Imax,
        });
      }
    }
  }

  const fe = out.filter((o) => o.feas);
  const key = (o: SweepCandidate): [number, number, number, number] => [
    o.pk,
    o.bom,
    o.mass,
    o.tch,
  ];
  for (const a of out) {
    if (!a.feas) {
      a.par = false;
      continue;
    }
    const ka = key(a);
    const dominated = fe.some((b) => {
      if (b === a) return false;
      const kb = key(b);
      return (
        kb.every((x, i) => x <= ka[i]) && kb.some((x, i) => x < ka[i])
      );
    });
    a.par = !dominated;
  }
  return out;
}

export function replay(
  c: PackConfig,
  H: SimHistory,
  S: number[],
): [number, number] {
  const N = 4 * c.Np;
  let ob = new Array<number>(N).fill(c.Ta);
  let obp = c.Ta;
  const idx = S.map((_, i) => i);
  let er = 0.0;
  let hit = 0;
  let n = 0;
  const col = Array.from({ length: N }, (_, i) => i % 4);

  for (let k = 0; k < H.t.length; k++) {
    const q = new Array<number>(N);
    for (let i = 0; i < N; i++) {
      q[i] = (H.Ig[k][col[i]] / c.Np) ** 2 * c.R25 * arrScalar(ob[i]);
    }
    [ob, obp] = adv(ob, obp, q, c, c.Ta);
    const meas = S.map((si) => H.T[k][si]);
    ob = corr(ob, c, S, meas, idx);

    let mt = -Infinity;
    let mtArg = 0;
    let me = -Infinity;
    let meArg = 0;
    for (let i = 0; i < N; i++) {
      if (H.T[k][i] > mt) {
        mt = H.T[k][i];
        mtArg = i;
      }
      if (ob[i] > me) {
        me = ob[i];
        meArg = i;
      }
    }
    er = Math.max(er, Math.abs(me - mt));
    if (k > 50) {
      n += 1;
      if (meArg === mtArg) hit += 1;
    }
  }
  return [er, hit / Math.max(n, 1)];
}

export function planner(Np: number): PlannerResult {
  const c = mk('B', { Np, Td0: 50.0, Ta: 35.0, P: 500.0, R25: 0.022 });
  c.est = false;
  c.sens = [0];

  const Rvals = [0.018, 0.022, 0.026, 0.03];
  const sc = Rvals.map((R, i) => {
    const off = Array.from(
      { length: 4 * Np },
      (_, j) => 1 + 0.1 * Math.sin(j * (7 + i * 3.1) + i),
    );
    return sim(c, { R25: R, off }).H;
  });

  const score = (S: number[]): [number, number] => {
    let maxErr = 0;
    let sumHit = 0;
    for (const H of sc) {
      const [e, id] = replay(c, H, S);
      if (e > maxErr) maxErr = e;
      sumHit += id;
    }
    return [maxErr, sumHit / sc.length];
  };

  const N = 4 * Np;
  let bestErr = Infinity;
  let bestS: number[] = [0, 1, 2];

  for (let i = 0; i < N - 2; i++) {
    for (let j = i + 1; j < N - 1; j++) {
      for (let k = j + 1; k < N; k++) {
        const S = [i, j, k];
        let e = 0;
        for (const H of sc) {
          const [re] = replay(c, H, S);
          if (re > e) e = re;
          if (e >= bestErr) break;
        }
        if (e < bestErr) {
          bestErr = e;
          bestS = S;
        }
      }
    }
  }

  const [e, idrate] = score(bestS);
  const [corner_err, corner_id] = score([0]);

  return {
    c,
    H: sc[1],
    best: bestS,
    err: e,
    idrate,
    corner_err,
    corner_id,
  };
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pearsonAbs(x: number[], y: number[]): number {
  const n = x.length;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    sx += x[i];
    sy += y[i];
  }
  const mx = sx / n;
  const my = sy / n;
  let num = 0;
  let dx2 = 0;
  let dy2 = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i] - mx;
    const dy = y[i] - my;
    num += dx * dy;
    dx2 += dx * dx;
    dy2 += dy * dy;
  }
  const denom = Math.sqrt(dx2 * dy2);
  return denom > 0 ? Math.abs(num / denom) : 0;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const frac = idx - lo;
  return sorted[lo] + frac * (sorted[hi] - sorted[lo]);
}

export function monte_carlo(c: PackConfig, n = 240): MonteCarloResult {
  const rg = mulberry32(7);
  const N = 4 * c.Np;
  const pk: number[] = [];
  const cols: number[][] = [[], [], [], []];

  for (let s = 0; s < n; s++) {
    const r25 = 0.018 + 0.012 * rg();
    const gs = 0.5 + rg();
    const ta = 30 + 10 * rg();
    const off = Array.from({ length: N }, () => 1 + 0.2 * (rg() - 0.5));
    const spread = Math.sqrt(
      off.reduce((acc, v) => acc + (v - 1) ** 2, 0) / N,
    );
    const res = sim(c, { R25: r25, gs, Ta: ta, off });
    pk.push(res.pk);
    cols[0].push(r25);
    cols[1].push(gs);
    cols[2].push(ta);
    cols[3].push(spread);
  }

  const sortedPk = [...pk].sort((a, b) => a - b);
  const names = ['R25', 'conductance', 'ambient', 'cell spread'];
  const sens: [string, number][] = names
    .map((nm, j): [string, number] => [nm, pearsonAbs(cols[j], pk)])
    .sort((a, b) => b[1] - a[1]);

  return {
    pk,
    med: percentile(sortedPk, 50),
    p95: percentile(sortedPk, 95),
    mx: sortedPk[sortedPk.length - 1],
    pex: pk.filter((v) => v > 60).length / pk.length,
    sens,
  };
}

function interp1D(x: number, xp: number[], fp: number[]): number {
  if (xp.length === 0) return 0;
  if (x <= xp[0]) return fp[0];
  if (x >= xp[xp.length - 1]) return fp[fp.length - 1];
  for (let i = 0; i < xp.length - 1; i++) {
    if (x >= xp[i] && x <= xp[i + 1]) {
      const denom = xp[i + 1] - xp[i];
      if (denom === 0) return fp[i];
      return fp[i] + ((x - xp[i]) / denom) * (fp[i + 1] - fp[i]);
    }
  }
  return fp[fp.length - 1];
}

export function calibrate(
  c: PackConfig,
  M: [number, number][],
): CalibrateResult {
  const Msorted = [...M].sort((a, b) => a[0] - b[0]);
  const mxT = Msorted[Msorted.length - 1][0];
  const mTimes = Msorted.map((r) => r[0]);
  const mTemps = Msorted.map((r) => r[1]);

  const resid = (R: number) => {
    const h = sim(c, { R25: R }).H;
    const tOut: number[] = [];
    const ym: number[] = [];
    const mm: number[] = [];
    for (let i = 0; i < h.t.length; i++) {
      if (h.t[i] <= mxT) {
        tOut.push(h.t[i]);
        ym.push(h.y[i][0]);
        mm.push(interp1D(h.t[i], mTimes, mTemps));
      }
    }
    return { t: tOut, ym, mm };
  };

  const rmseOf = (a: number[], b: number[]) => {
    if (a.length === 0) return 0;
    let s = 0;
    for (let i = 0; i < a.length; i++) {
      s += (a[i] - b[i]) ** 2;
    }
    return Math.sqrt(s / a.length);
  };

  const fit: [number, number][] = [];
  for (let R = 15; R <= 32; R++) {
    const { ym, mm } = resid(R / 1000);
    fit.push([R, rmseOf(ym, mm)]);
  }

  let best = fit[0];
  for (const item of fit) {
    if (item[1] < best[1]) best = item;
  }
  const ok = fit.filter((a) => a[1] <= best[1] + 0.5).map((a) => a[0]);

  const r0 = resid(c.R25);
  const r1 = resid(best[0] / 1000);

  return {
    best: best[0],
    rmse: best[1],
    rmse_before: rmseOf(r0.ym, r0.mm),
    lo: Math.min(...ok),
    hi: Math.max(...ok),
    t: r0.t,
    meas: r0.mm,
    before: r0.ym,
    after: r1.ym,
    fit,
  };
}

export function generateSyntheticCalibrationLog(c: PackConfig): [number, number][] {
  const N = 4 * c.Np;
  const off = Array.from({ length: N }, (_, i) => 1 + 0.1 * Math.sin(i * 5.3));
  const h = sim(c, { R25: 0.027, off }).H;
  const rg = mulberry32(3);
  return h.t.map((t, i) => [t, h.y[i][0] + 0.3 * (rg() - 0.5)]);
}

export function estimatorReplayAtStep(
  c: PackConfig,
  H: SimHistory,
  S: number[],
  stepIdx: number,
): number[] {
  const N = 4 * c.Np;
  let ob = new Array<number>(N).fill(c.Ta);
  let obp = c.Ta;
  const col = Array.from({ length: N }, (_, i) => i % 4);
  const idx = [0, 1, 2];

  for (let i = 0; i <= stepIdx; i++) {
    const q = new Array<number>(N);
    for (let cell = 0; cell < N; cell++) {
      q[cell] = (H.Ig[i][col[cell]] / c.Np) ** 2 * c.R25 * arrScalar(ob[cell]);
    }
    [ob, obp] = adv(ob, obp, q, c, c.Ta);
    const meas = S.map((si) => H.T[i][si]);
    ob = corr(ob, c, S, meas, idx);
  }
  return ob;
}
