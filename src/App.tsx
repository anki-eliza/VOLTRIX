import { useMemo, useState, type ChangeEvent } from 'react';
import type { Data, Layout } from 'plotly.js';
import { PlotlyChart } from './components/PlotlyChart';
import * as E from './engine';
import type {
  DesignPath,
  EvalResult,
  FaultType,
  MonteCarloResult,
  PackConfig,
  PlannerResult,
  SimResult,
  StatusLevel,
  SweepCandidate,
} from './engine';
import {
  parseHardwareCsv,
  runDigitalTwinCsvComparison,
  runSyntheticReplayTwin,
  type DigitalTwinResult,
  type ParsedHardwareDataset,
  type ProvenanceLabel,
} from './hardwareTwin';

const COL: Record<DesignPath, string> = {
  A: '#e8663d',
  B: '#0b84d8',
  C: '#6b4fc0',
};

const NAME: Record<DesignPath, string> = {
  A: 'Baseline (plastic holder, 1 corner NTC)',
  B: 'Aluminium spreader, 3 NTCs, derating',
  C: 'PCM-graphite, 3 NTCs, derating',
};

const MODULES = [
  { id: 'overview', label: '1. Overview' },
  { id: 'design', label: '2. Design Studio' },
  { id: 'compare', label: '3. Design Comparison' },
  { id: 'optimiser', label: '4. Design Optimiser' },
  { id: 'estimator', label: '5. Thermal Estimator' },
  { id: 'risk', label: '6. Risk Analysis' },
  { id: 'faults', label: '7. Fault Injection Lab' },
  { id: 'conflicts', label: '8. Conflict Checker' },
  { id: 'digital_twin', label: '9. Digital Twin & Cal' },
  { id: 'hardware', label: '10. Hardware Explorer' },
] as const;

type ModuleId = (typeof MODULES)[number]['id'];

const FAULT_TYPES: Record<FaultType, string> = {
  open: 'NTC open circuit',
  stuck: 'NTC stuck value',
  drift: 'NTC drifting low',
  cool: 'Cooling loss',
  rrise: 'Cell resistance rise ×1.5 (cell 6)',
  dropout: 'Logger dropout',
};

function makeHeatmap(
  c: PackConfig,
  T: number[],
  S: number[],
): { data: Data[]; layout: Partial<Layout> } {
  const Z: number[][] = [];
  const txt: string[][] = [];
  const sensSet = new Set(S);
  for (let i = 0; i < c.Np; i++) {
    const zRow: number[] = [];
    const tRow: string[] = [];
    for (let j = 0; j < 4; j++) {
      const idx = i * 4 + j;
      const val = T[idx] ?? c.Ta;
      zRow.push(val);
      tRow.push(`${idx + 1}${sensSet.has(idx) ? ' ●' : ''}<br>${val.toFixed(1)}°`);
    }
    Z.push(zRow);
    txt.push(tRow);
  }

  const data: Data[] = [
    {
      type: 'heatmap',
      z: Z,
      text: txt as unknown as string[],
      texttemplate: '%{text}',
      colorscale: 'Turbo',
      zmin: c.Ta,
      zmax: 70,
      showscale: true,
      colorbar: { tickfont: { color: '#94A3B8', size: 10 }, thickness: 12 },
    },
  ];

  const layout: Partial<Layout> = {
    yaxis: { autorange: 'reversed', visible: false },
    xaxis: { visible: false },
    height: 70 * c.Np + 50,
    margin: { l: 8, r: 24, t: 8, b: 8 },
  };

  return { data, layout };
}

function StatusBadge({ status }: { status: StatusLevel }) {
  if (status === 'ok') {
    return (
      <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono-num text-[11px] text-emerald-400">
        PASS
      </span>
    );
  }
  if (status === 'warn') {
    return (
      <span className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-mono-num text-[11px] text-amber-300">
        MARGINAL
      </span>
    );
  }
  return (
    <span className="rounded border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 font-mono-num text-[11px] text-rose-400">
      FAIL
    </span>
  );
}

function ProvenanceBadge({ label }: { label: ProvenanceLabel }) {
  const cls =
    label === 'Measured'
      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
      : label === 'Calibrated'
        ? 'border-[#00D4FF]/40 bg-[#00D4FF]/10 text-[#00D4FF]'
        : label === 'Model-generated'
          ? 'border-[#8B5CF6]/40 bg-[#8B5CF6]/10 text-violet-300'
          : label === 'Assumed'
            ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
            : 'border-slate-600 bg-slate-800 text-slate-400';
  return (
    <span className={`rounded border px-1.5 py-0.5 font-mono-num text-[10px] ${cls}`}>
      {label}
    </span>
  );
}

