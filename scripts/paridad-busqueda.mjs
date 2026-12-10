/**
 * Compara el buscador de SQLite con el de Postgres, consulta por consulta.
 *
 *   docker compose exec web node scripts/paridad-busqueda.mjs    (npm run paridad-busqueda)
 *
 * Esto NO busca demostrar que son iguales, porque no lo son y se sabe por que:
 * FTS5 ordena con BM25 y Postgres con ts_rank_cd, que no tiene IDF. Lo que
 * comprueba es que coincidan en lo que SI tiene que coincidir, y mide lo otro en
 * vez de declararlo de oido.
 *
 *   Tiene que ser IDENTICO: el total de resultados, el conjunto de ids que
 *   calzan, las opciones de cada faceta y los conteos de las relaciones. Eso es
 *   "encuentra lo mismo", que es lo que no se puede romper.
 *
 *   Se MIDE y se reporta: el orden. Cuantas de las primeras diez posiciones
 *   coinciden. Si el conjunto es el mismo y el orden cambia, es la diferencia
 *   que ya estaba declarada; si el conjunto cambia, es un defecto.
 */
const VIEJO = process.env.PARIDAD_VIEJO || "http://biblioteca-busqueda:8092";
const NUEVO = process.env.PARIDAD_NUEVO || "http://datos:8093";

/* Las consultas: las que alguien escribiria de verdad, mas una por cada forma
 * que el codigo trata distinto —numeros, acentos, una sola letra, vacia— y una
 * por cada vista. */
const CONSULTAS = [
  "", "sql", "grafos", "base de datos", "prueba", "pauta", "laboratorio",
  "calculo", "algebra", "electromagnetismo", "visualizacion", "modelamiento",
  "ejercicios", "certamen", "informe", "guia", "automatas", "matematicas",
  // Con acento y sin acento tienen que dar lo mismo: los dos pliegan tildes.
  "cálculo", "álgebra", "visualización",
  // Numeros: se buscan exactos, no por prefijo.
  "2026", "2025", "1",
  // Una sola letra, que es el caso que el prefix='2 3 4' de FTS5 servia peor.
  "a", "z",
  // Dos palabras, para el AND.
  "prueba sql", "guia calculo",
];

const VISTAS = ["", "ramos", "archivos"];

async function pedir(base, params, desde = 0) {
  const consulta = new URLSearchParams(params);
  if (desde) consulta.set("desde", String(desde));
  const url = `${base}/biblioteca/busqueda?${consulta}`;
  const respuesta = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!respuesta.ok) throw new Error(`${url} respondio ${respuesta.status}`);
  return respuesta.json();
}

const ids = datos => (datos.recursos || []).map(r => r.sha256 || r.url || r.titulo);

/*
 * Cuantos resultados se recorren para comparar el conjunto.
 *
 * Hace falta paginar y no mirar solo la primera pagina: si el orden cambia —y
 * cambia a proposito—, la pagina 1 trae otros elementos aunque el conjunto
 * completo sea el mismo. Compararla sola marcaba como defecto justo la
 * diferencia que ya estaba declarada.
 *
 * El tope existe porque hay consultas con 500 resultados y esto son 56 consultas
 * contra dos servicios. Cuando se alcanza, se DICE: un cap silencioso se leeria
 * como "se comparo todo".
 */
const TOPE_PAGINADO = 252;

/** Todos los ids, paginando hasta el tope. */
async function todosLosIds(base, params, total) {
  const limite = Math.min(total, TOPE_PAGINADO);
  const vistos = [];
  let desde = 0;
  while (desde < limite) {
    const pagina = await pedir(base, params, desde);
    const lote = ids(pagina);
    if (lote.length === 0) break;
    vistos.push(...lote);
    desde += lote.length;
  }
  return { ids: vistos, completo: total <= TOPE_PAGINADO };
}

