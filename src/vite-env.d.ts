/// <reference types="vite/client" />

declare module 'plotly.js-dist-min' {
  import type * as PlotlyNS from 'plotly.js';
  const Plotly: typeof PlotlyNS;
  export default Plotly;
}