function downloadCsv(filename: string, csvText: string) {
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function App() {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [activeModule, setActiveModule] = useState<ModuleId>('overview');

  const [projectName] = useState('INR18650-25R Backup Pack (4S)');
  const [keyDesign, setKeyDesign] = useState<DesignPath>('A');
  const [Np, setNp] = useState<number>(3);
  const [P, setP] = useState<number>(500);
  const [Ta, setTa] = useState<number>(35);
  const [r25, setR25] = useState<number>(22.0);
  const [Td0, setTd0] = useState<number>(50);
  const [cal, setCal] = useState<boolean>(false);
  const [customS, setCustomS] = useState<number[] | null>(null);

  // Draft form state for Design Studio (so heavy sims only run on explicit "Run Simulation" or config commit)
  const [draftPath, setDraftPath] = useState<DesignPath>('A');
  const [draftNp, setDraftNp] = useState<number>(3);
  const [draftP, setDraftP] = useState<number>(500);
  const [draftTa, setDraftTa] = useState<number>(35);
  const [draftR25, setDraftR25] = useState<number>(22.0);
  const [draftTd0, setDraftTd0] = useState<number>(50);

  const [selectedCompareArchs, setSelectedCompareArchs] = useState<DesignPath[]>(['A', 'B', 'C']);
  const [sweepRes, setSweepRes] = useState<SweepCandidate[] | null>(null);
  const [plannerRes, setPlannerRes] = useState<PlannerResult | null>(null);
  const [estStep, setEstStep] = useState<number>(0);
  const [mcRes, setMcRes] = useState<Record<DesignPath, MonteCarloResult> | null>(null);

  const [faultType, setFaultType] = useState<FaultType>('open');
  const [faultNtc, setFaultNtc] = useState<number>(0);
  const [faultCell, setFaultCell] = useState<number>(5);
  const [faultRes, setFaultRes] = useState<{
    on: SimResult;
    off: SimResult;
    ok: SimResult;
  } | null>(null);

  const [hardwareDataset, setHardwareDataset] = useState<ParsedHardwareDataset | null>(null);
  const [hwError, setHwError] = useState<string | null>(null);
  const [hwTMin, setHwTMin] = useState<string>('');
  const [hwTMax, setHwTMax] = useState<string>('');
  const [hwChannels, setHwChannels] = useState<string[]>([
    'terminal_voltage_V_model',
    'load_current_A',
    'T1_C_model',
  ]);

  const [twinRes, setTwinRes] = useState<DigitalTwinResult | null>(null);
  const [twinError, setTwinError] = useState<string | null>(null);
  const [mapTimeCol, setMapTimeCol] = useState('sample_min');
  const [mapTempCol, setMapTempCol] = useState('T1_C_model');
  const [mapVoltCol, setMapVoltCol] = useState('terminal_voltage_V_model');
  const [mapCurrCol, setMapCurrCol] = useState('load_current_A');

  const cfg = useMemo(() => {
    return (k?: DesignPath): PackConfig => {
      const path = k ?? keyDesign;
      const c = E.mk(path, {
        Np,
        P,
        Ta,
        R25: r25 / 1000,
        Td0,
      });
      if (c.est && customS && Math.max(...customS) < 4 * Np) {
        c.sens = customS;
      }
      return c;
    };
  }, [keyDesign, Np, P, Ta, r25, Td0, customS]);

  const currentCfg = useMemo(() => cfg(), [cfg]);
  const currentRun = useMemo(() => E.evaluate(currentCfg), [currentCfg]);
  const currentReqs = useMemo(() => E.reqs(currentCfg, currentRun), [currentCfg, currentRun]);

  const powerAndEnergy = useMemo(() => {
    const H = currentRun.H;
    const powerW: number[] = [];
    const energyWh: number[] = [];
    let runningE = 0;
    for (let i = 0; i < H.t.length; i++) {
      let pw = currentCfg.P;
      if (currentCfg.est) {
        const fac = Math.min(1, Math.max(0, (60 - H.me[i]) / (60 - currentCfg.Td0)));
        pw = currentCfg.P * fac;
      }
      powerW.push(pw);
      runningE += (pw * E.DT) / 3600;
      energyWh.push(runningE);
    }
    return { powerW, energyWh };
  }, [currentRun, currentCfg]);

  const compareRuns = useMemo(() => {
    const out = {} as Record<DesignPath, { c: PackConfig; r: EvalResult }>;
    for (const k of ['A', 'B', 'C'] as DesignPath[]) {
      const c = cfg(k);
      out[k] = { c, r: E.evaluate(c) };
    }
    return out;
  }, [cfg]);

  const peakHeatmap = useMemo(() => {
    const H = currentRun.H;
    let maxIdx = 0;
    let maxVal = -Infinity;
    for (let i = 0; i < H.mx.length; i++) {
      if (H.mx[i] > maxVal) {
        maxVal = H.mx[i];
        maxIdx = i;
      }
    }
    return makeHeatmap(currentCfg, H.T[maxIdx] ?? [], currentCfg.sens);
  }, [currentCfg, currentRun]);

  const estimatorCharts = useMemo(() => {
    if (!plannerRes || plannerRes.c.Np !== Np) return null;
    const H = plannerRes.H;
    const clampedK = Math.min(Math.max(0, estStep), H.t.length - 1);
    const ob = E.estimatorReplayAtStep(plannerRes.c, H, plannerRes.best, clampedK);
    let maxErr = 0;
    for (let i = 0; i < ob.length; i++) {
      maxErr = Math.max(maxErr, Math.abs(H.T[clampedK][i] - ob[i]));
    }
    return {
      k: clampedK,
      tSec: H.t[clampedK],
      maxErr,
      trueHeat: makeHeatmap(plannerRes.c, H.T[clampedK], plannerRes.best),
      estHeat: makeHeatmap(plannerRes.c, ob, plannerRes.best),
    };
  }, [plannerRes, Np, estStep]);

  const applyConfiguration = (
    nextPath: DesignPath,
    nextNp: number,
    nextP: number,
    nextTa: number,
    nextR25: number,
    nextTd0: number,
  ) => {
    setKeyDesign(nextPath);
    setNp(nextNp);
    setP(nextP);
    setTa(nextTa);
    if (Math.abs(nextR25 - r25) > 1e-6) {
      setCal(false);
    }
    setR25(nextR25);
    setTd0(nextTd0);

    setDraftPath(nextPath);
    setDraftNp(nextNp);
    setDraftP(nextP);
    setDraftTa(nextTa);
    setDraftR25(nextR25);
    setDraftTd0(nextTd0);
  };

  const handleExportSimulationCsv = () => {
    const H = currentRun.H;
    const ntcCols = currentCfg.sens.map((_, idx) => `NTC${idx + 1}_C`);
    const lines = [['t_s', 'hottest_true_C', 'estimator_hottest_C', ...ntcCols].join(',')];
    for (let i = 0; i < H.t.length; i++) {
      lines.push(
        [
          H.t[i],
          H.mx[i].toFixed(4),
          H.me[i].toFixed(4),
          ...H.y[i].map((v) => v.toFixed(4)),
        ].join(','),
      );
    }
    downloadCsv(`voltrix_${keyDesign}_${Np}P_sim.csv`, lines.join('\n'));
  };

  const handleHardwareFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    setHwError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseHardwareCsv(text, file.name);
      setHardwareDataset(parsed);
      if (parsed.columns.includes('sample_min')) setMapTimeCol('sample_min');
      else if (parsed.columns.includes('t_s')) setMapTimeCol('t_s');
      if (parsed.columns.includes('T1_C_model')) setMapTempCol('T1_C_model');
      else if (parsed.columns.includes('T_ntc1')) setMapTempCol('T_ntc1');
      if (parsed.columns.includes('terminal_voltage_V_model')) {
        setMapVoltCol('terminal_voltage_V_model');
      }
      if (parsed.columns.includes('load_current_A')) setMapCurrCol('load_current_A');
    } catch (err) {
      setHwError(err instanceof Error ? err.message : 'Failed to parse CSV.');
    }
  };

  const filteredHardwareRows = useMemo(() => {
    if (!hardwareDataset) return [];
    const tCol = hardwareDataset.columns.includes('sample_min')
      ? 'sample_min'
      : hardwareDataset.columns.includes('t_s')
        ? 't_s'
        : hardwareDataset.columns[0];
    const mn = hwTMin.trim() === '' ? -Infinity : Number(hwTMin);
    const mx = hwTMax.trim() === '' ? Infinity : Number(hwTMax);
    return hardwareDataset.rows.filter((r) => {
      const tv = Number(r[tCol]);
      return Number.isFinite(tv) ? tv >= mn && tv <= mx : true;
    });
  }, [hardwareDataset, hwTMin, hwTMax]);

  const reqCounts = useMemo(() => {
    let ok = 0;
    let warn = 0;
    let bad = 0;
    for (const [, , , s] of currentReqs) {
      if (s === 'ok') ok++;
      else if (s === 'warn') warn++;
      else bad++;
    }
    return { ok, warn, bad };
  }, [currentReqs]);

  return (
    <div className="flex min-h-screen bg-[#080D18] text-[#F1F5F9]">
      {/* Persistent Collapsible Sidebar */}
      <aside
        className={`hidden shrink-0 flex-col border-r border-slate-800/80 bg-[#0D1524] transition-all duration-200 lg:flex ${
          sidebarOpen ? 'w-64' : 'w-16'
        }`}
      >
        <div className="flex h-14 items-center justify-between border-b border-slate-800/80 px-3.5">
          <button
            type="button"
            onClick={() => setActiveModule('overview')}
            className="flex cursor-pointer items-center gap-2.5 overflow-hidden text-left"
          >
            <svg className="h-7 w-7 shrink-0 text-[#00D4FF]" viewBox="0 0 28 28" fill="none">
              <rect x="3" y="7" width="19" height="14" rx="2.5" stroke="currentColor" strokeWidth="1.8" />
              <path d="M22 11h2.5a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H22" stroke="currentColor" strokeWidth="1.8" />
              <path d="M12.5 10.5L9.5 14h3.5l-1 3.5 3.5-4H12l.5-3z" fill="#8B5CF6" />
            </svg>
            {sidebarOpen && (
              <div className="leading-tight">
                <div className="text-sm font-bold tracking-wider text-slate-100">VOLTRIX</div>
                <div className="text-[10px] tracking-wide text-[#00D4FF]">
                  Design. Simulate. Validate.
                </div>
              </div>
            )}
          </button>
          <button
            type="button"
            onClick={() => setSidebarOpen((v) => !v)}
            className="cursor-pointer rounded border border-slate-700/70 px-1.5 py-0.5 text-xs text-slate-400 hover:text-white"
            title="Collapse sidebar"
          >
            {sidebarOpen ? '«' : '»'}
          </button>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto px-2 py-3 text-sm">
          {MODULES.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setActiveModule(m.id)}
              className={`flex w-full cursor-pointer items-center gap-2.5 rounded-md px-3 py-2 text-left transition-colors ${
                activeModule === m.id
                  ? 'border border-[#00D4FF]/30 bg-[#18263A] text-[#00D4FF]'
                  : 'border border-transparent text-slate-400 hover:bg-[#121E30] hover:text-slate-100'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  activeModule === m.id ? 'bg-[#00D4FF]' : 'bg-slate-600'
                }`}
              />
              {sidebarOpen && <span className="truncate">{m.label}</span>}
            </button>
          ))}
        </nav>

        {sidebarOpen && (
          <div className="space-y-1.5 border-t border-slate-800/80 p-3 text-xs text-slate-400">
            <div className="flex justify-between">
              <span>Active Pack</span>
              <span className="font-mono-num text-slate-200">
                4S{Np}P · Arch {keyDesign}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Load / Ambient</span>
              <span className="font-mono-num text-slate-200">
                {P} W · {Ta} °C
              </span>
            </div>
            <div className="flex justify-between">
              <span>R₂₅</span>
              <span className="font-mono-num text-slate-200">{r25.toFixed(1)} mΩ</span>
            </div>
          </div>
        )}
      </aside>

      {/* Main Content Shell */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar */}
        <header className="sticky top-0 z-20 flex min-h-14 flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 bg-[#0D1524]/95 px-4 py-2 backdrop-blur lg:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="cursor-pointer rounded border border-slate-700 px-2.5 py-1 text-xs text-slate-300 lg:hidden"
            >
              Menu
            </button>
            <div>
              <span className="text-[11px] uppercase tracking-wider text-slate-400">Project</span>
              <span className="ml-2 text-sm font-semibold text-slate-100">{projectName}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded border border-slate-700 bg-[#121E30] px-2.5 py-1 font-mono-num text-slate-300">
              Arch {keyDesign} · 4S{Np}P
            </span>
            <span
              className={`rounded border px-2.5 py-1 font-mono-num ${
                cal
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                  : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
              }`}
            >
              {cal ? `R25 Calibrated (${r25.toFixed(1)} mΩ)` : `R25 Assumed (${r25.toFixed(1)} mΩ)`}
            </span>
            <span className="rounded border border-[#00D4FF]/30 bg-[#00D4FF]/10 px-2.5 py-1 font-mono-num text-[#00D4FF]">
              Simulation Ready
            </span>
            <button
              type="button"
              onClick={handleExportSimulationCsv}
              className="cursor-pointer rounded border border-slate-600 bg-[#18263A] px-3 py-1 font-medium text-slate-100 hover:bg-slate-700"
            >
              Export CSV
            </button>
          </div>
        </header>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="grid grid-cols-2 gap-1 border-b border-slate-800 bg-[#0D1524] px-4 py-2 text-xs lg:hidden">
            {MODULES.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  setActiveModule(m.id);
                  setMobileMenuOpen(false);
                }}
                className={`rounded px-2 py-1.5 text-left ${
                  activeModule === m.id ? 'bg-[#18263A] text-[#00D4FF]' : 'text-slate-300'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        )}

        <main className="flex-1 space-y-5 p-4 lg:p-6">
          {/* MODULE 1: OVERVIEW */}
          {activeModule === 'overview' && (
            <div className="space-y-5">
              <div className="flex flex-col justify-between gap-2 md:flex-row md:items-end">
                <div>
                  <h1 className="text-2xl font-bold text-slate-100">Engineering System Overview</h1>
                  <p className="text-sm text-slate-400">
                    {NAME[keyDesign]} · Predictions from 12-node (4S{Np}P) lumped thermal-electrical
                    engine ({cal ? 'R25 calibrated' : 'R25 assumed'}).
                  </p>
                </div>
                <div className="font-mono-num text-xs text-slate-400">
                  Requirements: <span className="text-emerald-400">{reqCounts.ok} PASS</span> ·{' '}
                  <span className="text-amber-400">{reqCounts.warn} MARGINAL</span> ·{' '}
                  <span className="text-rose-400">{reqCounts.bad} FAIL</span>
                </div>
              </div>

              <div className="voltrix-card grid grid-cols-2 gap-3 rounded-lg p-4 text-xs sm:grid-cols-4 lg:grid-cols-8">
                <div>
                  <div className="text-slate-400">Architecture</div>
                  <div className="mt-0.5 font-mono-num font-semibold text-[#00D4FF]">
                    Path {keyDesign}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">Series Cells</div>
                  <div className="mt-0.5 font-mono-num font-semibold">4S</div>
                </div>
                <div>
                  <div className="text-slate-400">Parallel Strings</div>
                  <div className="mt-0.5 font-mono-num font-semibold">
                    {Np}P ({4 * Np} cells)
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">Nominal Voltage</div>
                  <div className="mt-0.5 font-mono-num font-semibold">14.4 V</div>
                </div>
                <div>
                  <div className="text-slate-400">Pack Capacity</div>
                  <div className="mt-0.5 font-mono-num font-semibold">
                    {(Np * 2.5).toFixed(1)} Ah
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">Load Power</div>
                  <div className="mt-0.5 font-mono-num font-semibold">{P} W</div>
                </div>
                <div>
                  <div className="text-slate-400">Ambient</div>
                  <div className="mt-0.5 font-mono-num font-semibold">{Ta} °C</div>
                </div>
                <div>
                  <div className="text-slate-400">R₂₅ Status</div>
                  <div
                    className={`mt-0.5 font-mono-num font-semibold ${
                      cal ? 'text-emerald-400' : 'text-amber-400'
                    }`}
                  >
                    {cal ? 'Calibrated' : 'Assumed'}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                {[
                  ['Peak Cell Temp', `${currentRun.pk.toFixed(1)} °C`, 'Predicted'],
                  ['Max Cell Spread', `${currentRun.spr.toFixed(1)} K`, 'Predicted'],
                  ['Delivered Energy', `${currentRun.E.toFixed(1)} Wh`, 'Predicted'],
                  ['Min Delivered Power', `${currentRun.minP.toFixed(0)} W`, 'Predicted'],
                  ['Rapid-Charge Peak', `${currentRun.ch.pk.toFixed(1)} °C`, 'Predicted'],
                  ['Total BOM Cost', `₹${currentRun.bom.toLocaleString('en-IN')}`, 'Assumed'],
                  ['Pack Mass', `${currentRun.mass.toFixed(2)} kg`, 'Assumed'],
                  ['Pack Volume', `${currentRun.vol.toFixed(2)} L`, 'Assumed'],
                ].map(([label, val, prov]) => (
                  <div key={label} className="voltrix-card rounded-lg p-3.5">
                    <div className="flex items-center justify-between text-xs text-slate-400">
                      <span>{label}</span>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                        {prov}
                      </span>
                    </div>
                    <div className="mt-1.5 font-mono-num text-xl font-semibold text-slate-100">
                      {val}
                    </div>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="voltrix-card rounded-lg p-4">
                  <PlotlyChart
                    data={[
                      {
                        x: currentRun.H.t,
                        y: currentRun.H.mx,
                        type: 'scatter',
                        mode: 'lines',
                        name: 'Hottest cell (true)',
                        line: { color: '#EF4444' },
                      },
                      {
                        x: currentRun.H.t,
                        y: currentRun.H.y.map((row) => row[0]),
                        type: 'scatter',
                        mode: 'lines',
                        name: 'NTC 1 reading',
                        line: { dash: 'dash', color: '#94A3B8' },
                      },
                      ...(currentCfg.est
                        ? [
                            {
                              x: currentRun.H.t,
                              y: currentRun.H.me,
                              type: 'scatter' as const,
                              mode: 'lines' as const,
                              name: 'Estimator hottest',
                              line: { color: '#00D4FF' },
                            },
                          ]
                        : []),
                    ]}
                    layout={{
                      title: { text: 'Discharge Temperature Curve (°C)', font: { size: 13 } },
                      xaxis: { title: { text: 's' } },
                      yaxis: { title: { text: '°C' } },
                      height: 300,
                      margin: { t: 38, b: 40, l: 48, r: 16 },
                      shapes: [
                        {
                          type: 'line',
                          xref: 'paper',
                          x0: 0,
                          x1: 1,
                          y0: 60,
                          y1: 60,
                          line: { dash: 'dot', color: '#EF4444' },
                        },
                      ],
                    }}
                  />
                </div>
                <div className="voltrix-card rounded-lg p-4">
                  <div className="mb-2 text-xs font-semibold text-slate-300">
                    Peak Cell Temperature Heatmap (● = sensor)
                  </div>
                  <PlotlyChart data={peakHeatmap.data} layout={peakHeatmap.layout} />
                </div>
                <div className="voltrix-card rounded-lg p-4">
                  <PlotlyChart
                    data={[
                      {
                        x: currentRun.H.t,
                        y: powerAndEnergy.powerW,
                        type: 'scatter',
                        mode: 'lines',
                        name: 'Power (W)',
                        line: { color: '#8B5CF6' },
                      },
                      {
                        x: currentRun.H.t,
                        y: powerAndEnergy.energyWh,
                        type: 'scatter',
                        mode: 'lines',
                        name: 'Energy (Wh)',
                        yaxis: 'y2',
                        line: { color: '#10B981' },
                      },
                    ]}
                    layout={{
                      title: { text: 'Power Profile & Cumulative Energy Delivery', font: { size: 13 } },
                      xaxis: { title: { text: 's' } },
                      yaxis: { title: { text: 'W' } },
                      yaxis2: {
                        title: { text: 'Wh' },
                        overlaying: 'y',
                        side: 'right',
                        gridcolor: 'transparent',
                      },
                      height: 300,
                      margin: { t: 38, b: 40, l: 48, r: 48 },
                    }}
                  />
                </div>
                <div className="voltrix-card rounded-lg p-4">
                  <PlotlyChart
                    data={currentCfg.sens.map((_, idx) => ({
                      x: currentRun.H.t,
                      y: currentRun.H.y.map((row) => row[idx]),
                      type: 'scatter',
                      mode: 'lines',
                      name: `NTC ${idx + 1}`,
                    }))}
                    layout={{
                      title: { text: 'NTC Sensor Readings (°C)', font: { size: 13 } },
                      xaxis: { title: { text: 's' } },
                      yaxis: { title: { text: '°C' } },
                      height: 300,
                      margin: { t: 38, b: 40, l: 48, r: 16 },
                    }}
                  />
                </div>
              </div>

              <div className="voltrix-card overflow-x-auto rounded-lg">
                <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
                  <h2 className="text-sm font-semibold">Requirements Compliance (R1–R10)</h2>
                  <button
                    type="button"
                    onClick={() => setActiveModule('conflicts')}
                    className="cursor-pointer text-xs text-[#00D4FF] hover:underline"
                  >
                    Open Conflict Checker →
                  </button>
                </div>
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#0D1524] uppercase text-slate-400">
                    <tr>
                      <th className="px-4 py-2.5">ID</th>
                      <th className="px-4 py-2.5">Requirement</th>
                      <th className="px-4 py-2.5">Result</th>
                      <th className="px-4 py-2.5">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {currentReqs.map(([id, req, res, st]) => (
                      <tr key={id}>
                        <td className="px-4 py-2 font-mono-num font-semibold">{id}</td>
                        <td className="px-4 py-2 text-slate-300">{req}</td>
                        <td className="px-4 py-2 font-mono-num">{res}</td>
                        <td className="px-4 py-2">
                          <StatusBadge status={st} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* MODULE 2: DESIGN STUDIO */}
          {activeModule === 'design' && (
            <div className="space-y-5">
              <div>
                <h1 className="text-2xl font-bold text-slate-100">Design Studio</h1>
                <p className="text-sm text-slate-400">
                  Adjust architecture, parallel strings, load, ambient, R₂₅, and derating threshold,
                  then execute simulation.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
                <div className="voltrix-card space-y-4 rounded-lg p-4 xl:col-span-4">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-[#00D4FF]">
                    Pack Configuration
                  </h2>

                  <div className="space-y-2 text-xs">
                    {(['A', 'B', 'C'] as DesignPath[]).map((k) => (
                      <label
                        key={k}
                        className={`flex cursor-pointer items-start gap-2 rounded border p-2.5 ${
                          draftPath === k
                            ? 'border-[#00D4FF]/60 bg-[#18263A]'
                            : 'border-slate-800 bg-[#0D1524]'
                        }`}
                      >
                        <input
                          type="radio"
                          name="draft-path"
                          checked={draftPath === k}
                          onChange={() => setDraftPath(k)}
                          className="mt-0.5 accent-[#00D4FF]"
                        />
                        <span>
                          <strong>{k}:</strong> {NAME[k]}
                        </span>
                      </label>
                    ))}
                  </div>

                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div>
                      <label className="mb-1 block text-slate-400">Parallel strings (2–5)</label>
                      <input
                        type="number"
                        min={2}
                        max={5}
                        value={draftNp}
                        onChange={(e) => setDraftNp(Math.min(5, Math.max(2, Number(e.target.value) || 3)))}
                        className="w-full rounded border border-slate-700 bg-[#080D18] px-2.5 py-1.5 font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-slate-400">Load (100–800 W)</label>
                      <input
                        type="number"
                        min={100}
                        max={800}
                        step={50}
                        value={draftP}
                        onChange={(e) => setDraftP(Math.min(800, Math.max(100, Number(e.target.value) || 500)))}
                        className="w-full rounded border border-slate-700 bg-[#080D18] px-2.5 py-1.5 font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-slate-400">Ambient (15–45 °C)</label>
                      <input
                        type="number"
                        min={15}
                        max={45}
                        value={draftTa}
                        onChange={(e) => setDraftTa(Math.min(45, Math.max(15, Number(e.target.value) || 35)))}
                        className="w-full rounded border border-slate-700 bg-[#080D18] px-2.5 py-1.5 font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-slate-400">R₂₅ (12–35 mΩ)</label>
                      <input
                        type="number"
                        min={12}
                        max={35}
                        step={0.5}
                        value={draftR25}
                        onChange={(e) => setDraftR25(Math.min(35, Math.max(12, Number(e.target.value) || 22)))}
                        className="w-full rounded border border-slate-700 bg-[#080D18] px-2.5 py-1.5 font-mono-num"
                      />
                    </div>
                    <div className="col-span-2">
                      <label className="mb-1 block text-slate-400">Derating start (45–55 °C)</label>
                      <input
                        type="number"
                        min={45}
                        max={55}
                        value={draftTd0}
                        onChange={(e) => setDraftTd0(Math.min(55, Math.max(45, Number(e.target.value) || 50)))}
                        className="w-full rounded border border-slate-700 bg-[#080D18] px-2.5 py-1.5 font-mono-num"
                      />
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => applyConfiguration(draftPath, draftNp, draftP, draftTa, draftR25, draftTd0)}
                    className="w-full cursor-pointer rounded bg-[#00D4FF] py-2.5 text-sm font-semibold text-[#080D18] hover:bg-cyan-300"
                  >
                    Run Simulation
                  </button>
                </div>

                <div className="space-y-4 xl:col-span-8">
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {[
                      ['Peak cell T', `${currentRun.pk.toFixed(1)} °C`],
                      ['Sensor peak', `${currentRun.sensPk.toFixed(1)} °C`],
                      ['Cell spread', `${currentRun.spr.toFixed(1)} K`],
                      ['Energy / Min P', `${currentRun.E.toFixed(1)} Wh · ${currentRun.minP.toFixed(0)} W`],
                      ['Rapid charge', `${currentRun.ch.pk.toFixed(1)} °C (${currentRun.ch.min}m)`],
                      ['BOM', `₹${currentRun.bom.toLocaleString('en-IN')}`],
                      ['Mass', `${currentRun.mass.toFixed(2)} kg`],
                      ['Volume', `${currentRun.vol.toFixed(2)} L`],
                    ].map(([k, v]) => (
                      <div key={k} className="voltrix-card rounded-lg p-3">
                        <div className="text-xs text-slate-400">{k}</div>
                        <div className="mt-0.5 font-mono-num text-base font-semibold">{v}</div>
                      </div>
                    ))}
                  </div>

                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    <div className="voltrix-card rounded-lg p-4">
                      <PlotlyChart
                        data={[
                          {
                            x: currentRun.H.t,
                            y: currentRun.H.mx,
                            type: 'scatter',
                            mode: 'lines',
                            name: 'hottest cell (true)',
                            line: { color: '#EF4444' },
                          },
                          {
                            x: currentRun.H.t,
                            y: currentRun.H.y.map((r) => r[0]),
                            type: 'scatter',
                            mode: 'lines',
                            name: 'NTC 1',
                            line: { dash: 'dash', color: '#94A3B8' },
                          },
                          ...(currentCfg.est
                            ? [
                                {
                                  x: currentRun.H.t,
                                  y: currentRun.H.me,
                                  type: 'scatter' as const,
                                  mode: 'lines' as const,
                                  name: 'estimator hottest',
                                  line: { color: '#00D4FF' },
                                },
                              ]
                            : []),
                        ]}
                        layout={{
                          title: { text: `${P} W Constant-Power Discharge`, font: { size: 13 } },
                          xaxis: { title: { text: 's' } },
                          yaxis: { title: { text: '°C' } },
                          height: 320,
                          margin: { t: 38, b: 40, l: 48, r: 16 },
                          shapes: [
                            {
                              type: 'line',
                              xref: 'paper',
                              x0: 0,
                              x1: 1,
                              y0: 60,
                              y1: 60,
                              line: { dash: 'dot', color: '#EF4444' },
                            },
                          ],
                        }}
                      />
                    </div>
                    <div className="voltrix-card rounded-lg p-4">
                      <div className="mb-2 text-xs font-semibold text-slate-300">
                        Cell Temperatures at Peak (● = sensor)
                      </div>
                      <PlotlyChart data={peakHeatmap.data} layout={peakHeatmap.layout} />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* MODULE 3: DESIGN COMPARISON */}
          {activeModule === 'compare' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h1 className="text-2xl font-bold text-slate-100">Design Comparison</h1>
                  <p className="text-sm text-slate-400">
                    Compare architectures A, B, and C at {Np}P, {P} W, {Ta} °C.
                  </p>
                </div>
                <div className="flex gap-2 text-xs">
                  {(['A', 'B', 'C'] as DesignPath[]).map((k) => {
                    const checked = selectedCompareArchs.includes(k);
                    return (
                      <label
                        key={k}
                        className="flex cursor-pointer items-center gap-1.5 rounded border border-slate-700 bg-[#121E30] px-2.5 py-1.5"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            if (checked && selectedCompareArchs.length > 1) {
                              setSelectedCompareArchs(selectedCompareArchs.filter((x) => x !== k));
                            } else if (!checked) {
                              setSelectedCompareArchs([...selectedCompareArchs, k].sort() as DesignPath[]);
                            }
                          }}
                          className="accent-[#00D4FF]"
                        />
                        Arch {k}
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                {(
                  [
                    ['Peak T discharge (°C)', (r: EvalResult) => r.pk, 60],
                    ['Peak T rapid charge (°C)', (r: EvalResult) => r.ch.pk, 45],
                    ['BOM (₹)', (r: EvalResult) => r.bom, 4500],
                    ['Mass (kg)', (r: EvalResult) => r.mass, 1.0],
                  ] as [string, (r: EvalResult) => number, number][]
                ).map(([title, fn, lim]) => {
                  const ys = selectedCompareArchs.map((k) => fn(compareRuns[k].r));
                  return (
                    <div key={title} className="voltrix-card rounded-lg p-3">
                      <PlotlyChart
                        data={[
                          {
                            type: 'bar',
                            x: selectedCompareArchs,
                            y: ys,
                            marker: { color: selectedCompareArchs.map((k) => COL[k]) },
                            text: ys.map((v) =>
                              lim === 1 ? v.toFixed(2) : lim === 4500 ? v.toFixed(0) : v.toFixed(1),
                            ),
                            textposition: 'auto',
                          },
                        ]}
                        layout={{
                          title: { text: title, font: { size: 12 } },
                          height: 260,
                          margin: { t: 36, b: 28, l: 42, r: 10 },
                          showlegend: false,
                          shapes: [
                            {
                              type: 'line',
                              xref: 'paper',
                              x0: 0,
                              x1: 1,
                              y0: lim,
                              y1: lim,
                              line: { dash: 'dot', color: '#EF4444' },
                            },
                          ],
                        }}
                      />
                    </div>
                  );
                })}
              </div>

              <div className="voltrix-card overflow-x-auto rounded-lg">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#0D1524] uppercase text-slate-400">
                    <tr>
                      <th className="px-4 py-2.5">Metric</th>
                      {selectedCompareArchs.map((k) => (
                        <th key={k} className="px-4 py-2.5">
                          Arch {k}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80 font-mono-num">
                    {(
                      [
                        ['Peak discharge T (°C)', (r) => r.pk.toFixed(1)],
                        ['Rapid-charge peak (°C)', (r) => r.ch.pk.toFixed(1)],
                        ['Sensor reads (°C)', (r) => r.sensPk.toFixed(1)],
                        ['Cell spread (K)', (r) => r.spr.toFixed(1)],
                        ['Energy (Wh)', (r) => r.E.toFixed(1)],
                        ['Min power (W)', (r) => r.minP.toFixed(0)],
                        ['Charge time (min)', (r) => String(r.ch.min)],
                        ['Mass (kg) / Volume (L)', (r) => `${r.mass.toFixed(2)} / ${r.vol.toFixed(2)}`],
                        ['Specific energy (Wh/kg)', (r) => (r.E / r.mass).toFixed(0)],
                        ['Cost per Wh (₹)', (r) => (r.bom / r.E).toFixed(1)],
                        ['BOM (₹)', (r) => `₹${r.bom.toLocaleString('en-IN')}`],
                      ] as [string, (r: EvalResult) => string][]
                    ).map(([label, fmt]) => (
                      <tr key={label}>
                        <td className="px-4 py-2 font-sans text-slate-300">{label}</td>
                        {selectedCompareArchs.map((k) => (
                          <td key={k} className="px-4 py-2">
                            {fmt(compareRuns[k].r)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* MODULE 4: DESIGN OPTIMISER */}
          {activeModule === 'optimiser' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h1 className="text-2xl font-bold text-slate-100">Exhaustive Design Optimiser</h1>
                  <p className="text-sm text-slate-400">
                    Enumerates all 28 candidates across Np (2–5), thermal path (A/B/C), and Td0
                    under R1–R10 constraints.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSweepRes(E.sweep(P, Ta, r25 / 1000))}
                  className="cursor-pointer rounded bg-[#00D4FF] px-4 py-2 text-sm font-semibold text-[#080D18] hover:bg-cyan-300"
                >
                  Run Exhaustive Sweep
                </button>
              </div>

              {sweepRes && (
                <>
                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                    {(
                      [
                        ['Cost vs Peak Temp', 'bom', 'pk', 'BOM (₹)', 'Peak T (°C)'],
                        ['Mass vs Cost', 'mass', 'bom', 'Mass (kg)', 'BOM (₹)'],
                        ['Peak Temp vs Charge Time', 'pk', 'tch', 'Peak T (°C)', 'Charge min'],
                      ] as const
                    ).map(([title, xk, yk, xl, yl]) => (
                      <div key={title} className="voltrix-card rounded-lg p-3">
                        <PlotlyChart
                          data={(['A', 'B', 'C'] as DesignPath[]).map((p) => {
                            const d = sweepRes.filter((x) => x.p === p);
                            return {
                              type: 'scatter',
                              mode: 'markers',
                              name: `Path ${p}`,
                              x: d.map((x) => x[xk]),
                              y: d.map((x) => x[yk]),
                              text: d.map((x) => x.id),
                              marker: {
                                color: COL[p],
                                size: d.map((x) => 7 + x.E / 28),
                                symbol: d.map((x) => (x.feas ? 'circle' : 'circle-open')),
                                line: { width: d.map((x) => (x.par ? 3 : 1)), color: COL[p] },
                              },
                            };
                          })}
                          layout={{
                            title: { text: title, font: { size: 12 } },
                            xaxis: { title: { text: xl } },
                            yaxis: { title: { text: yl } },
                            height: 320,
                            margin: { t: 36, b: 40, l: 48, r: 10 },
                          }}
                        />
                      </div>
                    ))}
                  </div>

                  {(() => {
                    const fe = sweepRes.filter((x) => x.feas);
                    const pa = sweepRes.filter((x) => x.par);
                    const picks =
                      pa.length > 0
                        ? [
                            ['Lowest cost', pa.reduce((a, b) => (b.bom < a.bom ? b : a))],
                            [
                              'Balanced',
                              pa.reduce((a, b) =>
                                (b.pk - 40) / 25 + b.bom / 4500 + b.mass <
                                (a.pk - 40) / 25 + a.bom / 4500 + a.mass
                                  ? b
                                  : a,
                              ),
                            ],
                            ['Lowest temperature', pa.reduce((a, b) => (b.pk < a.pk ? b : a))],
                          ]
                        : [];

                    return (
                      <div className="voltrix-card overflow-x-auto rounded-lg">
                        <div className="border-b border-slate-800 px-4 py-2.5 text-xs text-slate-400">
                          {sweepRes.length} candidates · {fe.length} feasible · {pa.length} on
                          Pareto front
                        </div>
                        <table className="w-full text-left text-xs">
                          <thead className="bg-[#0D1524] uppercase text-slate-400">
                            <tr>
                              <th className="px-4 py-2">Pick</th>
                              <th className="px-4 py-2">Design</th>
                              <th className="px-4 py-2">Peak T</th>
                              <th className="px-4 py-2">BOM ₹</th>
                              <th className="px-4 py-2">Mass</th>
                              <th className="px-4 py-2">Charge</th>
                              <th className="px-4 py-2">Transfer</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/80 font-mono-num">
                            {picks.map(([label, row]) => {
                              const r = row as SweepCandidate;
                              return (
                                <tr key={String(label)}>
                                  <td className="px-4 py-2 font-sans font-semibold text-[#00D4FF]">
                                    {String(label)}
                                  </td>
                                  <td className="px-4 py-2">{r.id}</td>
                                  <td className="px-4 py-2">{r.pk.toFixed(1)} °C</td>
                                  <td className="px-4 py-2">₹{Math.round(r.bom)}</td>
                                  <td className="px-4 py-2">{r.mass.toFixed(2)} kg</td>
                                  <td className="px-4 py-2">{r.tch} min</td>
                                  <td className="px-4 py-2">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        applyConfiguration(r.p, r.Np, P, Ta, r25, r.Td);
                                        setActiveModule('design');
                                      }}
                                      className="cursor-pointer rounded border border-slate-600 bg-[#18263A] px-2.5 py-1 text-slate-100 hover:bg-slate-700"
                                    >
                                      Load in Studio
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    );
                  })()}
                </>
              )}
            </div>
          )}

          {/* MODULE 5: THERMAL ESTIMATOR */}
          {activeModule === 'estimator' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h1 className="text-2xl font-bold text-slate-100">
                    Thermal Observer &amp; Sensor Planner
                  </h1>
                  <p className="text-sm text-slate-400">
                    Exhaustive 3-sensor subset optimisation over 4 resistance scenarios.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const p = E.planner(Np);
                    setPlannerRes(p);
                    setEstStep(Math.floor(p.H.t.length * 0.8));
                  }}
                  className="cursor-pointer rounded bg-[#00D4FF] px-4 py-2 text-sm font-semibold text-[#080D18] hover:bg-cyan-300"
                >
                  Run Sensor Planner
                </button>
              </div>

              {plannerRes && plannerRes.c.Np === Np && estimatorCharts && (
                <>
                  <div className="voltrix-card overflow-x-auto rounded-lg">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#0D1524] uppercase text-slate-400">
                        <tr>
                          <th className="px-4 py-2.5">Layout</th>
                          <th className="px-4 py-2.5">Sensors (Cell No.)</th>
                          <th className="px-4 py-2.5">Worst Hotspot Error</th>
                          <th className="px-4 py-2.5">Hottest Cell Identified</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/80 font-mono-num">
                        <tr>
                          <td className="px-4 py-2 font-sans text-slate-300">Baseline corner</td>
                          <td className="px-4 py-2">1</td>
                          <td className="px-4 py-2">{plannerRes.corner_err.toFixed(1)} K</td>
                          <td className="px-4 py-2">{(plannerRes.corner_id * 100).toFixed(0)} %</td>
                        </tr>
                        <tr>
                          <td className="px-4 py-2 font-sans font-semibold text-[#00D4FF]">
                            Planner choice
                          </td>
                          <td className="px-4 py-2">
                            {plannerRes.best.map((i) => i + 1).join(', ')}
                          </td>
                          <td className="px-4 py-2 text-emerald-400">
                            {plannerRes.err.toFixed(1)} K
                          </td>
                          <td className="px-4 py-2">{(plannerRes.idrate * 100).toFixed(0)} %</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  <div className="voltrix-card space-y-4 rounded-lg p-4">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold">Replay Time-Step</span>
                      <span className="font-mono-num text-[#00D4FF]">
                        Step {estimatorCharts.k} ({estimatorCharts.tSec} s) · Max error:{' '}
                        {estimatorCharts.maxErr.toFixed(2)} K
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={plannerRes.H.t.length - 1}
                      value={estimatorCharts.k}
                      onChange={(e) => setEstStep(Number(e.target.value))}
                      className="w-full accent-[#00D4FF]"
                    />
                    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                      <div>
                        <div className="mb-1 text-xs font-semibold text-slate-300">True</div>
                        <PlotlyChart
                          data={estimatorCharts.trueHeat.data}
                          layout={estimatorCharts.trueHeat.layout}
                        />
                      </div>
                      <div>
                        <div className="mb-1 text-xs font-semibold text-slate-300">
                          Estimated from 3 sensors
                        </div>
                        <PlotlyChart
                          data={estimatorCharts.estHeat.data}
                          layout={estimatorCharts.estHeat.layout}
                        />
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setCustomS(plannerRes.best)}
                      className="cursor-pointer rounded border border-[#8B5CF6]/50 bg-[#8B5CF6]/20 px-4 py-2 text-xs font-semibold text-violet-200 hover:bg-[#8B5CF6]/30"
                    >
                      Use Planner Layout for Designs B/C
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {/* MODULE 6: MONTE CARLO RISK */}
          {activeModule === 'risk' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h1 className="text-2xl font-bold text-slate-100">Monte Carlo Risk Analysis</h1>
                  <p className="text-sm text-slate-400">
                    240 samples per design: R₂₅ 18–30 mΩ, cell R ±10%, conductance ×0.5–1.5, Ta
                    30–40 °C. Criterion: P95 + 5 K &lt; 60 °C.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setMcRes({
                      A: E.monte_carlo(cfg('A')),
                      B: E.monte_carlo(cfg('B')),
                      C: E.monte_carlo(cfg('C')),
                    })
                  }
                  className="cursor-pointer rounded bg-[#00D4FF] px-4 py-2 text-sm font-semibold text-[#080D18] hover:bg-cyan-300"
                >
                  Run 240 Samples / Design
                </button>
              </div>

              {mcRes && (
                <>
                  <div className="voltrix-card rounded-lg p-4">
                    <PlotlyChart
                      data={(['A', 'B', 'C'] as DesignPath[]).map(
                        (k) =>
                          ({
                            type: 'histogram',
                            x: mcRes[k].pk,
                            name: `Design ${k}`,
                            marker: { color: COL[k] },
                            opacity: 0.55,
                            xbins: { size: 1 },
                          }) as Data,
                      )}
                      layout={{
                        barmode: 'overlay',
                        xaxis: { title: { text: 'Peak T (°C)' } },
                        yaxis: { title: { text: 'Samples' } },
                        height: 340,
                        margin: { t: 24, b: 42, l: 48, r: 16 },
                        shapes: [
                          {
                            type: 'line',
                            yref: 'paper',
                            y0: 0,
                            y1: 1,
                            x0: 60,
                            x1: 60,
                            line: { dash: 'dot', color: '#EF4444' },
                          },
                          {
                            type: 'line',
                            yref: 'paper',
                            y0: 0,
                            y1: 1,
                            x0: 55,
                            x1: 55,
                            line: { dash: 'dot', color: '#F59E0B' },
                          },
                        ],
                      }}
                    />
                  </div>
                  <div className="voltrix-card overflow-x-auto rounded-lg">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#0D1524] uppercase text-slate-400">
                        <tr>
                          <th className="px-4 py-2.5">Design</th>
                          <th className="px-4 py-2.5">Median</th>
                          <th className="px-4 py-2.5">P95</th>
                          <th className="px-4 py-2.5">Worst</th>
                          <th className="px-4 py-2.5">P(T &gt; 60 °C)</th>
                          <th className="px-4 py-2.5">P95 + 5 K</th>
                          <th className="px-4 py-2.5">Top Drivers (|r|)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/80 font-mono-num">
                        {(['A', 'B', 'C'] as DesignPath[]).map((k) => {
                          const m = mcRes[k];
                          return (
                            <tr key={k}>
                              <td className="px-4 py-2 font-semibold">{k}</td>
                              <td className="px-4 py-2">{m.med.toFixed(1)} °C</td>
                              <td className="px-4 py-2">{m.p95.toFixed(1)} °C</td>
                              <td className="px-4 py-2">{m.mx.toFixed(1)} °C</td>
                              <td className="px-4 py-2">{(m.pex * 100).toFixed(0)} %</td>
                              <td className="px-4 py-2">
                                <StatusBadge status={m.p95 + 5 < 60 ? 'ok' : 'bad'} />
                              </td>
                              <td className="px-4 py-2 font-sans text-slate-300">
                                {m.sens
                                  .slice(0, 2)
                                  .map(([a, b]) => `${a} ${b.toFixed(2)}`)
                                  .join(', ')}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}

          {/* MODULE 7: FAULT INJECTION LAB */}
          {activeModule === 'faults' && (
            <div className="space-y-4">
              <div>
                <h1 className="text-2xl font-bold text-slate-100">Fault Injection Lab</h1>
                <p className="text-sm text-slate-400">
                  Injects faults at t = 150 s into Architecture B and compares FDI ON vs OFF.
                </p>
              </div>

              <div className="voltrix-card grid grid-cols-1 items-end gap-3 rounded-lg p-4 text-xs md:grid-cols-4">
                <div>
                  <label className="mb-1 block text-slate-400">Fault Type</label>
                  <select
                    value={faultType}
                    onChange={(e) => setFaultType(e.target.value as FaultType)}
                    className="w-full rounded border border-slate-700 bg-[#080D18] px-2.5 py-2 text-slate-100"
                  >
                    {(Object.keys(FAULT_TYPES) as FaultType[]).map((ft) => (
                      <option key={ft} value={ft}>
                        {FAULT_TYPES[ft]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-slate-400">NTC Channel</label>
                  <select
                    value={faultNtc}
                    onChange={(e) => setFaultNtc(Number(e.target.value))}
                    className="w-full rounded border border-slate-700 bg-[#080D18] px-2.5 py-2 text-slate-100"
                  >
                    {[0, 1, 2].map((i) => (
                      <option key={i} value={i}>
                        NTC {i + 1}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-slate-400">Target Cell (for R rise)</label>
                  <input
                    type="number"
                    min={0}
                    max={4 * Np - 1}
                    value={faultCell}
                    onChange={(e) => setFaultCell(Math.min(4 * Np - 1, Math.max(0, Number(e.target.value) || 0)))}
                    className="w-full rounded border border-slate-700 bg-[#080D18] px-2.5 py-2 font-mono-num"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const c = cfg('B');
                    const F = { type: faultType, k: faultNtc, cell: faultCell };
                    setFaultRes({
                      on: E.sim(c, { fault: F }),
                      off: E.sim(c, { fault: F, nofdi: true }),
                      ok: E.sim(c),
                    });
                  }}
                  className="cursor-pointer rounded bg-[#00D4FF] py-2 text-sm font-semibold text-[#080D18] hover:bg-cyan-300"
                >
                  Inject Fault
                </button>
              </div>

              {faultRes && (
                <>
                  <div className="voltrix-card rounded-lg p-4">
                    <PlotlyChart
                      data={[
                        {
                          x: faultRes.ok.H.t,
                          y: faultRes.ok.H.mx,
                          type: 'scatter',
                          mode: 'lines',
                          name: 'No fault',
                          line: { color: '#94A3B8' },
                        },
                        {
                          x: faultRes.off.H.t,
                          y: faultRes.off.H.mx,
                          type: 'scatter',
                          mode: 'lines',
                          name: 'Fault, detection OFF',
                          line: { color: '#EF4444' },
                        },
                        {
                          x: faultRes.on.H.t,
                          y: faultRes.on.H.mx,
                          type: 'scatter',
                          mode: 'lines',
                          name: 'Fault, detection ON',
                          line: { color: '#10B981' },
                        },
                      ]}
                      layout={{
                        title: { text: 'True Hottest-Cell Temperature', font: { size: 13 } },
                        xaxis: { title: { text: 's' } },
                        yaxis: { title: { text: '°C' } },
                        height: 320,
                        margin: { t: 38, b: 40, l: 48, r: 16 },
                        shapes: [
                          {
                            type: 'line',
                            xref: 'paper',
                            x0: 0,
                            x1: 1,
                            y0: 60,
                            y1: 60,
                            line: { dash: 'dot', color: '#EF4444' },
                          },
                        ],
                      }}
                    />
                  </div>
                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    <div className="voltrix-card space-y-2 rounded-lg p-4 text-xs">
                      <h2 className="text-sm font-semibold">Alarm &amp; Isolation Timeline</h2>
                      {(faultRes.on.ev.length > 0
                        ? faultRes.on.ev
                        : ([[0, 'No alarm raised: fault within noise band.']] as [number, string][])
                      ).map(([t, msg], i) => (
                        <div
                          key={i}
                          className="flex gap-2 rounded border border-slate-800 bg-[#0D1524] p-2"
                        >
                          <span className="font-mono-num text-[#00D4FF]">{t} s</span>
                          <span className="text-slate-200">{msg}</span>
                        </div>
                      ))}
                    </div>
                    <div className="voltrix-card space-y-2 rounded-lg p-4 text-xs">
                      <h2 className="text-sm font-semibold">Protection Outcome</h2>
                      <div className="font-mono-num text-slate-300">
                        Peak with FDI: <strong className="text-emerald-400">{faultRes.on.pk.toFixed(1)} °C</strong> ·
                        Without FDI: <strong className="text-rose-400">{faultRes.off.pk.toFixed(1)} °C</strong>
                      </div>
                      <div
                        className={`rounded border p-3 ${
                          faultRes.on.pk <= 60
                            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                            : 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                        }`}
                      >
                        {faultRes.on.pk <= 60
                          ? 'SAFE STATE REACHED — hotspot bounded ≤ 60 °C.'
                          : 'CRITICAL — 60 °C limit exceeded: hotspot not bounded.'}
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* MODULE 8: CONFLICT CHECKER */}
          {activeModule === 'conflicts' && (
            <div className="space-y-5">
              <div>
                <h1 className="text-2xl font-bold text-slate-100">
                  Conflict Checker (C1–C7) &amp; Traceability Ledger
                </h1>
                <p className="text-sm text-slate-400">
                  Active Design {keyDesign} · Planned bench validations are strictly distinguished
                  from completed software checks.
                </p>
              </div>

              <div className="voltrix-card overflow-x-auto rounded-lg">
                <div className="border-b border-slate-800 px-4 py-3 text-sm font-semibold">
                  Conflict Checker (C1–C7)
                </div>
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#0D1524] uppercase text-slate-400">
                    <tr>
                      <th className="px-4 py-2.5">Rule</th>
                      <th className="px-4 py-2.5">Requirement / Check</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5">Finding</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {E.conflicts(currentCfg, currentRun, cal).map(([rule, check, st, finding]) => (
                      <tr key={rule}>
                        <td className="px-4 py-2 font-mono-num font-semibold">{rule}</td>
                        <td className="px-4 py-2 text-slate-300">{check}</td>
                        <td className="px-4 py-2">
                          <StatusBadge status={st} />
                        </td>
                        <td className="px-4 py-2 text-slate-300">{finding}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="voltrix-card overflow-x-auto rounded-lg">
                <div className="border-b border-slate-800 px-4 py-3 text-sm font-semibold">
                  Traceability Ledger
                </div>
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#0D1524] uppercase text-slate-400">
                    <tr>
                      <th className="px-4 py-2.5">Req</th>
                      <th className="px-4 py-2.5">Component</th>
                      <th className="px-4 py-2.5">Assumption</th>
                      <th className="px-4 py-2.5">Model</th>
                      <th className="px-4 py-2.5">Result</th>
                      <th className="px-4 py-2.5">Evidence</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {[
                      [
                        'R4',
                        `Design ${keyDesign} + ${currentCfg.sens.length} NTC`,
                        `A4 R₂₅ ${(currentCfg.R25 * 1000).toFixed(1)} mΩ, A7 conductances`,
                        'Thermal v0.1',
                        `${currentRun.pk.toFixed(1)} °C peak`,
                        (cal ? 'Calibrated ✓' : 'Simulated ✓') + '; T-02 planned',
                      ],
                      [
                        'R4',
                        'Sensing rule check',
                        'A7',
                        'Sensing',
                        `Sensor ${currentRun.sensPk.toFixed(1)} vs true ${currentRun.pk.toFixed(1)} °C`,
                        'Simulated ✓; T-03/T-06 planned',
                      ],
                      [
                        'R5',
                        `Parallel count ${Np}P`,
                        'A1 20 A limit',
                        'Electrical v0.1',
                        `${currentRun.Imax.toFixed(1)} A peak`,
                        'Simulated ✓',
                      ],
                      [
                        'R7',
                        'Rapid-charge gate',
                        'A3 ≤ 45 °C',
                        'Thermal + control',
                        `${currentRun.ch.pk.toFixed(1)} °C; ${currentRun.ch.min} min`,
                        'Simulated ✓; T-05 planned',
                      ],
                      [
                        'R8',
                        'Mass and volume',
                        'A8 PCM data',
                        'Mechanical v0.1',
                        `${currentRun.mass.toFixed(2)} kg; ${currentRun.vol.toFixed(2)} L`,
                        'Estimate',
                      ],
                      [
                        'R9',
                        'All options',
                        'A9 placeholder prices',
                        'Cost v0.1',
                        `₹${currentRun.bom.toLocaleString('en-IN')}`,
                        'Placeholder; quotes needed',
                      ],
                    ].map((row, idx) => (
                      <tr key={idx}>
                        {row.map((cell, j) => (
                          <td key={j} className="px-4 py-2 text-slate-300">
                            {cell}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* MODULE 9: DIGITAL TWIN & CALIBRATION */}
          {activeModule === 'digital_twin' && (
            <div className="space-y-5">
              <div>
                <h1 className="text-2xl font-bold text-slate-100">
                  Digital Twin &amp; Calibration
                </h1>
                <p className="text-sm text-slate-400">
                  Bridge uploaded ESP32 CSV channels with the simulation engine, inspect
                  RMSE/MAE/MaxAE residuals, and fit identifiable R₂₅.
                </p>
              </div>

              {twinError && (
                <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">
                  {twinError}
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="voltrix-card space-y-3 rounded-lg p-4 text-xs">
                  <div className="text-sm font-semibold">1. Hardware CSV Channel Mapping &amp; Fit</div>
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    onChange={handleHardwareFileUpload}
                    className="block w-full text-slate-300 file:mr-3 file:rounded file:border-0 file:bg-[#18263A] file:px-3 file:py-1.5 file:font-semibold file:text-[#00D4FF]"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-slate-400">Time column</label>
                      <input
                        value={mapTimeCol}
                        onChange={(e) => setMapTimeCol(e.target.value)}
                        className="mt-1 w-full rounded border border-slate-700 bg-[#080D18] px-2 py-1 font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="text-slate-400">Temperature column</label>
                      <input
                        value={mapTempCol}
                        onChange={(e) => setMapTempCol(e.target.value)}
                        className="mt-1 w-full rounded border border-slate-700 bg-[#080D18] px-2 py-1 font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="text-slate-400">Voltage column</label>
                      <input
                        value={mapVoltCol}
                        onChange={(e) => setMapVoltCol(e.target.value)}
                        className="mt-1 w-full rounded border border-slate-700 bg-[#080D18] px-2 py-1 font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="text-slate-400">Current column</label>
                      <input
                        value={mapCurrCol}
                        onChange={(e) => setMapCurrCol(e.target.value)}
                        className="mt-1 w-full rounded border border-slate-700 bg-[#080D18] px-2 py-1 font-mono-num"
                      />
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setTwinError(null);
                      if (!hardwareDataset) {
                        setTwinError('Upload an ESP32 CSV file first (or run Software Replay).');
                        return;
                      }
                      try {
                        setTwinRes(
                          runDigitalTwinCsvComparison(
                            currentCfg,
                            hardwareDataset,
                            mapTimeCol,
                            mapTempCol,
                            mapVoltCol,
                            mapCurrCol,
                          ),
                        );
                      } catch (err) {
                        setTwinError(err instanceof Error ? err.message : 'Calibration error.');
                      }
                    }}
                    className="cursor-pointer rounded bg-[#00D4FF] px-4 py-2 font-semibold text-[#080D18] hover:bg-cyan-300"
                  >
                    Compare &amp; Calibrate Uploaded CSV
                  </button>
                </div>

                <div className="voltrix-card flex flex-col justify-between space-y-3 rounded-lg p-4 text-xs">
                  <div>
                    <div className="text-sm font-semibold">
                      2. Software Replay Benchmark (4S{Np}P)
                    </div>
                    <p className="mt-1 text-slate-400">
                      Replays a synthetic ESP32 log generated with hidden true R₂₅ = 27 mΩ using the
                      exact pack calibration grid search.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setTwinError(null);
                      setTwinRes(runSyntheticReplayTwin(currentCfg));
                    }}
                    className="cursor-pointer self-start rounded bg-[#8B5CF6] px-4 py-2 font-semibold text-white hover:bg-violet-500"
                  >
                    Replay Synthetic Log (27 mΩ)
                  </button>
                </div>
              </div>

              {twinRes && (
                <div className="space-y-4">
                  <div className="voltrix-card flex flex-wrap items-center justify-between gap-2 rounded-lg p-3 text-xs text-slate-300">
                    <span>
                      <strong>Mode:</strong>{' '}
                      <span className="font-mono-num text-[#00D4FF]">{twinRes.mode}</span> ·{' '}
                      {twinRes.provenanceNote}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const rows = ['time,measured_C,before_fit_C,after_fit_C,residual_C'];
                        for (let i = 0; i < twinRes.t.length; i++) {
                          rows.push(
                            `${twinRes.t[i]},${twinRes.meas[i].toFixed(4)},${twinRes.before[i].toFixed(4)},${twinRes.after[i].toFixed(4)},${twinRes.residuals[i].toFixed(4)}`,
                          );
                        }
                        downloadCsv('voltrix_digital_twin_calibration.csv', rows.join('\n'));
                      }}
                      className="cursor-pointer rounded border border-slate-600 bg-[#18263A] px-3 py-1 text-slate-100"
                    >
                      Export Calibration CSV
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                    <div className="voltrix-card rounded-lg p-3">
                      <div className="text-xs text-slate-400">RMSE before → after</div>
                      <div className="mt-0.5 font-mono-num text-sm font-semibold">
                        {twinRes.beforeMetrics.rmse} →{' '}
                        <span className="text-emerald-400">{twinRes.afterMetrics.rmse} K</span>
                      </div>
                    </div>
                    <div className="voltrix-card rounded-lg p-3">
                      <div className="text-xs text-slate-400">MAE before → after</div>
                      <div className="mt-0.5 font-mono-num text-sm font-semibold">
                        {twinRes.beforeMetrics.mae} →{' '}
                        <span className="text-emerald-400">{twinRes.afterMetrics.mae} K</span>
                      </div>
                    </div>
                    <div className="voltrix-card rounded-lg p-3">
                      <div className="text-xs text-slate-400">Max Abs Error</div>
                      <div className="mt-0.5 font-mono-num text-sm font-semibold">
                        {twinRes.beforeMetrics.maxAe} → {twinRes.afterMetrics.maxAe} K
                      </div>
                    </div>
                    <div className="voltrix-card rounded-lg p-3">
                      <div className="text-xs text-slate-400">Fitted R₂₅</div>
                      <div className="mt-0.5 font-mono-num text-sm font-semibold text-[#00D4FF]">
                        {twinRes.bestR25Mohm} mΩ
                      </div>
                    </div>
                    <div className="voltrix-card rounded-lg p-3">
                      <div className="text-xs text-slate-400">Range (+0.5 K)</div>
                      <div className="mt-0.5 font-mono-num text-sm font-semibold">
                        {twinRes.loMohm}–{twinRes.hiMohm} mΩ
                      </div>
                    </div>
                  </div>

                  {twinRes.mode === 'pack_4s_np' && (
                    <button
                      type="button"
                      onClick={() => {
                        setR25(twinRes.bestR25Mohm);
                        setDraftR25(twinRes.bestR25Mohm);
                        setCal(true);
                      }}
                      className="cursor-pointer rounded border border-emerald-500/40 bg-emerald-500/20 px-4 py-2 text-xs font-semibold text-emerald-300"
                    >
                      Write R₂₅ = {twinRes.bestR25Mohm} mΩ to Library (Mark Calibrated)
                    </button>
                  )}

                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    <div className="voltrix-card rounded-lg p-4">
                      <PlotlyChart
                        data={[
                          {
                            x: twinRes.t,
                            y: twinRes.meas,
                            type: 'scatter',
                            mode: 'lines',
                            name: 'Reference / Measured',
                            line: { color: '#94A3B8' },
                          },
                          {
                            x: twinRes.t,
                            y: twinRes.before,
                            type: 'scatter',
                            mode: 'lines',
                            name: 'Before Fit',
                            line: { dash: 'dash', color: '#EF4444' },
                          },
                          {
                            x: twinRes.t,
                            y: twinRes.after,
                            type: 'scatter',
                            mode: 'lines',
                            name: `After Fit (${twinRes.bestR25Mohm} mΩ)`,
                            line: { color: '#10B981' },
                          },
                        ]}
                        layout={{
                          title: { text: 'Temperature Alignment & Calibration', font: { size: 13 } },
                          xaxis: { title: { text: twinRes.timeUnit } },
                          yaxis: { title: { text: '°C' } },
                          height: 300,
                          margin: { t: 38, b: 40, l: 48, r: 16 },
                        }}
                      />
                    </div>
                    <div className="voltrix-card rounded-lg p-4">
                      <PlotlyChart
                        data={[
                          {
                            x: twinRes.t,
                            y: twinRes.residuals,
                            type: 'scatter',
                            mode: 'lines',
                            name: 'Residual (Ref - Fit)',
                            line: { color: '#00D4FF' },
                          },
                        ]}
                        layout={{
                          title: { text: 'Post-Calibration Residual vs Time', font: { size: 13 } },
                          xaxis: { title: { text: twinRes.timeUnit } },
                          yaxis: { title: { text: 'ΔT (K)' } },
                          height: 300,
                          margin: { t: 38, b: 40, l: 48, r: 16 },
                        }}
                      />
                    </div>
                  </div>
                </div>
              )}

              <div className="voltrix-card overflow-x-auto rounded-lg">
                <div className="border-b border-slate-800 px-4 py-3 text-sm font-semibold">
                  Bench Validation Plan (T-01 to T-08)
                </div>
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#0D1524] uppercase text-slate-400">
                    <tr>
                      <th className="px-4 py-2.5">Test</th>
                      <th className="px-4 py-2.5">Purpose</th>
                      <th className="px-4 py-2.5">Acceptance</th>
                      <th className="px-4 py-2.5">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {[
                      ['T-01', 'Cell DC resistance', 'R within 15–30 mΩ'],
                      ['T-02', 'Single-cell heating', '±3 K, repeats ±1.5 K'],
                      ['T-03', 'Module spread (2S2P)', 'Centre hotter than corner'],
                      ['T-04', 'Derating logic', '100 % → 0 %, 50–60 °C'],
                      ['T-05', 'Charge gate', 'Stops/tapers before 45 °C'],
                      ['T-06', 'Estimator check', 'Leave-one-out within ±3 K'],
                      ['T-07', 'Fault detection', 'Flagged within 5 samples'],
                      ['T-08', 'Recalibration', 'Residual drops after fit'],
                    ].map(([id, purpose, acc], idx) => (
                      <tr key={id}>
                        <td className="px-4 py-2 font-mono-num font-semibold">{id}</td>
                        <td className="px-4 py-2 text-slate-300">{purpose}</td>
                        <td className="px-4 py-2 text-slate-400">{acc}</td>
                        <td
                          className={`px-4 py-2 font-mono-num ${
                            idx === 7 && cal ? 'text-emerald-400' : 'text-amber-300'
                          }`}
                        >
                          {idx === 7 && cal ? 'done (software replay)' : 'planned (bench)'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* MODULE 10: HARDWARE DATA EXPLORER */}
          {activeModule === 'hardware' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h1 className="text-2xl font-bold text-slate-100">Hardware Data Explorer</h1>
                  <p className="text-sm text-slate-400">
                    Upload <code className="text-[#00D4FF]">VOLTRIX_dateset for single_cell_hardware.csv</code>{' '}
                    for 39-column validation, provenance tagging, and protection flag monitoring.
                  </p>
                </div>
                {hardwareDataset && (
                  <button
                    type="button"
                    onClick={() => downloadCsv(hardwareDataset.filename, hardwareDataset.rawCsvText)}
                    className="cursor-pointer rounded border border-slate-600 bg-[#18263A] px-3.5 py-2 text-xs font-semibold text-slate-100"
                  >
                    Download CSV
                  </button>
                )}
              </div>

              {hwError && (
                <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">
                  {hwError}
                </div>
              )}

              <div className="voltrix-card flex flex-wrap items-center justify-between gap-3 rounded-lg p-4 text-xs">
                <input
                  type="file"
                  accept=".csv,text/csv"
                  onChange={handleHardwareFileUpload}
                  className="text-slate-300 file:mr-3 file:rounded file:border-0 file:bg-[#00D4FF] file:px-3.5 file:py-2 file:font-semibold file:text-[#080D18]"
                />
                <span className="text-slate-400">
                  Provenance labels distinguish Measured, Model-generated, Assumed, and Unavailable
                  channels.
                </span>
              </div>

              {hardwareDataset ? (
                <>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
                    {[
                      [
                        'Initial Voltage',
                        hardwareDataset.kpis.initialVoltageV !== null
                          ? `${hardwareDataset.kpis.initialVoltageV.toFixed(3)} V`
                          : 'Unavailable',
                        hardwareDataset.provenance.terminal_voltage_V_model ?? 'Unavailable',
                      ],
                      [
                        'Final Voltage',
                        hardwareDataset.kpis.finalVoltageV !== null
                          ? `${hardwareDataset.kpis.finalVoltageV.toFixed(3)} V`
                          : 'Unavailable',
                        hardwareDataset.provenance.terminal_voltage_V_model ?? 'Unavailable',
                      ],
                      [
                        'Avg Current',
                        hardwareDataset.kpis.avgCurrentA !== null
                          ? `${hardwareDataset.kpis.avgCurrentA.toFixed(3)} A`
                          : 'Unavailable',
                        hardwareDataset.provenance.load_current_A ?? 'Unavailable',
                      ],
                      [
                        'Max Current',
                        hardwareDataset.kpis.maxCurrentA !== null
                          ? `${hardwareDataset.kpis.maxCurrentA.toFixed(3)} A`
                          : 'Unavailable',
                        hardwareDataset.provenance.load_current_A ?? 'Unavailable',
                      ],
                      [
                        'Max Temp',
                        hardwareDataset.kpis.maxTempC !== null
                          ? `${hardwareDataset.kpis.maxTempC.toFixed(2)} °C`
                          : 'Unavailable',
                        hardwareDataset.provenance.T1_C_model ?? 'Unavailable',
                      ],
                      [
                        'Final SOC',
                        hardwareDataset.kpis.finalSocPct !== null
                          ? `${hardwareDataset.kpis.finalSocPct.toFixed(1)} %`
                          : 'Unavailable',
                        hardwareDataset.provenance.soc_pct_model ?? 'Unavailable',
                      ],
                      [
                        'Total Energy',
                        hardwareDataset.kpis.totalEnergyWh !== null
                          ? `${hardwareDataset.kpis.totalEnergyWh.toFixed(2)} Wh`
                          : 'Unavailable',
                        hardwareDataset.provenance.energy_Wh_model ?? 'Unavailable',
                      ],
                    ].map(([label, val, prov]) => (
                      <div key={String(label)} className="voltrix-card rounded-lg p-3">
                        <div className="flex items-center justify-between gap-1 text-[11px] text-slate-400">
                          <span className="truncate">{label}</span>
                        </div>
                        <div className="mt-1 font-mono-num text-base font-semibold">{val}</div>
                        <div className="mt-1">
                          <ProvenanceBadge label={prov as ProvenanceLabel} />
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="voltrix-card space-y-2 rounded-lg p-4 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-semibold">
                        Dataset Validation ({hardwareDataset.filename} ·{' '}
                        {hardwareDataset.report.rowCount} rows ×{' '}
                        {hardwareDataset.report.columnCount} cols)
                      </span>
                      <StatusBadge status={hardwareDataset.report.valid ? 'ok' : 'bad'} />
                    </div>
                    <div className="text-slate-400">
                      Topology:{' '}
                      <strong className="text-slate-200">{hardwareDataset.kpis.topology}</strong> ·
                      Chemistry:{' '}
                      <strong className="text-slate-200">{hardwareDataset.kpis.chemistry}</strong> ·
                      Monotonic time:{' '}
                      <strong className="text-slate-200">
                        {String(hardwareDataset.report.monotonicTime)}
                      </strong>
                    </div>
                    {hardwareDataset.report.issues.map((iss, idx) => (
                      <div
                        key={idx}
                        className="rounded border border-slate-800 bg-[#0D1524] p-2 text-slate-300"
                      >
                        [{iss.severity.toUpperCase()} · {iss.category}] {iss.message}
                      </div>
                    ))}
                  </div>

                  <div className="voltrix-card flex flex-wrap items-end gap-3 rounded-lg p-3 text-xs">
                    <div>
                      <label className="text-slate-400">Min Time</label>
                      <input
                        type="number"
                        value={hwTMin}
                        onChange={(e) => setHwTMin(e.target.value)}
                        placeholder="0"
                        className="mt-1 block w-24 rounded border border-slate-700 bg-[#080D18] px-2 py-1 font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="text-slate-400">Max Time</label>
                      <input
                        type="number"
                        value={hwTMax}
                        onChange={(e) => setHwTMax(e.target.value)}
                        placeholder="99"
                        className="mt-1 block w-24 rounded border border-slate-700 bg-[#080D18] px-2 py-1 font-mono-num"
                      />
                    </div>
                    <div className="flex-1">
                      <div className="mb-1 text-slate-400">Channel Selector</div>
                      <div className="flex flex-wrap gap-1.5">
                        {[
                          'terminal_voltage_V_model',
                          'pack_ocv_V_model',
                          'load_current_A',
                          'power_W_model',
                          'soc_pct_model',
                          'energy_Wh_model',
                          'T1_C_model',
                          'T2_C_model',
                          'T3_C_model',
                        ]
                          .filter((c) => hardwareDataset.columns.includes(c))
                          .map((c) => {
                            const active = hwChannels.includes(c);
                            return (
                              <button
                                key={c}
                                type="button"
                                onClick={() =>
                                  setHwChannels((prev) =>
                                    prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c],
                                  )
                                }
                                className={`cursor-pointer rounded border px-2 py-0.5 font-mono-num text-[11px] ${
                                  active
                                    ? 'border-[#00D4FF]/50 bg-[#00D4FF]/15 text-[#00D4FF]'
                                    : 'border-slate-700 bg-[#0D1524] text-slate-400'
                                }`}
                              >
                                {c}
                              </button>
                            );
                          })}
                      </div>
                    </div>
                  </div>

                  {(() => {
                    const tCol = hardwareDataset.columns.includes('sample_min')
                      ? 'sample_min'
                      : hardwareDataset.columns[0];
                    const ts = filteredHardwareRows.map((r) => Number(r[tCol]));
                    const series = (col: string, name: string, color: string): Data | null =>
                      hardwareDataset.columns.includes(col)
                        ? {
                            x: ts,
                            y: filteredHardwareRows.map((r) => Number(r[col])),
                            type: 'scatter',
                            mode: 'lines',
                            name,
                            line: { color },
                          }
                        : null;

                    return (
                      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                        <div className="voltrix-card rounded-lg p-4">
                          <PlotlyChart
                            data={[
                              series('terminal_voltage_V_model', 'Terminal V (Model)', '#00D4FF'),
                              series('pack_ocv_V_model', 'OCV (Model)', '#8B5CF6'),
                            ].filter(Boolean) as Data[]}
                            layout={{
                              title: { text: 'Voltage vs Time', font: { size: 13 } },
                              height: 280,
                              margin: { t: 38, b: 40, l: 48, r: 16 },
                            }}
                          />
                        </div>
                        <div className="voltrix-card rounded-lg p-4">
                          <PlotlyChart
                            data={[
                              series('load_current_A', 'Current A (Measured)', '#F59E0B'),
                              series('power_W_model', 'Power W (Model)', '#10B981'),
                            ].filter(Boolean) as Data[]}
                            layout={{
                              title: { text: 'Current & Power vs Time', font: { size: 13 } },
                              height: 280,
                              margin: { t: 38, b: 40, l: 48, r: 16 },
                            }}
                          />
                        </div>
                        <div className="voltrix-card rounded-lg p-4">
                          <PlotlyChart
                            data={[
                              series('soc_pct_model', 'SOC % (Model)', '#00D4FF'),
                              series('energy_Wh_model', 'Energy Wh (Model)', '#10B981'),
                            ].filter(Boolean) as Data[]}
                            layout={{
                              title: { text: 'SOC & Energy vs Time', font: { size: 13 } },
                              height: 280,
                              margin: { t: 38, b: 40, l: 48, r: 16 },
                            }}
                          />
                        </div>
                        <div className="voltrix-card rounded-lg p-4">
                          <PlotlyChart
                            data={[
                              series('T1_C_model', 'T1 (Model)', '#EF4444'),
                              series('T2_C_model', 'T2 (Model)', '#F59E0B'),
                              series('T3_C_model', 'T3 (Model)', '#00D4FF'),
                            ].filter(Boolean) as Data[]}
                            layout={{
                              title: { text: 'Temperatures T1–T3 vs Time', font: { size: 13 } },
                              height: 280,
                              margin: { t: 38, b: 40, l: 48, r: 16 },
                            }}
                          />
                        </div>
                      </div>
                    );
                  })()}
                </>
              ) : (
                <div className="voltrix-card rounded-lg p-6 text-sm text-slate-400">
                  No CSV uploaded yet. Upload{' '}
                  <code className="text-slate-200">VOLTRIX_dateset for single_cell_hardware.csv</code>{' '}
                  above to inspect all 39 channels, validation diagnostics, provenance tags, and
                  protection flags.
                </div>
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
