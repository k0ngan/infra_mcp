import { performance } from "node:perf_hooks";
import { versions } from "node:process";

const DIRECTO = process.env.BIBLIOTECA_DIRECTO || "http://datos:8093";
const PUBLICO = process.env.BIBLIOTECA_PUBLICO || "http://biblioteca-publica";
const consultas = ["sql", "grafos", "cálculo", "prueba", "laboratorio"];
const repeticiones = 10;

async function consultar(base, q) {
  const parametros = new URLSearchParams({ q, vista: "archivos" });
  const inicio = performance.now();
  const res = await fetch(base + "/biblioteca/busqueda?" + parametros, {
    signal: AbortSignal.timeout(10000),
  });
  const cuerpo = await res.text();
  const ms = performance.now() - inicio;
  if (!res.ok) throw new Error("La consulta respondió HTTP " + res.status);
  return { ms, datos: JSON.parse(cuerpo) };
}

for (const q of consultas) {
  await consultar(DIRECTO, q);
  await consultar(PUBLICO, q);
}
const muestras = [];
for (const consulta of consultas) {
  for (let repeticion = 1; repeticion <= repeticiones; repeticion++) {
    const orden = repeticion % 2 ? [DIRECTO, PUBLICO] : [PUBLICO, DIRECTO];
    const resultados = new Map();
    for (const base of orden) resultados.set(base, await consultar(base, consulta));
    const directo = resultados.get(DIRECTO);
    const proxy = resultados.get(PUBLICO);
    muestras.push({
      consulta, repeticion, directo_ms: directo.ms, nginx_ms: proxy.ms,
      total_directo: directo.datos.total, total_nginx: proxy.datos.total,
      mismo_cuerpo: JSON.stringify(directo.datos) === JSON.stringify(proxy.datos),
    });
  }
}

async function obtener(ruta) {
  const res = await fetch(PUBLICO + ruta, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error("La verificación respondió HTTP " + res.status);
  return res;
}
const portada = await obtener("/biblioteca/");
const catalogo = await (await obtener("/biblioteca/datos/catalogo.json")).json();
const busqueda = (await consultar(PUBLICO, "sql")).datos;
const tipo = busqueda.recursos[0].tipo;
const filtros = new URLSearchParams({ q: "sql", vista: "archivos", tipo });
const filtrado = await (await obtener("/biblioteca/busqueda?" + filtros)).json();
const pdf = catalogo.find(item => item.visor === "pdf" &&
  /^\/biblioteca\/datos\/(vistas|documentos)\//.test(item.url));
if (!pdf) throw new Error("El catálogo no incluye una vista PDF local");
const vista = await obtener(pdf.url);
const lector = vista.body.getReader();
const { value } = await lector.read();
await lector.cancel();
const firma_pdf = String.fromCharCode(...value.subarray(0, 5)) === "%PDF-";
const p95 = campo => {
  const ordenadas = muestras.map(m => m[campo]).sort((a, b) => a - b);
  return Number(ordenadas[Math.ceil(ordenadas.length * .95) - 1].toFixed(3));
};

console.log(JSON.stringify({
  fecha_utc: new Date().toISOString(), node: versions.node, repeticiones,
  p95_directo_ms: p95("directo_ms"), p95_nginx_ms: p95("nginx_ms"),
  respuestas_identicas: muestras.filter(m => m.mismo_cuerpo).length,
  pruebas: {
    portada_http: portada.status, catalogo_recursos: catalogo.length,
    sql_total: busqueda.total, filtro_tipo: tipo, filtro_total: filtrado.total,
    tipo_consistente: filtrado.recursos.length > 0 && filtrado.recursos.every(r => r.tipo === tipo),
    pdf_http: vista.status, firma_pdf,
  },
  muestras,
}, null, 2));
