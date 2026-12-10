/**
 * Compara el cuadro de adopcion calculado en memoria con el calculado en SQL.
 *
 *   node scripts/paridad-metricas.mjs       (o: npm run paridad)
 *
 * Esto es lo que autoriza a cortar. Mientras las dos salidas no coincidan campo
 * por campo, `servidor.mjs` sigue sirviendo el calculo en JS y el de SQL es solo
 * una promesa. Con 24 eventos la comparacion es EXACTA, no estadistica: no hay
 * margen de tolerancia que esconda un error de agregacion.
 *
 * El `ahora` se fija en los dos lados a proposito. `dias_desde_ultima` depende
 * del reloj, asi que llamar a los dos con instantes distintos haria fallar la
 * comparacion por algo que no es un defecto.
 *
 * Necesita la plataforma arriba con PLATAFORMA_DATOS_URL declarada:
 *
 *   docker compose exec web node scripts/paridad-metricas.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resumenDeAdopcion, hayBase, salud } from "../web/src/datos.mjs";
import { EVENTOS, resumen } from "../web/src/metricas.mjs";
import { listarUsuarios } from "../web/src/usuarios.mjs";

/** Las diferencias entre dos valores, con la ruta de cada una. */
function diferencias(esperado, obtenido, ruta = "") {
  const encontradas = [];

  if (esperado === obtenido) return encontradas;

  const tipo = v => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
  if (tipo(esperado) !== tipo(obtenido)) {
    encontradas.push({ ruta: ruta || "(raiz)", memoria: esperado, sql: obtenido });
    return encontradas;
  }

  if (Array.isArray(esperado)) {
    if (esperado.length !== obtenido.length) {
      encontradas.push({
        ruta: `${ruta}.length`,
        memoria: esperado.length,
        sql: obtenido.length,
      });
      return encontradas;
    }
    for (let i = 0; i < esperado.length; i += 1) {
      encontradas.push(...diferencias(esperado[i], obtenido[i], `${ruta}[${i}]`));
    }
    return encontradas;
  }

  if (esperado !== null && typeof esperado === "object") {
    const claves = new Set([...Object.keys(esperado), ...Object.keys(obtenido)]);
    for (const clave of claves) {
      encontradas.push(...diferencias(esperado[clave], obtenido[clave], ruta ? `${ruta}.${clave}` : clave));
    }
    return encontradas;
  }

  encontradas.push({ ruta: ruta || "(raiz)", memoria: esperado, sql: obtenido });
  return encontradas;
}

if (!hayBase()) {
  console.error(
    "Falta PLATAFORMA_DATOS_URL. Esto se corre dentro del contenedor:\n" +
    "  docker compose exec web node scripts/paridad-metricas.mjs",
  );
  process.exit(1);
}

const viva = await salud();
if (!viva?.ok) {
  console.error("El servicio de datos no responde. Revisa: docker compose ps datos");
  process.exit(1);
}
console.log(`servicio de datos vivo, esquema v${viva.migracion}`);

const usuarios = await listarUsuarios();
// El mismo instante para los dos. Ver la cabecera.
const ahora = Date.now();

const enMemoria = resumen(usuarios, ahora);
const enSql = await resumenDeAdopcion(usuarios, ahora);

if (!enSql) {
  console.error("El resumen en SQL devolvio null: la base no contesto.");
  process.exit(1);
}

// `generado` se saca de la comparacion: lo pone cada lado con su propio reloj y
// no es un dato agregado, es una marca de tiempo de la respuesta.
const { generado: _g, ...memoriaSinFecha } = enMemoria;

const encontradas = diferencias(memoriaSinFecha, enSql);

console.log(`\ndatos reales: ${enMemoria.totales.eventos_registrados} eventos, ${usuarios.length} usuarios`);
if (enMemoria.totales.eventos_registrados !== enSql.totales.eventos_registrados) {
  console.error(
    `  OJO: el registro tiene ${enMemoria.totales.eventos_registrados} eventos y la base ` +
    `${enSql.totales.eventos_registrados}. El cargador va atrasado.`,
  );
}

function informar(titulo, encontradas) {
  if (encontradas.length === 0) {
    console.log(`  ${titulo}: identicos campo por campo.`);
    return true;
  }
  console.error(`  ${titulo}: ${encontradas.length} diferencia(s).`);
  for (const d of encontradas.slice(0, 25)) {
    console.error(`    ${d.ruta}`);
    console.error(`      memoria: ${JSON.stringify(d.memoria)}`);
    console.error(`      sql:     ${JSON.stringify(d.sql)}`);
  }
  if (encontradas.length > 25) console.error(`    ... y ${encontradas.length - 25} mas`);
  return false;
}

const bien = [informar("datos reales", encontradas)];

/* ───────── La carga sintetica ─────────
 *
 * Los datos reales son 24 eventos de una persona, y con eso la comparacion
 * pasa sin ejercitar nada de lo que de verdad puede estar mal. Esto construye
 * los casos limite a mano:
 *
 *   - varios usuarios, y uno SIN NINGUN evento (el que hay que mirar en el
 *     informe y el que desaparece si se recorren solo los eventos)
 *   - varios dias distintos, para que `dias_activos` y `vuelve` signifiquen algo
 *   - dos eventos a los lados de la medianoche UTC, que es donde el
 *     agrupamiento por dia se rompe si alguien usa la zona del contenedor
 *   - un evento viejo, para que `activo_ultimos_7_dias` sea falso en alguien
 *   - eventos con y sin `d`
 *   - encuestas con y sin la nota `sirvio`, para el promedio
 *
 * Nada de esto toca la medicion real: el JSONL sintetico va a una carpeta
 * temporal y el lado SQL lo agrega en tablas TEMPORARY que mueren con la
 * transaccion.
 */
