"""Voltrix physics + AI-decision engine (Python port of the browser version).
Lumped 12-node thermal model, parallel current sharing, observer, FDI, sweeps, Monte Carlo, calibration."""
import math, itertools
from functools import lru_cache
import numpy as np

OS = [0, .05, .1, .2, .4, .6, .8, 1]
OV = [2.8, 3.3, 3.45, 3.55, 3.65, 3.85, 4.02, 4.2]
PATH = {'A': dict(g0=.015, gf=.045, gcc=.03, gpl=0, cx=0),
        'B': dict(g0=.015, gf=.045, gcc=.03, gpl=.2, gpa=.9, cpl=117, cx=0),
        'C': dict(g0=.015, gf=.06, gcc=.08, gpl=0, cx=36, lat=2520)}
BASE = dict(Np=3, Ta=35.0, P=500.0, R25=.022, Td0=50.0)
DT = 2


def arr(T):
    return np.exp(1200 * (1 / (np.asarray(T) + 273.15) - 1 / 298.15))


def med(a):
    return sorted(a)[len(a) >> 1] if len(a) else 0.0


@lru_cache(None)
def geom(Np):
    N = 4 * Np
    A = np.zeros((N, N)); ex = np.zeros(N); xy = []
    for i in range(N):
        r, c = divmod(i, 4); xy.append((c, r))
        ex[i] = (r == 0) + (r == Np - 1) + (c == 0) + (c == 3)
        for j, ok in ((i - 1, c > 0), (i + 1, c < 3), (i - 4, r > 0), (i + 4, r < Np - 1)):
            if ok: A[i, j] = 1
    xy = np.array(xy, float)
    D = np.linalg.norm(xy[:, None] - xy[None], axis=2)
    return dict(N=N, A=A, deg=A.sum(1), ex=ex, off=1 + .04 * np.sin(np.arange(N) * 12.99 + 1.3), W=np.exp(-D / 1.2))


def auto_sensors(Np):
    g = geom(Np)
    return sorted(range(g['N']), key=lambda i: (g['ex'][i], i))[:3]


def mk(path, **o):
    c = dict(BASE); c.update(o); c['path'] = path; c['est'] = path != 'A'
    c['sens'] = [0] if path == 'A' else (o.get('sens') or auto_sensors(c['Np']))
    return c


def adv(T, Tp, q, c, Ta, gs=1.0):
    p = PATH[c['path']]; g = geom(c['Np'])
    C = 39.4 + p['cx'] + (p.get('lat', 0) / 6) * ((T > 44) & (T < 50))
    f = q + (p['g0'] + p['gf'] * g['ex']) * gs * (Ta - T) + p['gcc'] * gs * (g['A'] @ T - g['deg'] * T)
    if p['gpl']:
        f = f + p['gpl'] * gs * (Tp - T)
        Tp = Tp + (-p['gpa'] * gs * (Tp - Ta) + p['gpl'] * gs * np.sum(T - Tp)) / p['cpl'] * DT
    return T + f / C * DT, Tp


def corr(ob, c, S, y, idx):
    W = geom(c['Np'])['W']; s = [S[k] for k in idx]
    inn = np.array([y[k] for k in idx]) - ob[s]
    a = W[:, s] @ inn; w = W[:, s].sum(1)
    return ob + .25 * a / np.maximum(1, w)


def ocv(soc):
    return np.interp(np.clip(soc, 0, 1), OS, OV)


