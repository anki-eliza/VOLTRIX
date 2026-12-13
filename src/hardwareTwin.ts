import { arrScalar, calibrate, mulberry32, sim, type PackConfig } from './engine';

export type ProvenanceLabel =
  | 'Measured'
  | 'Model-generated'
  | 'Assumed'
  | 'Calibrated'
  | 'Unavailable';

export const EXPECTED_HARDWARE_COLUMNS = [
  'record_id',
  'scenario_id',
  'sample_min',
  'chemistry',
  'series_cells_Ns',
  'parallel_cells_Np',
  'cell_capacity_Ah',
  'pack_capacity_Ah',
  'cell_nominal_voltage_V',
  'pack_nominal_voltage_V',
  'load_current_A',
  'pack_ocv_V_model',
  'terminal_voltage_V_model',
  'power_W_model',
  'soc_pct_model',
  'energy_Wh_model',
  'internal_resistance_ohm_pack',
  'ambient_temperature_C',
  'T1_C_model',
  'T2_C_model',
  'T3_C_model',
  'uv_limit_V_assumed',
  'ov_limit_V_assumed',
  'oc_limit_A_assumed',
  'ot_limit_C_assumed',
  'undervoltage_flag',
  'overvoltage_flag',
  'overcurrent_flag',
  'overtemperature_flag',
  'protection_state_model',
  'pack_mass_g_est',
  'pack_volume_cm3_est',
  'bom_cost_INR_est',
  'conflict_status',
  'trace_requirement_id',
  'validation_status',
  'data_source',
  'fault_injection',
  'optimizer_candidate',
] as const;

export const CHANNEL_PROVENANCE_DEFAULT: Record<string, ProvenanceLabel> = {
  load_current_A: 'Measured',
  ambient_temperature_C: 'Measured',
  internal_resistance_ohm_pack: 'Assumed',
  pack_ocv_V_model: 'Model-generated',
  terminal_voltage_V_model: 'Model-generated',
  power_W_model: 'Model-generated',
  soc_pct_model: 'Model-generated',
  energy_Wh_model: 'Model-generated',
  T1_C_model: 'Model-generated',
  T2_C_model: 'Model-generated',
  T3_C_model: 'Model-generated',
  protection_state_model: 'Model-generated',
  uv_limit_V_assumed: 'Assumed',
  ov_limit_V_assumed: 'Assumed',
  oc_limit_A_assumed: 'Assumed',
  ot_limit_C_assumed: 'Assumed',
  pack_mass_g_est: 'Assumed',
  pack_volume_cm3_est: 'Assumed',
  bom_cost_INR_est: 'Assumed',
};

export interface ValidationIssue {
  severity: 'error' | 'warning' | 'info';
  category: string;
  message: string;
}

export interface HardwareValidationReport {
  valid: boolean;
  rowCount: number;
  columnCount: number;
  missingColumns: string[];
  extraColumns: string[];
  missingValueCounts: Record<string, number>;
  duplicateRecords: number;
  duplicateTimestamps: number;
  monotonicTime: boolean;
  scenarios: string[];
  validationStatusValues: string[];
  dataSourceValues: string[];
  issues: ValidationIssue[];
}

export interface HardwareSummaryKPIs {
  initialVoltageV: number | null;
  finalVoltageV: number | null;
  avgCurrentA: number | null;
  maxCurrentA: number | null;
  maxTempC: number | null;
  finalSocPct: number | null;
  totalEnergyWh: number | null;
  sampleCount: number;
  chemistry: string;
  topology: string;
  packNominalVoltageV: number | null;
  packCapacityAh: number | null;
  ambientC: number | null;
  resistanceOhm: number | null;
}

export interface ParsedHardwareDataset {
  filename: string;
  columns: string[];
  rows: Record<string, string>[];
  rawCsvText: string;
  report: HardwareValidationReport;
  kpis: HardwareSummaryKPIs;
  provenance: Record<string, ProvenanceLabel>;
}

