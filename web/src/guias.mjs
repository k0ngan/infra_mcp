/**
 * Guias de estudio: de un tema a un PDF, pasando por el material del alumno.
 *
 * ───────── Quien decide que ─────────
 *
 * El reparto es el mismo que ya defiende el chat, llevado un paso mas lejos:
 *
 *   1. El CODIGO busca el material (`canvas_study_sources`), arma el esqueleto
 *      de secciones y le asigna a cada una sus citas.
 *   2. El MODELO redacta UNA seccion por llamada, con el material de esa seccion
 *      y nada mas, y devuelve prosa. No devuelve estructura, no elige fuentes y
 *      no escribe las citas.
 *   3. El CODIGO valida, escribe la nota con `canvas_write_study_guide` y compila
 *      el PDF.
 *
 * El punto 2 es el que importa. `canvas_write_study_guide` falla si una seccion
 * declara una cita que no corresponde a material sincronizado, y eso es a
 * proposito: es lo que hace la guia auditable. Si las citas las escribiera el
 * modelo, esa validacion seria una fuente constante de fallos; poniendolas el
 * codigo, no puede fallar nunca por una cita inventada.
 *
 * ───────── Por que no se usa `format: "json"` de Ollama ─────────
 *
 * Se penso y se descarto. El modo JSON garantiza JSON sintactico, no un esquema
 * correcto: con un modelo de 8B se puede esperar que pierda una clave o anide
 * distinto. Pero sobre todo, aca no queda NADA que estructurar: los encabezados
 * y las citas ya los decide el codigo. Pedir JSON solo gastaria la atencion del
 * modelo en comillas y llaves, y la prosa sale peor. Es la misma leccion que ya
 * esta escrita en agente.mjs sobre los tool_calls.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  MODELO,
  PERFIL,
  armarBloques,
  esIndice,
  limpiarTema,
  recortarAlTope,
  redactarProsa,
  sinRazonamiento,
  soloCitasReales,
} from "./agente.mjs";
import { llamar } from "./canvas.mjs";
import { compilar, documentoDeGuia } from "./latex.mjs";
import { carpetaDelRamo } from "./vault.mjs";

/*
 * Seis secciones son seis llamadas al modelo, estrictamente en fila.
 *
 * Secuencial a proposito, y conviene dejarlo escrito porque la tentacion de
 * paralelizarlo es inmediata: Ollama atiende una peticion por vez con un solo
 * modelo cargado, asi que dos secciones a la vez se pelean el mismo cuello de
 * botella y ademas duplican el cache de atencion en la VRAM. Saldria mas lento,
 * no mas rapido.
 */
export const MAXIMO_SECCIONES = 6;

/** Debajo de esto no es un parrafo, es el modelo carraspeando. */
export const MINIMO_PROSA = 40;

/* Dos fuentes mas cortas que esto se juntan en una sola seccion. */
const SECCION_CORTA = 1200;

const FORMATOS = { pdf: "application/pdf", tex: "text/plain; charset=utf-8", md: "text/markdown; charset=utf-8" };

const AVISOS = new Set(["anuncio", "tarea"]);

function fallo(mensaje, estado = 400) {
  return Object.assign(new Error(mensaje), { estado });
}

/* ───────── Nombres y titulos ───────── */

/*
 * Espejo de `sanitizeName` del MCP (src/vault.mjs). No se importa el modulo
 * interno a proposito: todo lo que esta plataforma le pide al MCP pasa por
 * `llamar`. Lo que si hace falta es saber como va a quedar el nombre del archivo
 * para encontrar el PDF al lado de la nota, y un test amarra que los dos sigan
 * de acuerdo.
 */