def sim(c, off=None, R25=None, Ta=None, gs=1.0, fault=None, ft=150, nofdi=False):
    Np = c['Np']; N = 4 * Np; g = geom(Np); S = list(c['sens'])
    Ta = c['Ta'] if Ta is None else Ta
    off = g['off'] if off is None else np.asarray(off)
    R25 = c['R25'] if R25 is None else R25
    T = np.full(N, Ta); Tp = Ta; ob = T.copy(); obp = Ta; o0 = T.copy(); o0p = Ta; soc = np.full(N, .98)
    fl = [dict(bad=0, fz=0, rs=0, prev=None, hold=None) for _ in S]
    Igp = np.full(4, c['P'] / 4 / 3.9); colidx = np.arange(N) % 4
    E = pk = spr = Imax = 0.0; sensPk = -1e9; minP = c['P']; Td0 = c['Td0']
    ev = []; cm = 0; r0 = None; limp = 0; lastY = None; t = 0
    H = dict(t=[], T=[], Ig=[], mx=[], me=[], y=[], E=[])
    while t < 4000:
        act = fault is not None and t >= ft
        y = np.array([T[i] + .12 * math.sin(t * .37 + k * 5.1) for k, i in enumerate(S)])
        if act:
            k, ty = fault['k'], fault['type']
            if ty == 'open': y[k] = -40
            elif ty == 'stuck':
                if fl[k]['hold'] is None: fl[k]['hold'] = y[k]
                y[k] = fl[k]['hold']
            elif ty == 'drift': y[k] -= .06 * (t - ft)
            elif ty == 'dropout' and lastY is not None: y = lastY.copy()
        lastY = y.copy()
        qn = (Igp[colidx] / Np) ** 2 * c['R25'] * arr(ob)
        ob, obp = adv(ob, obp, qn, c, Ta)
        q0 = (Igp[colidx] / Np) ** 2 * c['R25'] * arr(o0)
        o0, o0p = adv(o0, o0p, q0, c, Ta)
        if c['est'] and not nofdi:
            valid = [k for k in range(len(S)) if not fl[k]['bad']]
            r = [y[k] - o0[S[k]] for k in valid]; md = med(r)
            if t == 60: r0 = md
            for m, k in enumerate(valid):
                f = fl[k]; v = y[k]; why = ''
                if v < -20 or v > 110: why = 'range check'
                else:
                    f['fz'] = f['fz'] + 1 if (f['prev'] is not None and abs(v - f['prev']) < .003) else 0
                    f['rs'] = f['rs'] + 1 if (len(r) > 1 and abs(r[m] - md) > 5) else 0
                    if f['fz'] >= 8: why = 'frozen-value check'
                    elif f['rs'] >= 6: why = 'residual outlier vs peers (observer bank)'
                f['prev'] = v
                if why: f['bad'] = 1; ev.append((t, f'NTC{k+1} flagged by {why}, isolated'))
            cm = cm + 1 if (r0 is not None and valid and md - r0 > 4) else 0
            if cm == 8:
                Td0 -= 5; ev.append((t, 'Common-mode residual on all sensors: process fault (e.g. cooling loss). Derating brought forward 5 °C'))
        vv = [k for k in range(len(S)) if not fl[k]['bad']]
        if c['est'] and vv: ob = corr(ob, c, S, y, vv)
        Pw = c['P']; fac = 1.0
        if c['est']:
            Th = ob.max(); sig = 1.5 + (len(S) - len(vv)) * 1.2
            fac = min(1, max(0, (60 - Th) / (60 - Td0)))
            if len(vv) < len(S) and (not vv or Th + 2 * sig >= 58):
                if not limp: limp = 1; ev.append((t, 'Sufficiency check failed: remaining sensors cannot bound the hottest cell. Limp mode, 30 % power'))
                fac = min(fac, .3)
            Pw = c['P'] * fac
        elif max([y[k] for k in vv] or [-1e9]) >= 60: break
        R = R25 * off * arr(T)
        if act and fault['type'] == 'rrise': R[fault['cell']] *= 1.5
        Rm = R.reshape(Np, 4); ov = ocv(soc).reshape(Np, 4)
        Rg = 1 / (1 / Rm).sum(0); Oe = (ov / Rm).sum(0) * Rg; d = Oe ** 2 - Rg * Pw
        if (d < 0).any(): break
        Ig = (Oe - np.sqrt(d)) / (2 * Rg); Vg = Oe - Ig * Rg
        if (Vg < 3).any(): break
        Igp = Ig; I = ((ov - Vg) / Rm).ravel(); q = I ** 2 * R; soc = soc - I * DT / 9000; Imax = max(Imax, I.max())
        E += Pw * DT / 3600; minP = min(minP, Pw)
        T, Tp = adv(T, Tp, q, c, Ta, gs * .25 if (act and fault['type'] == 'cool') else gs)
        mx = T.max(); pk = max(pk, mx); spr = max(spr, mx - T.min()); sensPk = max(sensPk, y[0])
        H['t'].append(t); H['T'].append(T.copy()); H['Ig'].append(Igp.copy()); H['mx'].append(mx); H['me'].append(ob.max()); H['y'].append(y.copy()); H['E'].append(ob.copy())
        if fac <= 0: break
        t += DT
    for k in H: H[k] = np.array(H[k])
    return dict(E=E, pk=pk, spr=spr, Imax=Imax, minP=minP, dur=t, sensPk=sensPk, H=H, ev=ev)