export interface ErrorMetrics {
  mae: number;
  rmse: number;
  maxAe: number;
  mapePct: number | null;
  sampleCount: number;
}

export interface DigitalTwinResult {
  mode: 'pack_4s_np' | 'single_cell_1s1p';
  timeUnit: 's' | 'min';
  t: number[];
  meas: number[];
  before: number[];
  after: number[];
  residuals: number[];
  bestR25Mohm: number;
  loMohm: number;
  hiMohm: number;
  beforeMetrics: ErrorMetrics;
  afterMetrics: ErrorMetrics;
  voltage?: {
    meas: number[];
    before: number[];
    after: number[];
    metrics: ErrorMetrics;
  };
  provenanceNote: string;
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function parseHardwareCsv(text: string, filename: string): ParsedHardwareDataset {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    throw new Error('CSV must include a header row and at least one data row.');
  }

  const columns = splitCsvLine(lines[0]);
  const rows: Record<string, string>[] = [];
  for (let r = 1; r < lines.length; r++) {
    const vals = splitCsvLine(lines[r]);
    const rec: Record<string, string> = {};
    columns.forEach((col, i) => {
      rec[col] = vals[i] ?? '';
    });
    rows.push(rec);
  }

  const issues: ValidationIssue[] = [];
  const missingColumns = EXPECTED_HARDWARE_COLUMNS.filter((c) => !columns.includes(c));
  const extraColumns = columns.filter(
    (c) => !(EXPECTED_HARDWARE_COLUMNS as readonly string[]).includes(c),
  );

  if (missingColumns.length > 0) {
    issues.push({
      severity: 'warning',
      category: 'schema',
      message: `Missing ${missingColumns.length} standard VOLTRIX columns: ${missingColumns.slice(0, 6).join(', ')}${missingColumns.length > 6 ? '...' : ''}`,
    });
  }

  const missingValueCounts: Record<string, number> = {};
  for (const col of columns) {
    let cnt = 0;
    for (const row of rows) {
      if (row[col] === '' || row[col] === 'NaN' || row[col] === 'null') cnt++;
    }
    if (cnt > 0) missingValueCounts[col] = cnt;
  }
  if (Object.keys(missingValueCounts).length > 0) {
    issues.push({
      severity: 'error',
      category: 'completeness',
      message: `Missing values detected in ${Object.keys(missingValueCounts).length} columns.`,
    });
  }

  let duplicateRecords = 0;
  if (columns.includes('record_id')) {
    const seen = new Set<string>();
    for (const row of rows) {
      if (seen.has(row.record_id)) duplicateRecords++;
      seen.add(row.record_id);
    }
    if (duplicateRecords > 0) {
      issues.push({
        severity: 'error',
        category: 'duplicates',
        message: `${duplicateRecords} duplicate record_id values found.`,
      });
    }
  }

  const timeCol = columns.includes('sample_min')
    ? 'sample_min'
    : columns.includes('t_s')
      ? 't_s'
      : null;
  let duplicateTimestamps = 0;
  let monotonicTime = true;
  if (timeCol) {
    const seenT = new Set<number>();
    let prev = -Infinity;
    for (const row of rows) {
      const val = Number(row[timeCol]);
      if (!Number.isFinite(val)) {
        monotonicTime = false;
        issues.push({
          severity: 'error',
          category: 'types',
          message: `Non-numeric timestamp encountered in '${timeCol}'.`,
        });
        break;
      }
      if (seenT.has(val)) duplicateTimestamps++;
      seenT.add(val);
      if (val < prev) monotonicTime = false;
      prev = val;
    }
    if (duplicateTimestamps > 0) {
      issues.push({
        severity: 'warning',
        category: 'time_ordering',
        message: `${duplicateTimestamps} duplicate timestamps in '${timeCol}'.`,
      });
    }
    if (!monotonicTime) {
      issues.push({
        severity: 'error',
        category: 'time_ordering',
        message: `Timestamps in '${timeCol}' are not monotonically increasing.`,
      });
    }
  }