const DIA = 24 * 60 * 60 * 1000;
const base = Date.UTC(2026, 10, 1, 12, 0, 0); // 1 de noviembre de 2026, 12:00 UTC

const sinteticos = [
  // ana: recorrido completo, tres dias distintos, activa
  { t: new Date(base).toISOString(), u: "ana", e: EVENTOS.ALTA, d: { via: "registro" } },
  { t: new Date(base + 60_000).toISOString(), u: "ana", e: EVENTOS.SESION },
  { t: new Date(base + 120_000).toISOString(), u: "ana", e: EVENTOS.COOKIE },
  { t: new Date(base + DIA).toISOString(), u: "ana", e: EVENTOS.SINCRONIZACION },
  { t: new Date(base + DIA + 1000).toISOString(), u: "ana", e: EVENTOS.GUIA },
  { t: new Date(base + 2 * DIA).toISOString(), u: "ana", e: EVENTOS.CHAT },
  { t: new Date(base + 2 * DIA + 500).toISOString(), u: "ana", e: EVENTOS.CHAT },

  // beto: justo a los lados de la medianoche UTC. Son DOS dias en UTC y UNO
  // solo en Santiago (UTC-3), asi que si el SQL usa la zona del contenedor,
  // `dias_activos` y `vuelve` salen distintos y esto lo caza.
  { t: "2026-11-05T23:59:59.000Z", u: "beto", e: EVENTOS.SESION },
  { t: "2026-11-06T00:00:01.000Z", u: "beto", e: EVENTOS.SESION },
  { t: "2026-11-06T02:30:00.000Z", u: "beto", e: EVENTOS.COOKIE },

  // caro: un solo dia y hace mucho. No vuelve y no esta activa.
  { t: "2026-01-15T08:00:00.000Z", u: "caro", e: EVENTOS.SESION },
  { t: "2026-01-15T08:05:00.000Z", u: "caro", e: EVENTOS.GUIA },

  // Un usuario que NO esta en la lista: sus eventos cuentan en el total del
  // registro pero no deben aparecer en ninguna fila.
  { t: "2026-11-02T10:00:00.000Z", u: "fantasma", e: EVENTOS.SESION },
];

const usuariosSinteticos = [
  { id: "ana", nombre: "Ana", correo: "ana@utem.cl", rol: "estudiante" },
  { id: "beto", nombre: "Beto", correo: "beto@utem.cl", rol: "estudiante" },
  { id: "caro", nombre: "Caro", correo: "caro@utem.cl", rol: "admin" },
  // Sin un solo evento, a proposito.
  { id: "dani", nombre: "Dani", correo: "dani@utem.cl", rol: "estudiante" },
];

const encuestasSinteticas = {
  ana: {
    respondida: "2026-11-03T15:00:00.000Z",
    actualizada: "2026-11-04T15:00:00.000Z",
    respuestas: { sirvio: 5, comentario: "sirvio para la prueba" },
  },
  // Sin la nota `sirvio`: tiene que contar como respondida y quedar fuera del
  // promedio.
  beto: { respondida: "2026-11-06T09:00:00.000Z", respuestas: { comentario: "ok" } },
  caro: { respondida: "2026-01-16T09:00:00.000Z", respuestas: { sirvio: 2 } },
};

const dirTemporal = fs.mkdtempSync(path.join(os.tmpdir(), "paridad-"));
const metricasPrevias = process.env.PLATAFORMA_METRICAS;
try {
  process.env.PLATAFORMA_METRICAS = dirTemporal;
  fs.writeFileSync(
    path.join(dirTemporal, "eventos.jsonl"),
    sinteticos.map(e => JSON.stringify(e)).join("\n") + "\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(dirTemporal, "encuestas.json"),
    JSON.stringify(encuestasSinteticas, null, 2),
    "utf8",
  );

  // Un `ahora` fijo y no Date.now(): `dias_desde_ultima` y
  // `activo_ultimos_7_dias` dependen del reloj, y con fechas inventadas hay que
  // fijar el presente o la prueba cambia de resultado cada dia.
  const ahoraFijo = Date.UTC(2026, 10, 8, 12, 0, 0); // 8 de noviembre, 12:00 UTC

  const memoriaSint = resumen(usuariosSinteticos, ahoraFijo);
  const sqlSint = await resumenDeAdopcion(usuariosSinteticos, ahoraFijo, {
    eventos: sinteticos,
    encuestas: encuestasSinteticas,
  });

  console.log(`\ncarga sintetica: ${sinteticos.length} eventos, ${usuariosSinteticos.length} usuarios`);
  if (!sqlSint) {
    console.error("  el resumen en SQL devolvio null");
    bien.push(false);
  } else {
    const { generado: _s, ...sinFecha } = memoriaSint;
    bien.push(informar("carga sintetica", diferencias(sinFecha, sqlSint)));
  }
} finally {
  if (metricasPrevias === undefined) delete process.env.PLATAFORMA_METRICAS;
  else process.env.PLATAFORMA_METRICAS = metricasPrevias;
  fs.rmSync(dirTemporal, { recursive: true, force: true });
}

if (bien.every(Boolean)) {
  console.log("\nPARIDAD: las dos pasadas coinciden. Se puede cortar.");
  process.exit(0);
}
console.error("\nPARIDAD: hay diferencias. NO cortar todavia.");
process.exit(1);