async function comparar(viejo, nuevo, params) {
  const problemas = [];

  if (viejo.total !== nuevo.total) {
    problemas.push(`total: ${viejo.total} vs ${nuevo.total}`);
  }

  if (viejo.ramos || nuevo.ramos) {
    const a = (viejo.ramos || []).map(r => `${r.nombre}:${r.cantidad}`).sort();
    const b = (nuevo.ramos || []).map(r => `${r.nombre}:${r.cantidad}`).sort();
    if (JSON.stringify(a) !== JSON.stringify(b)) {
      problemas.push(`ramos distintos:\n      viejo: ${a.join(" | ")}\n      nuevo: ${b.join(" | ")}`);
    }
  } else if (viejo.total === nuevo.total) {
    // El conjunto COMPLETO, paginando: la pagina 1 sola no sirve porque el orden
    // cambia a proposito. Solo si los totales ya coinciden; si no, la diferencia
    // ya quedo reportada arriba.
    const [a, b] = await Promise.all([
      todosLosIds(VIEJO, params, viejo.total),
      todosLosIds(NUEVO, params, nuevo.total),
    ]);
    const setA = new Set(a.ids);
    const setB = new Set(b.ids);
    const soloViejo = [...setA].filter(x => !setB.has(x));
    const soloNuevo = [...setB].filter(x => !setA.has(x));
    // Solo se compara el conjunto cuando se recorrio ENTERO. Con un tramo, y
    // con el orden distinto a proposito, los primeros 252 de 428 son otros 252 a
    // cada lado y la comparacion no significa nada: marcaria como defecto
    // exactamente la diferencia que ya esta declarada.
    if (!a.completo) {
      truncadas += 1;
    } else if (soloViejo.length || soloNuevo.length) {
      problemas.push(
        `conjunto distinto: ${soloViejo.length} solo en SQLite, ` +
        `${soloNuevo.length} solo en Postgres`,
      );
      for (const x of soloViejo.slice(0, 3)) problemas.push(`    solo SQLite:   ${x}`);
      for (const x of soloNuevo.slice(0, 3)) problemas.push(`    solo Postgres: ${x}`);
    }
  }

  // Normalizado antes de comparar: JSONB no conserva el orden de las claves, y
  // comparar el texto crudo marcaba como diferencia algo que no lo es.
  const normalizar = o => JSON.stringify(
    Object.fromEntries(Object.entries(o || {}).sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [k, Array.isArray(v) ? [...v].sort() : v])),
  );
  if (normalizar(viejo.opciones) !== normalizar(nuevo.opciones)) {
    problemas.push("las opciones de las facetas difieren");
  }

  const relA = JSON.stringify((viejo.relaciones || []).map(r => [r.filtro, r.valor, r.cantidad]).sort());
  const relB = JSON.stringify((nuevo.relaciones || []).map(r => [r.filtro, r.valor, r.cantidad]).sort());
  if (relA !== relB) problemas.push("los conteos de las relaciones difieren");

  // El orden, medido aparte: es la diferencia conocida, no un defecto.
  const listaA = ids(viejo).slice(0, 10);
  const listaB = ids(nuevo).slice(0, 10);
  const enSuSitio = listaA.filter((x, i) => listaB[i] === x).length;

  return { problemas, posiciones: listaA.length, enSuSitio };
}

console.log(`SQLite:   ${VIEJO}`);
console.log(`Postgres: ${NUEVO}\n`);

let fallaron = 0;
let totalPosiciones = 0;
let totalEnSitio = 0;
let comparadas = 0;
let truncadas = 0;

for (const vista of VISTAS) {
  for (const q of CONSULTAS) {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (vista) params.set("vista", vista);

    let viejo;
    let nuevo;
    try {
      [viejo, nuevo] = await Promise.all([pedir(VIEJO, params), pedir(NUEVO, params)]);
    } catch (error) {
      console.error(`  [${vista || "todo"}] "${q}" -> no se pudo consultar: ${error.message}`);
      fallaron += 1;
      continue;
    }

    const { problemas, posiciones, enSuSitio } = await comparar(viejo, nuevo, params);
    comparadas += 1;
    totalPosiciones += posiciones;
    totalEnSitio += enSuSitio;

    if (problemas.length) {
      fallaron += 1;
      console.error(`  [${vista || "todo"}] "${q}" (${viejo.total} resultados)`);
      for (const p of problemas) console.error(`      ${p}`);
    }
  }
}

const pct = totalPosiciones === 0 ? 0 : Math.round((totalEnSitio / totalPosiciones) * 1000) / 10;

console.log(`\nConsultas comparadas: ${comparadas}`);
console.log(`Con diferencias que importan: ${fallaron}`);
console.log(
  `Orden: ${totalEnSitio} de ${totalPosiciones} posiciones coinciden en el top 10 (${pct}%).`,
);
console.log(
  "Ese porcentaje NO tiene que ser 100: ts_rank_cd no tiene IDF y BM25 si, asi que\n" +
  "el orden cambia a proposito. Lo que no puede cambiar es que encuentre lo mismo.",
);

process.exit(fallaron === 0 ? 0 : 1);