  const checkRange = (col: string, lo: number, hi: number, msg: string) => {
    if (!columns.includes(col)) return;
    for (const row of rows) {
      const v = Number(row[col]);
      if (Number.isFinite(v) && (v < lo || v > hi)) {
        issues.push({ severity: 'warning', category: 'physical_range', message: msg });
        return;
      }
    }
  };
  checkRange('terminal_voltage_V_model', 1.5, 60, 'Voltage outside 1.5–60 V Li-ion window.');
  checkRange('soc_pct_model', 0, 100, 'SOC outside 0–100 %.');
  checkRange('ambient_temperature_C', -20, 70, 'Ambient temperature outside -20–70 °C.');
  checkRange('T1_C_model', -30, 120, 'T1 temperature outside -30–120 °C.');

  const uniq = (col: string) =>
    columns.includes(col)
      ? Array.from(new Set(rows.map((r) => r[col]).filter(Boolean)))
      : [];

  if (columns.some((c) => c.endsWith('_model'))) {
    issues.push({
      severity: 'info',
      category: 'provenance',
      message:
        'Dataset contains *_model channels; labelled Model-generated unless mapped to verified raw ESP32 sensor channels.',
    });
  }

  const num = (col: string, idx: number): number | null => {
    if (!columns.includes(col)) return null;
    const v = Number(rows[idx]?.[col]);
    return Number.isFinite(v) ? v : null;
  };
  const colNums = (col: string): number[] =>
    columns.includes(col)
      ? rows.map((r) => Number(r[col])).filter((v) => Number.isFinite(v))
      : [];

  const vCol = columns.includes('terminal_voltage_V_model') ? 'terminal_voltage_V_model' : '';
  const iVals = colNums('load_current_A');
  const tVals = ['T1_C_model', 'T2_C_model', 'T3_C_model', 'T_ntc1'].flatMap(colNums);
  const ns = num('series_cells_Ns', 0);
  const np = num('parallel_cells_Np', 0);

  const kpis: HardwareSummaryKPIs = {
    initialVoltageV: vCol ? num(vCol, 0) : null,
    finalVoltageV: vCol ? num(vCol, rows.length - 1) : null,
    avgCurrentA: iVals.length ? iVals.reduce((a, b) => a + b, 0) / iVals.length : null,
    maxCurrentA: iVals.length ? Math.max(...iVals) : null,
    maxTempC: tVals.length ? Math.max(...tVals) : null,
    finalSocPct: num('soc_pct_model', rows.length - 1),
    totalEnergyWh: num('energy_Wh_model', rows.length - 1),
    sampleCount: rows.length,
    chemistry: columns.includes('chemistry') ? rows[0].chemistry || 'Unknown' : 'Unknown',
    topology: ns !== null && np !== null ? `${ns}S${np}P` : 'Unknown',
    packNominalVoltageV: num('pack_nominal_voltage_V', 0),
    packCapacityAh: num('pack_capacity_Ah', 0),
    ambientC: num('ambient_temperature_C', 0),
    resistanceOhm: num('internal_resistance_ohm_pack', 0),
  };

  const provenance: Record<string, ProvenanceLabel> = {};
  for (const col of columns) {
    provenance[col] =
      CHANNEL_PROVENANCE_DEFAULT[col] ??
      (col.endsWith('_model') ? 'Model-generated' : 'Measured');
  }

  return {
    filename,
    columns,
    rows,
    rawCsvText: text,
    report: {
      valid: !issues.some((i) => i.severity === 'error'),
      rowCount: rows.length,
      columnCount: columns.length,
      missingColumns,
      extraColumns,
      missingValueCounts,
      duplicateRecords,
      duplicateTimestamps,
      monotonicTime,
      scenarios: uniq('scenario_id'),
      validationStatusValues: uniq('validation_status'),
      dataSourceValues: uniq('data_source'),
      issues,
    },
    kpis,
    provenance,
  };
}