const ILEGALES = /[<>:"/\\|?*\x00-\x1f]/g;

export function nombreDeGuia(titulo) {
  const limpio = String(titulo ?? "")
    .replace(ILEGALES, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "")
    .slice(0, 150);
  return limpio || "sin-nombre";
}

/** Un titulo que se entiende en una lista de veinte: tema y fecha. */
export function tituloPorDefecto({ tema, fecha = new Date() } = {}) {
  const dia = [
    fecha.getFullYear(),
    String(fecha.getMonth() + 1).padStart(2, "0"),
    String(fecha.getDate()).padStart(2, "0"),
  ].join("-");
  const asunto = String(tema || "").trim();
  return asunto ? `Guia - ${asunto} - ${dia}` : `Guia de estudio - ${dia}`;
}

/** "512099 - 143867_EJERCICIOSSEMANA7.pdf" -> "Ejerciciossemana7". */
export function tituloDeFuente(fuente) {
  // La vista general del curso se llama "Curso" en el vault, que como titulo de
  // seccion no dice nada.
  if (fuente.tipo === "curso") return "Vista general del ramo";

  const crudo = String(fuente.titulo || fuente.cita || "")
    .replace(/^\d+\s*-\s*/, "")
    .replace(/\.[a-z0-9]{1,5}$/i, "")
    .replace(/^\d+_/, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!crudo) return "Material del ramo";
  const corto = crudo.length > 70 ? `${crudo.slice(0, 70).trim()}…` : crudo;
  return corto.charAt(0).toUpperCase() + corto.slice(1);
}

/* ───────── El esqueleto ───────── */

/*
 * Lo que ve el modelo por seccion. Deliberadamente poco: ver agente.mjs.
 *
 * Los terminos del tema se pasan porque el recorte por fuente los necesita: sin
 * ellos, de un documento largo se conservan los primeros 1200 caracteres y el
 * pasaje que habla del tema se puede ir en el recorte. Esta contado con el caso
 * real en `recortarAlTope`.
 */
function material(fuentes, terminos = []) {
  return armarBloques(fuentes, {
    presupuesto: PERFIL.presupuestoSeccion,
    tope: PERFIL.topeFuenteSeccion,
    terminos,
  }).join("\n\n");
}

const largoDe = fuente => (fuente.pasajes || []).join("\n").trim().length;

/**
 * Que secciones tiene la guia y con que material se escribe cada una.
 *
 * Tres reglas, y las tres salen de lo que ya se aprendio con el chat:
 *
 *   - Anuncios y tareas van JUNTOS en la primera seccion. Un anuncio es el que
 *     dice "la prueba 2 entra hasta la unidad IV"; repartido entre secciones de
 *     contenido, ese dato se diluye y la guia deja de responder lo que mas se
 *     pregunta.
 *   - Los modulos describen como viene organizada la materia, que es una seccion
 *     por si sola y no se mezcla con el contenido.
 *   - El resto va una seccion por fuente, fusionando las cortas para no producir
 *     secciones de tres frases.
 *
 * Las fuentes sin pasajes se descartan antes de todo: un adjunto sin texto
 * extraido existe, pero no aporta ni una palabra.
 */
export function armarEsqueleto(fuentes, { maximo = MAXIMO_SECCIONES, terminos = [] } = {}) {
  const utiles = (fuentes || []).filter(f => largoDe(f) > 0);
  if (!utiles.length) return [];

  const secciones = [];

  const avisos = utiles.filter(f => AVISOS.has(f.tipo));
  if (avisos.length) {
    secciones.push({
      encabezado: "Lo que dijo el profesor: fechas y alcance",
      fuentes: avisos.map(f => f.cita),
      material: material(avisos, terminos),
    });
  }

  const modulos = utiles.filter(f => f.tipo === "modulo");
  if (modulos.length) {
    secciones.push({
      encabezado: "Como viene organizada la materia",
      fuentes: modulos.map(f => f.cita),
      material: material(modulos, terminos),
    });
  }

  /*
   * La ficha del curso queda fuera, y no por capricho de formato.
   *
   * Esa nota es el INDICE del ramo: su texto son enlaces de Obsidian
   * ("[[Canvas/.../Archivos/1230990 - Apunte.pdf]]"), no materia. Darsela al
   * modelo como material de una seccion no produce una guia, produce una de dos
   * cosas, segun el modelo: una lista de rutas de archivo copiadas tal cual, o
   * un parrafo explicando que no encontro nada. Las dos son una seccion perdida
   * en el PDF, y se midieron las dos en `scripts/banco-de-modelos.mjs`.
   *
   * El codigo ya sabia esto a medias: `generarGuia` falla con 404 cuando la
   * ficha es la UNICA fuente con texto. Esto solo lo hace consistente para
   * cuando hay otras — y por eso ese 404 sigue siendo el que avisa, con su
   * mensaje, en vez de salir una guia vacia.
   */
  const contenido = utiles.filter(
    f => !AVISOS.has(f.tipo) && f.tipo !== "modulo" && f.tipo !== "curso",
  );
  let acumuladas = [];

  const cerrar = () => {
    if (!acumuladas.length) return;
    secciones.push({
      encabezado: acumuladas.length === 1
        ? tituloDeFuente(acumuladas[0])
        : `${tituloDeFuente(acumuladas[0])} y otros apuntes`,
      fuentes: acumuladas.map(f => f.cita),
      material: material(acumuladas, terminos),
    });
    acumuladas = [];
  };

  for (const fuente of contenido) {
    acumuladas.push(fuente);
    const juntas = acumuladas.reduce((suma, f) => suma + largoDe(f), 0);
    if (juntas >= SECCION_CORTA) cerrar();
  }
  cerrar();

  return secciones.slice(0, maximo);
}

/* ───────── Validacion ───────── */

/**
 * Cinturon y tirantes antes de llamar al MCP.
 *
 * Por construccion las citas las pone el codigo, asi que esto no deberia
 * descartar nunca nada: si lo hace, es un error nuestro y queda anotado. Una
 * seccion que se queda sin ninguna cita se elimina, porque el MCP la rechazaria
 * entera con "no declara fuentes" y se perderia la guia completa por una
 * seccion.
 */
export function validarCitas(secciones, citasValidas) {
  const validas = new Set(citasValidas || []);
  const descartadas = [];
  const limpias = [];

  for (const seccion of secciones || []) {
    const fuentes = (seccion.fuentes || []).filter(cita => {
      if (validas.has(cita)) return true;
      descartadas.push({ seccion: seccion.encabezado, cita });
      return false;
    });
    if (fuentes.length) limpias.push({ ...seccion, fuentes });
  }

  return { secciones: limpias, descartadas };
}

/* ───────── La prosa del modelo ───────── */

/* Exportado para que `scripts/banco-de-modelos.mjs` mida el prompt de verdad y
 * no una copia que se desincroniza en cuanto alguien ajuste una linea. */
export const SISTEMA_GUIA = [
  "Escribes UNA seccion de una guia de estudio para un estudiante de la UTEM.",
  "Usas SOLO el MATERIAL que viene en el mensaje. No agregas conocimiento propio.",
  "Nunca inventas datos, formulas, fechas ni nombres que no esten en el material.",
  // Un 8B escribe el encabezado igual si no se le prohibe, y despues sale
  // repetido en el PDF debajo del \section que ya puso el codigo.
  "NO escribes el encabezado de la seccion: ya esta puesto.",
  "NO escribes una linea 'Fuentes:': las citas las pone la plataforma.",
  "Escribe en prosa sin títulos de Markdown ni bloques de código. Usa $...$ para variables y fórmulas dentro del párrafo y $$...$$ en una línea aparte para una ecuación central. Conserva exponentes, subíndices y unidades. Explica una fórmula ilegible solo si el pasaje describe la relación con claridad.",
  "Si la extracción separó o perdió símbolos, operadores de integración o exponentes, omite esa ecuación en vez de reconstruirla. Conserva los operadores de las ecuaciones que sí están completas.",
  "Escribe 2 o 3 párrafos breves, o hasta 4 viñetas. Da primero la fórmula central y define sus variables. Termina cada oración.",
  "Conserva literalmente los valores, unidades, fechas, nombres y condiciones importantes. Si dos fuentes discrepan, atribuye cada version a su fuente.",
  "Explica los conceptos y procedimientos de los pasajes. Incluye una pregunta corta de repaso solo cuando la respuesta esté explícita en la fuente.",
  "Si el material incluye un ejercicio desarrollado, explica sus pasos con los datos y las fórmulas del original.",
  "Cita cada afirmacion importante con la clave exacta del bloque que la respalda, entre parentesis.",
  "Si los pasajes no permiten redactar una seccion fiel, devuelve solo MATERIAL_INSUFICIENTE.",
  "Español de Chile, directo y sin rodeos.",
].join(" ");

const PREAMBULOS = /^(aqui|aquí|claro|por supuesto|perfecto|entendido|bien)\b[^\n]*:\s*$/i;

/**
 * Deja la respuesta del modelo en prosa limpia.
 *
 * Todo lo que se quita aca es algo que el modelo filtra igual aunque el prompt se
 * lo prohiba. Los patrones se ganaron contra llama3.1:8b y se quedan tal cual al
 * cambiar de modelo: uno que razona tiende a escribir "Claro, aqui esta la
 * seccion:" DESPUES de su bloque de pensamiento, no menos. Este archivo es el
 * unico registro de por que existe cada regex.
 *
 * Lo primero que corre es la limpieza de razonamiento, y el orden importa: el
 * pensamiento del modelo suele repetir las claves de cita que acaba de leer, y
 * esas claves si estan permitidas, asi que el filtro de citas de mas abajo no las
 * borraria y el PDF terminaria con el razonamiento citado como si fuera prosa.
 *
 * La parte que no es cosmetica es la ultima: una cita inline que el modelo se
 * invento se borra, porque un `(archivo:999)` impreso en el PDF es exactamente lo
 * que esta plataforma promete no hacer.
 */
/*
 * Para comparar un encabezado con lo que escribio el modelo.
 *
 * Sin acentos, sin mayusculas y sin signos: el modelo repite el encabezado con
 * dos puntos al final, o sin la tilde, o en mayusculas, y las tres veces es el
 * mismo encabezado repetido.
 */
const comparable = texto => String(texto || "")
  .toLowerCase()
  .normalize("NFD").replace(/[̀-ͯ]/g, "")
  .replace(/[^a-z0-9 ]/g, " ")
  .replace(/\s+/g, " ")
  .trim();

export function limpiarProsa(texto, citasPermitidas = [], encabezado = "") {
  const permitidas = new Set(citasPermitidas);
  const repetido = comparable(encabezado);

  let limpio = sinRazonamiento(texto)
    .replace(/\r\n/g, "\n")
    .replace(/^\s*```[a-z]*\s*$/gim, "")
    .trim();

  const lineas = limpio.split("\n");
  while (lineas.length) {
    const primera = lineas[0].trim();
    const esElEncabezado = repetido && comparable(primera) === repetido;
    if (
      !primera ||
      PREAMBULOS.test(primera) ||
      /^#{1,6}\s/.test(primera) ||
      /^\*\*[^*]+\*\*:?$/.test(primera) ||
      // El prompt lo prohibe y el modelo lo escribe igual. Sin esto quedaba
      // impreso debajo del \section que ya puso el codigo, repetido.
      esElEncabezado
    ) {
      lineas.shift();
      continue;
    }
    break;
  }
  while (lineas.length && /^\s*(fuentes?|citas?)\s*:/i.test(lineas[lineas.length - 1])) lineas.pop();

  limpio = lineas.join("\n")
    // El bucle de arriba solo mira las lineas de ARRIBA, asi que un `###` en
    // medio del cuerpo pasaba entero: el generador de LaTeX escapa el `#` y
    // terminaba impreso como "\#\#\#" en el PDF.
    .replace(/^#{1,6}[ \t]+/gm, "")
    // Vinetas al formato que pide SISTEMA_GUIA. `latex.mjs` ya agrupa en un
    // itemize las lineas que empiezan con "- " o "* ", asi que lo que esto
    // arregla son las otras: un "•" o un "·" quedaba como un parrafo suelto con
    // la vineta impresa dentro del texto.
    .replace(/^[ \t]*[*•·][ \t]+/gm, "- ")
    .replace(/\*\*/g, "")
    .replace(/[ \t]+([.,;:])/g, "$1")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();

  /*
   * El filtro de citas inventadas vive en agente.mjs y aca se usa el mismo.
   *
   * Estaba escrito dos veces, y las dos miraban un parentesis con UNA clave
   * adentro. El caso que se les escapaba aparecio probando el ayudante contra el
   * vault real: el modelo junta varias claves en un solo parentesis, y ahi el
   * filtro no hacia nada. Arreglarlo en un solo lugar es la unica forma de que
   * no vuelva a quedar a medias.
   */
  limpio = soloCitasReales(limpio, [...permitidas]).trim();

  return limpio.length >= MINIMO_PROSA ? limpio : "";
}

/** Cuando el modelo no sirve o no esta: el material tal cual, rotulado. */
function extractoLiteral(seccion) {
  const texto = String(seccion.material || "")
    // Los bloques vienen rotulados "[cita — titulo]"; en el PDF la cita ya va al
    // pie de la seccion, asi que el rotulo sobra.
    .replace(/^\[[^\]]+\]\n/gm, "")
    .trim();
  return `Extracto literal de tu material:\n\n${texto}`;
}

function procedenciaDeAdjuntos(carpeta, citas) {
  try {
    const registro = JSON.parse(fs.readFileSync(path.join(carpeta, ".fase3-procedencia.json"), "utf8"));
    return Object.fromEntries(citas.flatMap(cita => {
      const fuente = registro.fuentes?.[cita.cita];
      return fuente ? [[cita.cita, { ...fuente, corrida: registro.corrida }]] : [];
    }));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}

/**
 * La prosa de cada seccion, una por vez.
 *
 * Esta separada de `generarGuia` para poder probarla: generar una guia completa
 * escribe en el vault y llama a pdflatex, y lo que hay que verificar aca es otra
 * cosa —que un modelo caido no arrastre la guia entera— asi que el redactor se
 * puede inyectar.
 *
 * `avisos` se recibe y se escribe en vez de devolverse: el llamador junta en la
 * misma lista los avisos de las fuentes excluidas y los de la redaccion, y el
 * orden en que salen al pie del PDF es el orden en que ocurrieron.
 */
export async function redactarSecciones(esqueleto, {
  tema = "",
  sinModelo = false,
  avisos = [],
  reportar = () => {},
  redactor = redactarProsa,
} = {}) {
  const redactadas = [];

  /*
   * Si el modelo se cae, se deja de intentar para toda la guia.
   *
   * Antes no: con Ollama apagado, cada una de las seis secciones pagaba su
   * timeout completo —media hora de reloj para terminar con una guia de puros
   * extractos— y el pie del PDF salia con seis copias del mismo aviso.
   */
  let modeloCaido = false;

  for (const [indice, seccion] of esqueleto.entries()) {
    reportar(
      indice,
      sinModelo
        ? `extrayendo "${seccion.encabezado}"`
        : `redactando "${seccion.encabezado}" (${indice + 1} de ${esqueleto.length})`,
    );

    let cuerpo = "";
    let origen = "extracto";

    if (!sinModelo && !modeloCaido) {
      // Un reintento y nada mas. Si el modelo no colabora dos veces seguidas,
      // el material tal cual es mejor que seguir insistiendo.
      for (let intento = 0; intento < 2 && !cuerpo; intento += 1) {
        try {
          const prosa = await redactor({
            sistema: SISTEMA_GUIA,
            instruccion: `Escribe la seccion "${seccion.encabezado}" de una guia sobre "${tema}".`,
            material: seccion.material,
            temperatura: 0,
            tokens: Math.max(900, PERFIL.tokensProsa),
          });
          const referencias = prosa.match(/\b(?:archivo|pagina|anuncio|tarea|modulo|discusion):\d+\b/gi) || [];
          const fueraDeSeccion = referencias.some(cita => !seccion.fuentes.includes(cita));
          if (!fueraDeSeccion && !/\bMATERIAL_INSUFICIENTE\b/i.test(prosa)) {
            cuerpo = limpiarProsa(prosa, seccion.fuentes, seccion.encabezado);
          }
          if (cuerpo) origen = "modelo";
        } catch (error) {
          // Ollama caido a mitad no bota el trabajo: lo que ya se redacto se
          // conserva y el resto sale como extracto.
          avisos.push(`El modelo dejo de responder: ${error.message}`);
          intento = 2;

          /*
           * El corte distingue "el modelo no esta" de "esta seccion salio mal",
           * y la diferencia importa.
           *
           * 503 es Ollama apagado o sin el modelo: insistir cinco veces mas solo
           * gasta cinco timeouts. Cualquier otro error —una respuesta vacia, por
           * ejemplo— es de ESTA seccion y la siguiente puede salir perfecta. La
           * primera version cortaba con cualquier error, y entonces un tropiezo
           * en la seccion 2 convertia las secciones 3 a 6 en extractos crudos
           * sin que nada lo explicara.
           */
          if (error.estado === 503) {
            modeloCaido = true;
            if (indice < esqueleto.length - 1) {
              avisos.push("El resto de las secciones quedo como extracto literal.");
            }
          }
        }
      }
    }

    if (!cuerpo) {
      cuerpo = extractoLiteral(seccion);
      // Si el modelo se cayo ya se aviso una vez, por toda la guia.
      if (!sinModelo && !modeloCaido) {
        avisos.push(`La seccion "${seccion.encabezado}" quedo como extracto literal.`);
      }
    }

    redactadas.push({ encabezado: seccion.encabezado, cuerpo, fuentes: seccion.fuentes, origen });
  }

  return redactadas;
}

/* ───────── Lo que quedo fuera ───────── */

/*
 * Los motivos los escribe el MCP en singular ("no menciona el tema"), y al
 * contarlos quedan pegados a un sujeto plural. Son cuatro motivos posibles y
 * conocidos: concordarlos a mano sale mas barato que un conjugador.
 */
const EN_PLURAL = [
  [/^no menciona\b/, "no mencionan"],
  [/^no cabia\b/i, "no cabian"],
  [/^no cabía\b/i, "no cabían"],
  [/^vacia$/i, "vacias"],
  [/^vacía$/i, "vacías"],
];

/** "4 fuentes sin texto extraido", y no una lista de cuarenta lineas. */
export function resumirExcluidas(excluidas) {
  const porMotivo = new Map();
  for (const item of excluidas || []) {
    const motivo = String(item.motivo || "sin motivo").trim();
    porMotivo.set(motivo, (porMotivo.get(motivo) || 0) + 1);
  }

  return [...porMotivo].map(([motivo, cuantas]) => {
    if (cuantas === 1) return `1 fuente ${motivo}`;
    const regla = EN_PLURAL.find(([patron]) => patron.test(motivo));
    return `${cuantas} fuentes ${regla ? motivo.replace(regla[0], regla[1]) : motivo}`;
  });
}

/* ───────── El pipeline ───────── */

const TIPOS_EVALUACION = ["anuncio", "tarea"];
const TIPOS_MATERIAL = ["archivo", "pagina", "discusion"];
const EVALUACION = /\b(?:prueba|certamen|examen|control|evaluacion)\b/;
const POR_FECHA_RECIENTE = (a, b) => (Date.parse(b.updated_at) || 0) - (Date.parse(a.updated_at) || 0);

function identificarEvaluacion(tema) {
  const pedido = limpiarTema(tema).replace(
    /\b(?:dame|haz|hazme|arma|armame|crea|prepara|preparame|genera|quiero|necesito|guia|estudio|estudiar|ayuda|ayudame)\b/g,
    " ",
  ).trim().replace(/\s+/g, " ");
  if (/^ultim[ao] (?:prueba|certamen|examen|control|evaluacion)$/.test(pedido)) return { ultima: true };
  const especifica = /^(prueba|certamen|examen|control|evaluacion) (?:n(?:ro|umero)? )?(\d+)$/.exec(pedido);
  // «Haz una prueba 3» sigue siendo un ensayo. La guía identifica el
  // temario cuando se pide estudiar una evaluación ya publicada.
  return especifica && !pideEnsayo(tema)
    ? { tipo: especifica[1], numero: Number(especifica[2]) } : null;
}

async function buscarEvaluacion(usuario, courseId, pedida) {
  const { fuentes } = await llamar(usuario, "canvas_study_sources", {
    course_id: courseId, tipos: TIPOS_EVALUACION, max_chars: 60_000,
  });
  const avisos = (fuentes || []).filter(fuente => {
    const titulo = limpiarTema(tituloDeFuente(fuente));
    if (pedida.ultima) return EVALUACION.test(titulo);
    const numero = new RegExp(`\\b${pedida.tipo} (?:n(?:ro|umero)? )?0*${pedida.numero}\\b`);
    return numero.test(titulo);
  });
  avisos.sort(POR_FECHA_RECIENTE);
  const aviso = avisos[0];
  if (!aviso) {
    if (pedida.ultima) return buscarEvaluacionEnAdjuntos(usuario, courseId);
    throw fallo(`No encontré un aviso sincronizado para la ${pedida.tipo} ${pedida.numero}. Escribe los temas que entran para armar la guía.`, 422);
  }

  const texto = aviso.pasajes.join("\n");
  const temario = /(?:^|\n)[ \t#]*(?:los[ \t]+)?(?:contenidos|temas|materias|temario)(?:[^\n:]*):[ \t]*([^\n]*(?:\n[ \t]*[^\s\n][^\n]*)*)/iu.exec(texto);
  const temas = (temario?.[1] || "").trim().split(/\r?\n/)
    .map(linea => linea.trim().replace(/^(?:[-*•]|\d+[.)])\s*/, "").replace(/\.$/, ""))
    .filter(Boolean);
  if (!temas.length) {
    throw fallo(`Encontré «${tituloDeFuente(aviso)}», pero su aviso sincronizado no incluye un temario que pueda identificar. Escribe los temas para armar la guía.`, 422);
  }
  return { aviso, temas };
}

async function buscarEvaluacionEnAdjuntos(usuario, courseId) {
  const { fuentes } = await llamar(usuario, "canvas_study_sources", {
    course_id: courseId, tipos: ["archivo"],
    tema: "control prueba examen certamen evaluacion proxima siguiente", max_chars: 60_000,
  });
  const mencionaProximaEvaluacion = /(?:^|\n)\s*(?:(?:siguiente|proxim[oa]) (?:control|prueba|examen|certamen|evaluacion)\b|(?:control|prueba|examen|certamen|evaluacion)(?:\s+|\s*:\s*)proxim[oa]\b)/iu;
  const adjunto = (fuentes || []).filter(fuente => fuente.file_id && fuente.pasajes.some(pasaje =>
    mencionaProximaEvaluacion.test(pasaje.normalize("NFD").replace(/\p{M}/gu, "")))).sort(POR_FECHA_RECIENTE)[0];
  if (!adjunto) {
    throw fallo("No encontré una prueba identificable en los avisos, tareas o adjuntos sincronizados. Indica el número de la prueba o los temas que quieres estudiar.", 422);
  }

  // La portada nombra la materia de la clase. Una mención a un control
  // dentro de la presentación no confirma el alcance de la evaluación.
  const portada = await llamar(usuario, "canvas_study_sources", {
    course_id: courseId, file_ids: [Number(adjunto.file_id)], max_chars: 3_000,
  });
  const primeraPagina = portada.fuentes?.[0]?.pasajes[0] || "";
  const unidad = /^\s*Unidad[ \t]+[\divx]+[ \t]*:[ \t]*(.*\S)?[ \t]*\r?$(?:\n([^\r\n]+))?/im.exec(primeraPagina);
  const tema = (unidad?.[1] || unidad?.[2] || "").trim();
  if (!tema) {
    throw fallo(`Encontré una mención a una evaluación en «${tituloDeFuente(adjunto)}». Indica los temas que quieres estudiar para acotar la guía.`, 422);
  }
  const { fuentes: material } = await llamar(usuario, "canvas_study_sources", {
    course_id: courseId, file_ids: [Number(adjunto.file_id)], tema: limpiarTema(tema), max_chars: 12_000,
  });
  return {
    aviso: material?.[0] || portada.fuentes[0],
    temas: [tema],
    titulo: `Repaso de ${tema}`,
    advertencia: `«${tituloDeFuente(adjunto)}» menciona un control. La guía repasa la unidad de esa clase. El material consultado no confirma la fecha, el temario del control ni el de una eventual recuperativa.`,
  };
}

async function buscarFuentes(usuario, courseId, tema, evaluacion) {
  /*
   * Dos busquedas, por el mismo motivo que en el chat: `canvas_study_sources`
   * devuelve pocas fuentes ordenadas por su propia relevancia y los PDF largos
   * ganan siempre, asi que al anuncio que responde la pregunta hay que
   * reservarle un cupo aparte.
   */
  const reglaCadena = !evaluacion && /\bregla\s+de\s+la\s+cadena\b/i.test(tema);
  const limpiarConsulta = texto => limpiarTema(texto)
    .replace(/\b(?:dame|haz|hazme|arma|armame|crea|genera|guia|ensayo|estudiar|ejercicios|practica)\b/g, " ")
    .replace(/\b(?:prueba|certamen|examen|control)\s*\d+\b/g, " ").replace(/\s+/g, " ").trim() || tema;
  const consulta = evaluacion ? evaluacion.temas.map(limpiarConsulta).join(" ")
    : reglaCadena ? "regla cadena" : limpiarConsulta(tema);
  const partes = (evaluacion?.temas || tema.split(/[:,;\n]|\s+y\s+/i)).map(limpiarConsulta);
  // El nombre del tema y el adjetivo no siempre tienen la misma forma.
  const magnetismo = /\bmagnetismo\b/.test(consulta);
  if (magnetismo) partes.push("campo magnetico", "fuerza magnetica");
  const subtemas = [...new Set(partes)].filter(parte => parte !== consulta && parte !== tema)
    .slice(0, evaluacion ? 12 : 4);
  const pideEvaluacion = /\b(?:prueba|examen|certamen|control)\s*\d+\b/i.test(tema);
  const palabrasTema = consulta.split(/\s+/).filter(palabra => palabra.length >= 3);
  const relevante = pasaje => {
    if (reglaCadena) return /\bregla\s+(?:de\s+la\s+)?cadena\b/i.test(pasaje);
    const palabras = pasaje.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").match(/[a-z\d]+/g) || [];
    return palabrasTema.some(palabra => palabra === "magnetismo"
      ? palabras.some(termino => /^magnet(?:ismo|ic[oa]s?)$/.test(termino))
      : palabras.includes(palabra));
  };
  const buscar = (tema, tipos) => llamar(usuario, "canvas_study_sources", {
    course_id: courseId, tema, tipos, max_chars: 60_000,
  });
  const [avisos, general] = await Promise.all([
    evaluacion ? { fuentes: [evaluacion.aviso] } : pideEvaluacion ? llamar(usuario, "canvas_study_sources", {
      course_id: courseId,
      tema: limpiarTema(tema),
      tipos: TIPOS_EVALUACION,
      max_chars: 20_000,
    }).catch(() => ({ fuentes: [] })) : { fuentes: [] },
    // Una guia puede permitirse mucho mas material que una respuesta de chat: lo
    // que limita al modelo es el presupuesto POR SECCION, no el total.
    buscar(consulta, TIPOS_MATERIAL),
  ]);
  const porSubtema = await Promise.all(subtemas.map(parte =>
    buscar(parte, TIPOS_MATERIAL).catch(() => null),
  ));

  if (evaluacion) {
    const seleccion = new Map([[evaluacion.aviso.cita, evaluacion.aviso]]);
    for (const [indice, consultaTema] of (subtemas.length ? subtemas : [consulta]).entries()) {
      const terminos = [...new Set(consultaTema.split(/\s+/).filter(palabra => palabra.length >= 3))];
      const busca = terminos.map(palabra => palabra.length >= 6 ? palabra.slice(0, -1) : palabra);
      const candidatas = (subtemas.length ? porSubtema[indice]?.fuentes : general.fuentes) || [];
      const mejores = candidatas.map(fuente => {
        const pasajes = fuente.pasajes.filter(pasaje =>
          !esIndice(pasaje) && !/resumen\s+del\s+tema\s*\/\s*actividad/i.test(pasaje),
        ).map(pasaje => {
          const palabras = limpiarTema(pasaje).split(/\s+/);
          const coincidencias = busca.map(raiz => palabras.some(palabra => palabra.startsWith(raiz)));
          const puntaje = coincidencias.filter(Boolean).length;
          return { pasaje, puntaje: coincidencias.slice(0, 2).every(Boolean) ? puntaje : 0 };
        }).filter(pasaje => pasaje.puntaje > 0).sort((a, b) => b.puntaje - a.puntaje);
        return { fuente, pasajes, puntaje: pasajes[0]?.puntaje || 0 };
      }).filter(fuente => fuente.puntaje > 0).sort((a, b) => b.puntaje - a.puntaje);
      const mejor = mejores[0];
      if (!mejor) continue;
      const previa = seleccion.get(mejor.fuente.cita);
      const pasajes = mejor.pasajes.map(({ pasaje }) =>
        recortarAlTope(pasaje, PERFIL.topeFuenteSeccion, terminos));
      seleccion.set(mejor.fuente.cita, {
        ...mejor.fuente, pasajes: [...new Set([...(previa?.pasajes || []), ...pasajes])],
      });
    }
    return {
      fuentes: [...seleccion.values()],
      paquete: { ...general, excluidas: (general.excluidas || []).filter(fuente => !seleccion.has(fuente.cita)) },
    };
  }

  const vistas = new Set();
  const juntar = lista => (lista || []).filter(f => {
    if (vistas.has(f.cita)) return false;
    vistas.add(f.cita);
    return true;
  });

  const principales = porSubtema.flatMap((resultado, indice) => {
    const candidatas = resultado?.fuentes || [];
    const palabras = subtemas[indice].split(/\s+/).filter(palabra => palabra.length >= 3);
    const porTitulo = candidatas.filter(fuente => {
      const titulo = limpiarTema(tituloDeFuente(fuente)).split(/\s+/);
      return palabras.some(palabra => titulo.includes(palabra));
    });
    return porTitulo.length ? porTitulo.slice(0, 2) : candidatas.slice(0, 1);
  });
  const academicas = new Map();
  for (const fuente of [...principales, ...(general.fuentes || []), ...porSubtema.flatMap(r => r?.fuentes || [])]) {
    const pasajes = (fuente.pasajes || []).filter(pasaje => relevante(pasaje) &&
      !/lunes\s+martes\s+mi[eé]rcoles\s+jueves\s+viernes/i.test(pasaje))
      .map(pasaje => magnetismo
        ? recortarAlTope(pasaje, PERFIL.topeFuenteSeccion, ["campo magnetico", "fuerza magnetica", "flujo magnetico", "magnetismo"])
        : pasaje);
    if (!pasajes.length) continue;
    const previa = academicas.get(fuente.cita);
    academicas.set(fuente.cita, {
      ...fuente, pasajes: [...new Set([...(previa?.pasajes || []), ...pasajes])],
    });
  }
  const seleccion = [...academicas.values()];
  if (reglaCadena) {
    seleccion.sort((a, b) => Number(/regla.*cadena/i.test(b.titulo)) - Number(/regla.*cadena/i.test(a.titulo)));
  }
  if (magnetismo) {
    const menciones = f => f.pasajes.join(" ").normalize("NFD").replace(/\p{M}/gu, "")
      .match(/\bmagnet(?:ismo|ic[oa]s?)\b/gi)?.length || 0;
    seleccion.sort((a, b) => menciones(b) - menciones(a));
  }
  return { fuentes: [...juntar(avisos.fuentes), ...juntar(seleccion)], paquete: general };
}

function pideEnsayo(tema) {
  const texto = tema.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
  return /^(?:(?:dame|hazme|haz|arma|crea|genera|quiero|prepara)\s+)?(?:(?:un|una)\s+)?(?:ensayo|prueba|certamen|examen)\b/.test(texto);
}

const compactar = texto => texto.normalize("NFC").replace(/\s+/g, " ").trim();

export function validarEjercicios(propuesta, fuentes, maximo = 3) {
  const pasajes = new Map(fuentes.map(fuente => [
    fuente.cita, (fuente.pasajes || []).map(compactar),
  ]));
  const usados = new Set();
  const ejercicios = [];
  for (const item of Array.isArray(propuesta) ? propuesta : []) {
    if (typeof item?.enunciado !== "string") continue;
    const enunciado = compactar(item.enunciado);
    const repetido = [...usados].some(anterior => anterior.includes(enunciado) || enunciado.includes(anterior));
    if (enunciado.length < 35 || repetido || !/[.!?]$/.test(enunciado) ||
        /\b(?:figura|diagrama|gráfico|esquema|tabla siguiente|tabla adjunta)\b/i.test(enunciado) ||
        !pasajes.get(item.cita)?.some(pasaje => pasaje.includes(enunciado))) continue;
    usados.add(enunciado);
    ejercicios.push({
      encabezado: `Ejercicio ${ejercicios.length + 1}`,
      cuerpo: item.enunciado.trim(),
      fuentes: [item.cita],
      origen: "extracto",
    });
    if (ejercicios.length === maximo) break;
  }
  return ejercicios;
}

async function extraerEnsayo(fuentes, tema) {
  const academicas = fuentes.filter(f => ["archivo", "pagina", "discusion"].includes(f.tipo) && largoDe(f) > 0);
  const maximo = /\b(?:2|dos)\s+ejercicios\b/i.test(tema) ? 2 : 3;
  const material = JSON.stringify(academicas.slice(0, 10).map(f => ({
    cita: f.cita, pasajes: f.pasajes.map(pasaje => pasaje.slice(0, 2200)),
  })));
  if (academicas.length) {
    const prosa = await redactarProsa({
      sistema: "Selecciona ejercicios académicos pertinentes ya escritos en los pasajes. Devuelve solo un arreglo JSON con objetos {cita, enunciado}. Copia cada enunciado completo y continuo exactamente, incluidos datos y preguntas. Usa ejercicios distintos y omite las soluciones. Omite cualquier ejercicio que dependa de una figura o tabla ausente. Nunca inventes ejercicios ni uses avisos.",
      instruccion: `Solicitud: ${tema}. Selecciona como máximo ${maximo} ejercicios.`,
      material,
      temperatura: 0,
      tokens: 1800,
    });
    let propuesta;
    try {
      propuesta = JSON.parse(prosa.replace(/^\s*```(?:json)?\s*|\s*```\s*$/gi, ""));
    } catch {
      throw fallo("El modelo no devolvió una lista de ejercicios que se pueda verificar.", 422);
    }
    const ejercicios = validarEjercicios(propuesta, academicas, maximo);
    if (ejercicios.length >= 2) return ejercicios;
  }
  throw fallo("Encontré menos de dos ejercicios verificables para ese tema. Sincroniza una guía de ejercicios con texto o indica un tema más específico.", 422);
}

/**
 * Arma una guia completa. Pensada para correr dentro de `trabajos.mjs`.
 *
 * @param {object}   usuario   el de la sesion, con su handler del MCP
 * @param {object}   peticion  { course_id, tema, titulo, fecha_prueba, hora, sala, sin_modelo }
 * @param {Function} reportar  avance, como en sincronizarCursos
 */
export async function generarGuia(usuario, peticion = {}, reportar = () => {}) {
  const courseId = Number.parseInt(peticion.course_id, 10);
  if (!Number.isInteger(courseId)) throw fallo("Falta el ramo sobre el que armar la guia.");

  const solicitud = String(peticion.tema || "").trim();
  if (!solicitud) throw fallo("Falta el tema de la guia.");

  const sinModelo = peticion.sin_modelo === true;
  const maximo = Number.isInteger(peticion.secciones_max)
    ? Math.min(Math.max(peticion.secciones_max, 1), MAXIMO_SECCIONES)
    : MAXIMO_SECCIONES;

  const avisosDeLaGuia = [];

  reportar({ hechos: 0, total: maximo + 3, paso: "buscando material" });
  const evaluacionPedida = identificarEvaluacion(solicitud);
  const evaluacion = evaluacionPedida ? await buscarEvaluacion(usuario, courseId, evaluacionPedida) : null;
  const tema = evaluacion?.titulo || (evaluacion ? tituloDeFuente(evaluacion.aviso) : solicitud);
  if (evaluacion?.advertencia) avisosDeLaGuia.push(evaluacion.advertencia);
  const { fuentes, paquete } = await buscarFuentes(usuario, courseId, tema, evaluacion);

  reportar({ hechos: 1, paso: "armando las secciones" });

  /*
   * Un ramo donde lo unico con texto es la ficha del curso es un ramo vacio en
   * Canvas, y de ahi no sale una guia: sale una pagina diciendo que no hay nada.
   * Pasa de verdad (INFB6074 tiene 0 modulos, 0 tareas y 0 anuncios), y es mejor
   * decirlo aca que gastar el modelo para que lo diga el.
   */
  const conTexto = fuentes.filter(f => largoDe(f) > 0);
  if (conTexto.length === 1 && conTexto[0].tipo === "curso") {
    throw fallo(
      "De este ramo solo esta sincronizada la ficha del curso, sin modulos, tareas ni anuncios. " +
      "Sincronizalo de nuevo desde Material; si sigue igual, es que el ramo esta vacio en Canvas.",
      404,
    );
  }

  if (conTexto.length && conTexto.every(f => AVISOS.has(f.tipo) || ["modulo", "curso"].includes(f.tipo))) {
    throw fallo(
      "Encontré avisos o un temario, pero faltan pasajes de estudio para este tema. " +
      "Sincroniza los adjuntos y extrae su texto antes de generar la guía.", 422,
    );
  }

  const ensayo = pideEnsayo(solicitud);
  if (ensayo && sinModelo) throw fallo("Activa el modelo para seleccionar los ejercicios del ensayo.", 422);
  if (ensayo) reportar({ hechos: 1, paso: "seleccionando ejercicios académicos" });
  const terminosDelTema = limpiarTema(evaluacion ? evaluacion.temas.join(" ") : tema)
    .split(/\s+/).filter(t => t.length >= 3);
  const esqueleto = ensayo ? await extraerEnsayo(fuentes, tema) : armarEsqueleto(fuentes, { maximo, terminos: terminosDelTema });

  if (!esqueleto.length) {
    // Nunca una guia vacia: se falla diciendo que paso y no se escribe nada.
    const resumen = resumirExcluidas(paquete?.excluidas);
    throw fallo(
      `No encontre material con texto sobre "${tema}" en este ramo.` +
      (resumen.length ? ` Quedo fuera: ${resumen.join(", ")}.` : "") +
      " Sincroniza el ramo con los adjuntos, o prueba con otro tema.",
      404,
    );
  }

  const sobrantes = ensayo ? 0 : armarEsqueleto(fuentes, {
    maximo: Number.MAX_SAFE_INTEGER,
    terminos: terminosDelTema,
  }).length - esqueleto.length;
  if (sobrantes > 0) {
    avisosDeLaGuia.push(`${sobrantes} ${sobrantes === 1 ? "seccion quedo" : "secciones quedaron"} fuera por el tope de ${maximo}.`);
  }

  const total = esqueleto.length + 3;

  const redactadas = ensayo ? esqueleto : await redactarSecciones(esqueleto, {
    tema,
    sinModelo,
    avisos: avisosDeLaGuia,
    reportar: (indice, paso) => reportar({ hechos: indice + 1, total, paso }),
  });

  reportar({ hechos: esqueleto.length + 1, total, paso: "validando citas y escribiendo la nota" });

  const { secciones, descartadas } = validarCitas(redactadas, fuentes.map(f => f.cita));
  if (!secciones.length) throw fallo("Ninguna seccion quedo con citas validas. No se escribio nada.", 500);
  if (descartadas.length) {
    avisosDeLaGuia.push(`${descartadas.length} citas no correspondian a este ramo y se quitaron.`);
  }

  const tituloManual = String(peticion.titulo || "").trim();
  const titulo = tituloManual || (ensayo
    ? `Ensayo - ${tema} - ${new Date().toISOString().slice(0, 10)}`
    : tituloPorDefecto({ tema }));

  const escrita = await llamar(usuario, "canvas_write_study_guide", {
    course_id: courseId,
    titulo,
    tema,
    secciones: secciones.map(s => ({ encabezado: s.encabezado, cuerpo: s.cuerpo, fuentes: s.fuentes })),
    tags: ["guia", "plataforma"],
    ...(peticion.fecha_prueba ? { fecha_prueba: String(peticion.fecha_prueba) } : {}),
    ...(peticion.hora ? { hora: String(peticion.hora) } : {}),
    ...(peticion.sala ? { sala: String(peticion.sala) } : {}),
  });

  if (escrita.estado === "cuerpo_preservado" || escrita.estado === "sin_cambios") {
    avisosDeLaGuia.push(
      "Ya existia una nota con este titulo y se respeto lo que escribiste en ella; el PDF si se armo con la version nueva.",
    );
  }

  reportar({ hechos: esqueleto.length + 2, total, paso: "compilando el PDF" });

  const base = path.basename(escrita.guia, ".md");
  const { absoluta } = await carpetaDelRamo(usuario, courseId);
  const citasDelPdf = fuentes
    .filter(f => secciones.some(s => s.fuentes.includes(f.cita)))
    .map(f => ({ cita: f.cita, titulo: tituloDeFuente(f), tipo: f.tipo }));
  const procedencia = procedenciaDeAdjuntos(absoluta, citasDelPdf);

  // El PDF se arma con las secciones en memoria y NUNCA releyendo el .md: si la
  // nota ya existia con el cuerpo preservado, ese .md no tiene lo nuevo.
  const opcionesPdf = {
    titulo: tituloManual || (ensayo ? `Ensayo de ${tema}` : tema),
    ramo: escrita.curso?.name || `curso ${courseId}`,
    courseId,
    tema: tituloManual ? tema : null,
    fechaPrueba: peticion.fecha_prueba || null,
    hora: peticion.hora || null,
    sala: peticion.sala || null,
    secciones,
    // De la lista juntada, no de la ultima busqueda: `paquete` es solo el ultimo
    // paquete que devolvio el MCP y no trae las fuentes de las busquedas
    // anteriores.
    citas: citasDelPdf.map(cita => {
      const registro = procedencia[cita.cita];
      if (!registro) return cita;
      const lugares = registro.lugares.length === 1
        ? registro.lugares[0]
        : `${registro.lugares.length} ubicaciones en el registro de extracción`;
      return { ...cita, titulo: `${cita.titulo} (${lugares}, corrida ${registro.corrida.slice(0, 12)})` };
    }),
    modelo: sinModelo ? null : MODELO,
    avisos: [...resumirExcluidas(paquete?.excluidas).map(t => `${t}.`), ...avisosDeLaGuia],
  };
  const fuente = documentoDeGuia(opcionesPdf);

  // El .tex se guarda junto a la nota: es la evidencia de que el PDF salio de
  // LaTeX y permite recompilarlo a mano. Los auxiliares, no.
  fs.writeFileSync(path.join(absoluta, `${base}.tex`), fuente, "utf8");

  const directorio = path.join(
    process.env.PLATAFORMA_TRABAJOS || path.resolve(os.tmpdir(), "plataforma-estudio"),
    "latex",
    crypto.randomBytes(6).toString("hex"),
  );

  let latex;
  try {
    let resultado = await compilar(fuente, { directorio });
    if (!resultado.ok && /\\[([]/.test(fuente)) {
      const aviso = "Algunas fórmulas no se pudieron componer y se muestran como texto.";
      const respaldo = documentoDeGuia({ ...opcionesPdf, formulas: false, avisos: [...opcionesPdf.avisos, aviso] });
      const reintento = await compilar(respaldo, { directorio });
      if (reintento.ok) {
        fs.writeFileSync(path.join(absoluta, `${base}.tex`), respaldo, "utf8");
        avisosDeLaGuia.push(aviso);
        resultado = reintento;
      }
    }
    if (resultado.ok) {
      fs.copyFileSync(resultado.pdf, path.join(absoluta, `${base}.pdf`));
      latex = { ok: true, motor: resultado.motor, pasadas: resultado.pasadas, ms: resultado.ms, mensaje: null };
    } else {
      latex = { ok: false, motor: null, mensaje: resultado.motivo, log: resultado.log };
    }
  } finally {
    // Pase lo que pase, el .aux y el .log se quedan fuera del vault.
    fs.rmSync(directorio, { recursive: true, force: true });
  }

  reportar({ hechos: total, total, paso: "listo" });

  return {
    course_id: courseId,
    curso: escrita.curso || null,
    titulo,
    tema,
    base,
    nota: escrita.guia,
    tex: `${base}.tex`,
    estado_nota: escrita.estado,
    secciones: secciones.map(s => ({
      encabezado: s.encabezado,
      fuentes: s.fuentes,
      caracteres: s.cuerpo.length,
      origen: s.origen,
    })),
    citas: escrita.citas || [],
    procedencia,
    excluidas: paquete?.excluidas || [],
    avisos: avisosDeLaGuia,
    latex,
    modelo: sinModelo ? null : MODELO,
  };
}

/* ───────── Leer lo que ya esta armado ───────── */

/**
 * Frontmatter en quince lineas.
 *
 * No se importa el parser del MCP: todo lo que esta plataforma le pide al MCP
 * pasa por `llamar`, y para saber si una nota es una guia basta con leer dos
 * claves.
 */
function frontmatter(texto) {
  if (!texto.startsWith("---")) return {};
  const fin = texto.indexOf("\n---", 3);
  if (fin === -1) return {};

  const datos = {};
  let clave = null;

  for (const linea of texto.slice(3, fin).split(/\r?\n/)) {
    const lista = linea.match(/^\s+-\s+(.*)$/);
    if (lista && clave) {
      (datos[clave] = Array.isArray(datos[clave]) ? datos[clave] : []).push(lista[1].trim());
      continue;
    }
    const par = linea.match(/^([a-z_]+):\s*(.*)$/i);
    if (!par) continue;
    clave = par[1];
    datos[clave] = par[2].trim().replace(/^["']|["']$/g, "");
  }
  return datos;
}

async function carpetasDeGuias(usuario, courseId) {
  if (Number.isInteger(courseId)) {
    const { absoluta } = await carpetaDelRamo(usuario, courseId);
    return [{ courseId, absoluta }];
  }

  const estado = await llamar(usuario, "canvas_vault_status");
  const base = estado.configuracion.vault_dir;
  return (estado.carpetas_de_curso || [])
    .map(carpeta => {
      const id = Number.parseInt(path.basename(carpeta).split("-")[0], 10);
      return Number.isFinite(id) ? { courseId: id, absoluta: path.resolve(base, carpeta) } : null;
    })
    .filter(Boolean);
}

/**
 * Las guias que ya existen en el vault.
 *
 * Se reconocen por el frontmatter (`tipo: guia_estudio`) y viven en la raiz de
 * la carpeta del ramo; las notas sincronizadas de Canvas estan en subcarpetas.
 */
export async function listarGuias(usuario, courseId = null) {
  const guias = [];

  for (const { courseId: id, absoluta } of await carpetasDeGuias(usuario, courseId)) {
    if (!fs.existsSync(absoluta)) continue;

    for (const archivo of fs.readdirSync(absoluta)) {
      if (!archivo.toLowerCase().endsWith(".md")) continue;

      const completa = path.join(absoluta, archivo);
      let texto;
      try {
        texto = fs.readFileSync(completa, "utf8");
      } catch {
        continue;
      }

      const datos = frontmatter(texto);
      if (datos.tipo !== "guia_estudio") continue;

      const base = archivo.replace(/\.md$/i, "");
      guias.push({
        course_id: id,
        titulo: base,
        base,
        tema: datos.tema || null,
        fecha_prueba: datos.fecha_prueba || null,
        citas: Array.isArray(datos.fuentes) ? datos.fuentes : [],
        pdf: fs.existsSync(path.join(absoluta, `${base}.pdf`)),
        tex: fs.existsSync(path.join(absoluta, `${base}.tex`)),
        modificado: fs.statSync(completa).mtimeMs,
      });
    }
  }

  guias.sort((a, b) => b.modificado - a.modificado);
  return { guias };
}

/**
 * Un archivo de una guia, para servirlo.
 *
 * `base` llega del navegador y NUNCA construye una ruta: se rechaza si trae
 * separadores, y despues se busca el nombre en el readdir de la carpeta. La
 * comparacion es en NFC porque los titulos llevan acentos y en Windows la misma
 * "i" con tilde puede venir de dos formas distintas.
 */
export async function archivoDeGuia(usuario, courseId, base, formato) {
  const tipo = FORMATOS[String(formato || "").toLowerCase()];
  if (!tipo) throw fallo("Formato invalido: pdf, tex o md.");

  const pedido = String(base || "").trim();
  if (!pedido || /[\\/]|\.\./.test(pedido)) throw fallo("Nombre de guia invalido.");

  const { absoluta } = await carpetaDelRamo(usuario, courseId);
  const extension = String(formato).toLowerCase();
  const buscado = `${pedido}.${extension}`.normalize("NFC");

  const encontrado = fs.readdirSync(absoluta).find(n => n.normalize("NFC") === buscado);
  if (!encontrado) {
    throw fallo(
      extension === "pdf"
        ? "Esa guia no tiene PDF: puede que LaTeX no estuviera disponible cuando se armo."
        : "No encuentro esa guia en tu vault.",
      404,
    );
  }

  return { archivo: path.join(absoluta, encontrado), nombre: encontrado, tipo };
}