def chg(c):
    g = geom(c['Np']); T = np.full(g['N'], c['Ta']); Tp = c['Ta']; pk = c['Ta']
    for t in range(0, 3300, 2):
        I = 4 if t < 1800 else 4 * math.exp(-(t - 1800) / 700)
        R = (g['off'] * arr(T)).reshape(-1, 4); m = (1 / R).mean(0)
        q = (2 * (I / (R * m)) ** 2 * R * c['R25']).ravel()
        T, Tp = adv(T, Tp, q, c, c['Ta']); pk = max(pk, T.max())
    return dict(pk=pk, rapid=pk <= 45, min=60 if pk <= 45 else 180)


def bom(c):
    N = 4 * c['Np']; p = c['path']
    return 200 * N + (350 if p == 'A' else 700) + 600 + (330 if p == 'B' else 0) + (60 * N if p == 'C' else 0)


def mass(c):
    N = 4 * c['Np']; p = c['path']
    return .0438 * N + .2544 + (.15 if p == 'B' else 0) + (.018 * N if p == 'C' else 0)


def vol(c):
    f = c['Np'] / 3; p = c['path']
    return .46 * f + (.04 if p == 'B' else 0) + (.19 * f if p == 'C' else 0)


_EC = {}
def evaluate(c):
    k = repr(sorted((a, tuple(b) if isinstance(b, list) else b) for a, b in c.items()))
    if k not in _EC:
        r = sim(c); r['ch'] = chg(c); r['bom'] = bom(c); r['mass'] = mass(c); r['vol'] = vol(c); _EC[k] = r
    return _EC[k]


def reqs(c, r):
    s = lambda ok, w=False: 'ok' if ok and not w else ('warn' if ok else 'bad')
    return [
        ('R1', 'Delivered energy ≥ 100 Wh', f"{r['E']:.1f} Wh", s(r['E'] >= 100)),
        ('R2', 'Pack 12–16.8 V, < 60 V', '4S, 16.8 V max', 'ok'),
        ('R3', '500 W for ≥ 10 min', f"{r['minP']:.0f} W min", 'bad' if r['dur'] < 600 else ('ok' if r['minP'] >= c['P'] - 1 else 'warn')),
        ('R4', 'Cell T ≤ 60 °C discharge, ≤ 45 °C charge', f"{r['pk']:.1f} / {r['ch']['pk']:.1f} °C", 'bad' if r['pk'] > 60 else ('warn' if r['pk'] > 55 or (r['ch']['rapid'] and r['ch']['pk'] > 43) else 'ok')),
        ('R5', 'Cell current ≤ 20 A', f"{r['Imax']:.1f} A", s(r['Imax'] <= 20)),
        ('R6', 'Cell voltage 2.5–4.2 V (cut-off 3.0 V)', '3.0 V cut-off', 'ok'),
        ('R7', 'Charge time ≤ 90 min', 'rapid ≈ 60 min' if r['ch']['rapid'] else 'standard ≈ 180 min', ('warn' if r['ch']['pk'] > 43 else 'ok') if r['ch']['rapid'] else 'bad'),
        ('R8', 'Mass ≤ 1.0 kg, volume ≤ 0.7 L', f"{r['mass']:.2f} kg, {r['vol']:.2f} L", 'bad' if r['mass'] > 1 or r['vol'] > .7 else ('warn' if r['mass'] > .97 or r['vol'] > .63 else 'ok')),
        ('R9', 'BOM ≤ ₹4,500 (placeholder prices)', f"₹{r['bom']:,}", 'bad' if r['bom'] > 4500 else ('warn' if r['bom'] > 4400 else 'ok')),
        ('R10', 'Protection functions', 'estimator-driven derating' if c['est'] else 'fixed cut-offs, sensor not representative', 'ok' if c['est'] else 'warn')]