export function computeErrorMetrics(yTrue: number[], yPred: number[]): ErrorMetrics {
  const n = Math.min(yTrue.length, yPred.length);
  if (n === 0) return { mae: 0, rmse: 0, maxAe: 0, mapePct: null, sampleCount: 0 };
  let sumAbs = 0;
  let sumSq = 0;
  let maxAe = 0;
  let sumPct = 0;
  let pctCount = 0;
  for (let i = 0; i < n; i++) {
    const err = yPred[i] - yTrue[i];
    const abs = Math.abs(err);
    sumAbs += abs;
    sumSq += err * err;
    if (abs > maxAe) maxAe = abs;
    if (Math.abs(yTrue[i]) > 1e-6) {
      sumPct += (abs / Math.abs(yTrue[i])) * 100;
      pctCount++;
    }
  }
  return {
    mae: Number((sumAbs / n).toFixed(4)),
    rmse: Number(Math.sqrt(sumSq / n).toFixed(4)),
    maxAe: Number(maxAe.toFixed(4)),
    mapePct: pctCount > 0 ? Number((sumPct / pctCount).toFixed(3)) : null,
    sampleCount: n,
  };
}

const SINGLE_CELL_OV = [2.8, 3.15, 3.35, 3.48, 3.58, 3.72, 3.92, 4.15];
const OS = [0, 0.05, 0.1, 0.2, 0.4, 0.6, 0.8, 1];

function ocvSingleCell(soc: number): number {
  const x = Math.min(1, Math.max(0, soc));
  for (let i = 0; i < OS.length - 1; i++) {
    if (x >= OS[i] && x <= OS[i + 1]) {
      const f = (x - OS[i]) / (OS[i + 1] - OS[i]);
      return SINGLE_CELL_OV[i] + f * (SINGLE_CELL_OV[i + 1] - SINGLE_CELL_OV[i]);
    }
  }
  return SINGLE_CELL_OV[SINGLE_CELL_OV.length - 1];
}

export function simulateSingleCell1S1P(
  sampleMin: number[],
  loadCurrentA: number[],
  TaC: number,
  ROhm: number,
  QAh = 2.2,
  CTh = 42.0,
  GAmb = 0.085,
): { terminalVoltageV: number[]; tempC: number[] } {
  const n = sampleMin.length;
  const terminalVoltageV: number[] = [];
  const tempC: number[] = [];
  let soc = 1.0;
  let T = TaC;
  let dtS = 60.0;

  for (let i = 0; i < n; i++) {
    if (i > 0) dtS = Math.max(1, (sampleMin[i] - sampleMin[i - 1]) * 60);
    const I = loadCurrentA[i];
    const rEff = ROhm * arrScalar(T);
    const vt = ocvSingleCell(soc) - I * rEff;
    terminalVoltageV.push(vt);
    tempC.push(T);

    soc = Math.max(0, soc - (I * dtS) / (QAh * 3600));
    const qGen = I * I * rEff;
    T = T + ((qGen + GAmb * (TaC - T)) / CTh) * dtS;
  }
  return { terminalVoltageV, tempC };
}

export function runSyntheticReplayTwin(cfg: PackConfig): DigitalTwinResult {
  const N = 4 * cfg.Np;
  const off = Array.from({ length: N }, (_, i) => 1 + 0.1 * Math.sin(i * 5.3));
  const h = sim(cfg, { R25: 0.027, off }).H;
  const rg = mulberry32(3);
  const M: [number, number][] = h.t.map((t, i) => [t, h.y[i][0] + 0.3 * (rg() - 0.5)]);
  const q = calibrate(cfg, M);

  return {
    mode: 'pack_4s_np',
    timeUnit: 's',
    t: q.t,
    meas: q.meas,
    before: q.before,
    after: q.after,
    residuals: q.meas.map((m, i) => m - q.after[i]),
    bestR25Mohm: q.best,
    loMohm: q.lo,
    hiMohm: q.hi,
    beforeMetrics: computeErrorMetrics(q.meas, q.before),
    afterMetrics: computeErrorMetrics(q.meas, q.after),
    provenanceNote:
      'Synthetic software replay (hidden true R25 = 27 mΩ via engine.calibrate; not experimental bench validation).',
  };
}

