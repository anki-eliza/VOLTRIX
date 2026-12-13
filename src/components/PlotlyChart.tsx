import { useEffect, useRef } from 'react';
import Plotly from 'plotly.js-dist-min';
import type { Data, Layout, Config } from 'plotly.js';

interface PlotlyChartProps {
  data: Data[];
  layout: Partial<Layout>;
  config?: Partial<Config>;
  className?: string;
}

export function PlotlyChart({ data, layout, config, className }: PlotlyChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const mergedLayout: Partial<Layout> = {
      font: { family: 'Inter, system-ui, sans-serif', size: 12, color: '#F1F5F9' },
      paper_bgcolor: 'rgba(0,0,0,0)',
      plot_bgcolor: '#0D1524',
      autosize: true,
      xaxis: {
        gridcolor: 'rgba(148, 163, 184, 0.12)',
        zerolinecolor: 'rgba(148, 163, 184, 0.2)',
        ...(layout.xaxis ?? {}),
      },
      yaxis: {
        gridcolor: 'rgba(148, 163, 184, 0.12)',
        zerolinecolor: 'rgba(148, 163, 184, 0.2)',
        ...(layout.yaxis ?? {}),
      },
      ...layout,
    };

    const mergedConfig: Partial<Config> = {
      responsive: true,
      displayModeBar: 'hover',
      displaylogo: false,
      ...config,
    };

    void Plotly.react(el, data, mergedLayout, mergedConfig);
  }, [data, layout, config]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const ro = new ResizeObserver(() => {
      if (el) {
        void Plotly.Plots.resize(el);
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      Plotly.purge(el);
    };
  }, []);

  return <div ref={containerRef} className={className ?? 'w-full'} />;
}