def conflicts(c, r, calibrated=False):
    rep = c['est'] or abs(r['pk'] - r['sensPk']) <= 3
    return [
        ('C1', 'Hottest cell covered by a sensor or estimator', 'ok' if rep else 'bad', 'Covered by the estimator' if c['est'] else (f"Sensor tracks hottest cell" if rep else f"Sensor reads {r['sensPk']:.1f} °C, hottest cell reaches {r['pk']:.1f} °C")),
        ('C2', 'Per-cell current ≤ rated 20 A', 'ok' if r['Imax'] <= 20 else 'bad', f"Peak {r['Imax']:.1f} A"),
        ('C3', 'Charge temperature ≤ 45 °C for chosen profile', 'ok' if r['ch']['rapid'] else 'bad', f"Rapid 4 A peak {r['ch']['pk']:.1f} °C" + ('' if r['ch']['rapid'] else ': not allowed, falls back to 1.25 A')),
        ('C4', 'Unit and range check of library values', 'ok' if .015 <= c['R25'] <= .03 else 'bad', f"R₂₅ {c['R25']*1000:.1f} mΩ (allowed 15–30)"),
        ('C5', 'BMS cut-off inside datasheet window', 'warn', '3.0 V cut-off vs 2.5 V minimum: documented design margin'),
        ('C6', 'Remaining sensors bound the hottest cell under fault', 'ok' if len(c['sens']) >= 3 and c['est'] else 'bad', '3 sensors plus estimator survive loss of one NTC' if c['est'] else 'After NTC loss the hotspot is unbounded: derate'),
        ('C7', 'Safety result built on unvalidated assumption', 'ok' if calibrated else 'warn', 'R₂₅ calibrated from bench data' if calibrated else 'R4 uses an assumed R₂₅: unvalidated')]


def sweep(P, Ta, R25):
    out = []
    for Np in (2, 3, 4, 5):
        for p in 'ABC':
            for Td in ([50] if p == 'A' else [45, 50, 55]):
                c = mk(p, Np=Np, P=P, Ta=Ta, R25=R25, Td0=float(Td)); r = evaluate(c)
                feas = r['E'] >= 100 and r['Imax'] <= 20 and r['bom'] <= 4500 and r['mass'] <= 1 and r['vol'] <= .7 and r['pk'] <= 60 and r['ch']['rapid']
                out.append(dict(id=f"{Np}P {p}" + ('' if p == 'A' else f" Td0={Td}"), Np=Np, p=p, Td=Td, feas=feas, pk=r['pk'], bom=r['bom'], mass=r['mass'], E=r['E'], tch=r['ch']['min'], I=r['Imax']))
    fe = [o for o in out if o['feas']]; key = lambda o: (o['pk'], o['bom'], o['mass'], o['tch'])
    for a in out:
        a['par'] = a['feas'] and not any(b is not a and all(x <= y for x, y in zip(key(b), key(a))) and any(x < y for x, y in zip(key(b), key(a))) for b in fe)
    return out