export function runDigitalTwinCsvComparison(
  cfg: PackConfig,
  dataset: ParsedHardwareDataset,
  timeCol: string,
  tempCol: string,
  voltCol: string,
  currCol: string,
): DigitalTwinResult {
  const rows = dataset.rows;
  const ns = Number(rows[0]?.series_cells_Ns);
  const np = Number(rows[0]?.parallel_cells_Np);
  const isSingleCell = ns === 1 && np === 1;

  if (isSingleCell) {
    const sampleMin = rows.map((r) => Number(r[timeCol]));
    const loadI = rows.map((r) => Number(r[currCol] ?? r.load_current_A ?? 1.1));
    const tMeas = rows.map((r) => Number(r[tempCol]));
    const ta = Number(rows[0]?.ambient_temperature_C) || 26;
    const qAh = Number(rows[0]?.cell_capacity_Ah) || 2.2;
    const rInit = Number(rows[0]?.internal_resistance_ohm_pack) || 0.12;

    const simBefore = simulateSingleCell1S1P(sampleMin, loadI, ta, rInit, qAh);
    const beforeMetrics = computeErrorMetrics(tMeas, simBefore.tempC);

    const fits: [number, number, { terminalVoltageV: number[]; tempC: number[] }][] = [];
    for (let rMohm = 60; rMohm <= 200; rMohm += 5) {
      const cand = simulateSingleCell1S1P(sampleMin, loadI, ta, rMohm / 1000, qAh);
      const err = computeErrorMetrics(tMeas, cand.tempC).rmse;
      fits.push([rMohm, err, cand]);
    }
    let best = fits[0];
    for (const f of fits) {
      if (f[1] < best[1]) best = f;
    }
    const okRange = fits.filter((f) => f[1] <= best[1] + 0.5).map((f) => f[0]);
    const afterMetrics = computeErrorMetrics(tMeas, best[2].tempC);

    let voltage: DigitalTwinResult['voltage'];
    if (dataset.columns.includes(voltCol)) {
      const vMeas = rows.map((r) => Number(r[voltCol]));
      voltage = {
        meas: vMeas,
        before: simBefore.terminalVoltageV,
        after: best[2].terminalVoltageV,
        metrics: computeErrorMetrics(vMeas, best[2].terminalVoltageV),
      };
    }

    return {
      mode: 'single_cell_1s1p',
      timeUnit: 'min',
      t: sampleMin,
      meas: tMeas,
      before: simBefore.tempC,
      after: best[2].tempC,
      residuals: tMeas.map((m, i) => m - best[2].tempC[i]),
      bestR25Mohm: best[0],
      loMohm: Math.min(...okRange),
      hiMohm: Math.max(...okRange),
      beforeMetrics,
      afterMetrics,
      voltage,
      provenanceNote:
        'Matched 1S1P single-cell adapter to CSV topology; calibration reduces model residual and does not replace experimental bench validation.',
    };
  }

  const pairs: [number, number][] = [];
  for (const r of rows) {
    let t = Number(r[timeCol]);
    const y = Number(r[tempCol]);
    if (Number.isFinite(t) && Number.isFinite(y)) {
      if (timeCol.toLowerCase().includes('min')) t *= 60;
      pairs.push([t, y]);
    }
  }
  const q = calibrate(cfg, pairs);
  return {
    mode: 'pack_4s_np',
    timeUnit: 's',
    t: q.t,
    meas: q.meas,
    before: q.before,
    after: q.after,
    residuals: q.meas.map((m, i) => m - q.after[i]),
    bestR25Mohm: q.best,
    loMohm: q.lo,
    hiMohm: q.hi,
    beforeMetrics: computeErrorMetrics(q.meas, q.before),
    afterMetrics: computeErrorMetrics(q.meas, q.after),
    provenanceNote:
      'Pack 4S×Np calibration via engine.calibrate; calibration reduces model residual and does not prove experimental validation.',
  };
}
