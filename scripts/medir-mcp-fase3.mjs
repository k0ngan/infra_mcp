import { performance } from "node:perf_hooks";
import { createHandler } from "../node_modules/mcp-canvas/src/server.mjs";

const [id, ...consultas] = process.argv.slice(2);
const course_id = Number(id);
if (!Number.isSafeInteger(course_id) || course_id < 1 || !consultas.length) {
  throw new Error("Indica el ID del ramo y al menos una consulta.");
}

const ejecutar = createHandler();
const tiempos = [];
const muestras = [];
for (const tema of consultas) {
  for (let i = 0; i < 10; i += 1) {
    const inicio = performance.now();
    const { result } = await ejecutar({
      id: i,
      method: "tools/call",
      params: { name: "canvas_study_sources", arguments: { course_id, tema } },
    });
    if (result.isError) throw new Error(result.content[0].text);
    tiempos.push(performance.now() - inicio);
    muestras.push({ consulta: tema, repeticion: i + 1, mcp_ms: tiempos.at(-1) });
  }
}
tiempos.sort((a, b) => a - b);
console.log(JSON.stringify({
  muestras: tiempos.length,
  p95_mcp_ms: Number(tiempos[Math.ceil(tiempos.length * 0.95) - 1].toFixed(3)),
  tiempos: muestras,
}));
