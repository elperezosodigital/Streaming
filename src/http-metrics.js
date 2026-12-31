// Métricas agregadas, acotadas y sin guardar URLs, tokens ni datos del usuario.
'use strict';
const { performance } = require('node:perf_hooks');
class HttpMetrics {
  constructor(size = 2048) {
    this.samples = new Float64Array(size);
    this.cursor = 0; this.count = 0; this.total = 0; this.errors = 0; this.aborted = 0; this.active = 0;
    this.lastELU = performance.eventLoopUtilization();
  }
  start() {
    const start = performance.now(); this.active++;
    let done = false;
    return (status, aborted = false) => {
      if (done) return;
      done = true; this.active--; this.total++;
      if (aborted) this.aborted++;
      if (status >= 500) this.errors++;
      this.samples[this.cursor] = performance.now() - start;
      this.cursor = (this.cursor + 1) % this.samples.length;
      this.count = Math.min(this.count + 1, this.samples.length);
    };
  }
  snapshot() {
    const sorted = Array.from(this.samples.subarray(0,this.count)).sort((a,b)=>a-b);
    const p = q => sorted.length ? Math.round(sorted[Math.floor((sorted.length-1)*q)]*100)/100 : null;
    const now = performance.eventLoopUtilization();
    const elu = performance.eventLoopUtilization(now, this.lastELU);
    this.lastELU = now;
    return { active:this.active, requests:this.total, errors5xx:this.errors, aborted:this.aborted,
      sampleCount:this.count, p50Ms:p(.5), p95Ms:p(.95), eventLoopUtilization:Math.round(elu.utilization*1000)/1000 };
  }
}
module.exports = { HttpMetrics };
