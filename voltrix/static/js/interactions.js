window.VoltrixCharts = {
  baseLayout(overrides = {}) {
    return Object.assign(
      {
        paper_bgcolor: 'rgba(0,0,0,0)',
        plot_bgcolor: '#0D1524',
        font: { color: '#F1F5F9', family: 'Inter, system-ui, sans-serif', size: 12 },
        xaxis: { gridcolor: 'rgba(148,163,184,0.12)', zerolinecolor: 'rgba(148,163,184,0.2)' },
        yaxis: { gridcolor: 'rgba(148,163,184,0.12)', zerolinecolor: 'rgba(148,163,184,0.2)' },
        margin: { t: 38, r: 16, b: 42, l: 50 },
        autosize: true,
      },
      overrides
    );
  },

  render(elementId, traces, layout = {}) {
    const el = document.getElementById(elementId);
    if (!el || typeof Plotly === 'undefined') return;
    Plotly.react(el, traces, this.baseLayout(layout), {
      responsive: true,
      displaylogo: false,
      displayModeBar: 'hover',
    });
  },

  renderHeatmap(elementId, heat) {
    const el = document.getElementById(elementId);
    if (!el || typeof Plotly === 'undefined' || !heat) return;
    const traces = [
      {
        type: 'heatmap',
        z: heat.z,
        text: heat.text,
        texttemplate: '%{text}',
        colorscale: 'Turbo',
        zmin: heat.zmin,
        zmax: heat.zmax,
        showscale: true,
        colorbar: { tickfont: { color: '#94A3B8', size: 10 }, thickness: 12 },
      },
    ];
    Plotly.react(
      el,
      traces,
      this.baseLayout({
        yaxis: { autorange: 'reversed', visible: false },
        xaxis: { visible: false },
        height: 70 * heat.np + 50,
        margin: { t: 8, r: 24, b: 8, l: 8 },
      }),
      { responsive: true, displaylogo: false }
    );
  },
};