def replay(c, H, S):
    N = 4 * c['Np']; ob = np.full(N, c['Ta']); obp = c['Ta']; idx = list(range(len(S))); er = 0.0; hit = n = 0; col = np.arange(N) % 4
    for k in range(len(H['t'])):
        ob, obp = adv(ob, obp, (H['Ig'][k][col] / c['Np']) ** 2 * c['R25'] * arr(ob), c, c['Ta'])
        ob = corr(ob, c, S, H['T'][k][S], idx)
        mt, me = H['T'][k].max(), ob.max(); er = max(er, abs(me - mt))
        if k > 50: n += 1; hit += int(ob.argmax() == H['T'][k].argmax())
    return er, hit / max(n, 1)


def planner(Np):
    c = mk('B', Np=Np, Td0=50.0, Ta=35.0, P=500.0, R25=.022); c['est'] = False; c['sens'] = [0]
    sc = [sim(c, R25=R, off=1 + .1 * np.sin(np.arange(4 * Np) * (7 + i * 3.1) + i))['H'] for i, R in enumerate([.018, .022, .026, .030])]
    score = lambda S: (max(replay(c, H, S)[0] for H in sc), float(np.mean([replay(c, H, S)[1] for H in sc])))
    best = None
    for S in itertools.combinations(range(4 * Np), 3):
        e = max(replay(c, H, list(S))[0] for H in sc)
        if best is None or e < best[0]: best = (e, list(S))
    e, ids = best; _, idr = score(best[1]); ce, cid = score([0])
    return dict(c=c, H=sc[1], best=best[1], err=e, idrate=idr, corner_err=ce, corner_id=cid)


def monte_carlo(c, n=240):
    rg = np.random.default_rng(7); g = geom(c['Np']); X = []
    for _ in range(n):
        p = [.018 + .012 * rg.random(), .5 + rg.random(), 30 + 10 * rg.random()]; off = 1 + .2 * (rg.random(4 * c['Np']) - .5)
        X.append((sim(c, R25=p[0], gs=p[1], Ta=p[2], off=off)['pk'], p + [float(np.sqrt(np.mean((off - 1) ** 2)))]))
    pk = np.array([x[0] for x in X]); P = np.array([x[1] for x in X])
    sens = {nm: abs(np.corrcoef(P[:, j], pk)[0, 1]) for j, nm in enumerate(['R25', 'conductance', 'ambient', 'cell spread'])}
    return dict(pk=pk, med=float(np.median(pk)), p95=float(np.percentile(pk, 95)), mx=float(pk.max()), pex=float((pk > 60).mean()), sens=dict(sorted(sens.items(), key=lambda a: -a[1])))


def calibrate(c, M):
    """M: array of (t_s, T_ntc1). Grid least squares on R25 (15..32 mOhm)."""
    M = np.asarray(M, float); fit = []
    def resid(R):
        h = sim(c, R25=R)['H']; m = h['t'] <= M[-1, 0]
        return h['t'][m], h['y'][m, 0], np.interp(h['t'][m], M[:, 0], M[:, 1])
    for R in range(15, 33):
        t, ym, mm = resid(R / 1000); fit.append((R, float(np.sqrt(np.mean((ym - mm) ** 2)))))
    best = min(fit, key=lambda a: a[1]); ok = [a[0] for a in fit if a[1] <= best[1] + .5]
    t0, y0, m0 = resid(c['R25']); t1, y1, _ = resid(best[0] / 1000)
    return dict(best=best[0], rmse=best[1], rmse_before=float(np.sqrt(np.mean((y0 - m0) ** 2))), lo=min(ok), hi=max(ok), t=t0, meas=m0, before=y0, after=y1, fit=fit)
