/**
 * El modelo local, corriendo en Ollama en esta misma maquina.
 *
 * Cual exactamente lo dice `PLATAFORMA_MODELO`, y lo que ese modelo aguanta lo
 * declara el registro de perfiles de mas abajo. Por defecto `gemma4:e4b`, que no
 * se eligio de oido: gano un banco de pruebas sobre esta misma tarea, con el
 * material real del vault. Esta en `scripts/banco-de-modelos.mjs` y se corre con
 * `npm run banco`.
 *
 * ───────── Quien elige que material entra ─────────
 *
 * Esto cambio, y la respuesta ya no es la misma para las guias que para el
 * ayudante del chat. Conviene leer el por que antes de tocarlo.
 *
 * La idea original era darle las herramientas del MCP a un agente para que el
 * decidiera cuales llamar. No se pudo con el modelo de entonces, y el hallazgo
 * sigue siendo util: `llama3.1:8b` sobre Ollama 0.21.2 **no emite tool_calls**.
 * Devuelve el JSON como texto suelto en el contenido, confunde el nombre de la
 * herramienta con su descripcion y llega a escribir `<nil>`, que ni siquiera es
 * JSON valido. Probado en espanol y en ingles, con el mismo resultado.
 *
 * Asi que durante un buen rato el reparto fue uno solo y para todo: el CODIGO
 * elige el material con `canvas_study_sources` y el MODELO solo redacta.
 *
 * **En las guias sigue siendo exactamente asi, y no se toco.** Ahi hay una razon
 * de fondo: una guia se escribe con `canvas_write_study_guide`, que valida cita
 * por cita y falla si una no corresponde a material sincronizado. Esa garantia
 * depende de que las citas las ponga el codigo. Ver `guias.mjs`.
 *
 * ───────── Por que el ayudante del chat si cambio ─────────
 *
 * Porque ahi ese reparto se notaba como un defecto, no como una garantia. Una
 * pregunta de varias partes —"que entro en la prueba 1 y 2, mira la programacion
 * y dime que falta"— se convertia en UNA bolsa de terminos, UNA busqueda y UNA
 * respuesta de una linea: contestaba la parte que calzaba con lo que trajo esa
 * busqueda y las otras desaparecian sin que nadie dijera que faltaban.
 *
 * El seguimiento era peor. Pedir "ahora mira la programacion" volvia a buscar lo
 * mismo, porque la busqueda salia de la pregunta sola y no de lo que ya se habia
 * respondido, y el modelo repetia su frase anterior palabra por palabra. No era
 * que el modelo fuera malo: no tenia forma de ir a buscar otra cosa.
 *
 * Entonces el ayudante ahora es un bucle, y el modelo decide que leer:
 *
 *   1. El codigo hace la primera busqueda, la de siempre: anuncios y tareas por
 *      un lado, el resto por otro. Nunca se arranca con menos que antes.
 *   2. De ahi sale gratis el CATALOGO del ramo. `canvas_study_sources` devuelve
 *      en `excluidas` todo lo que no calzo con el tema, con su titulo y su cita,
 *      asi que el modelo puede ver que documentos EXISTEN sin leerlos.
 *   3. Con eso razona: que parte de la pregunta todavia no puede responder, y
 *      que buscar para cerrarla. Pide busquedas por `tool_calls`, y si las
 *      escribe como JSON suelto en el contenido se rescatan igual — el hallazgo
 *      de llama3.1 no se olvido, se volvio un camino de respaldo.
 *   4. El codigo las ejecuta, acotadas, y le muestra lo que llego. Hasta
 *      `rondas` vueltas y `busquedas` llamadas, con un plazo total compartido.
 *   5. Recien ahi redacta, parte por parte, y lo que el material no cubra lo
 *      dice en su propia frase en vez de omitirlo.
 *
 * ───────── Lo que el bucle NO le entrega al modelo ─────────
 *
 * Que elija que leer no lo vuelve un chatbot con internet:
 *
 *   - Solo puede leer el vault del usuario, por `canvas_study_sources`, y de
 *     ESTE ramo: el `course_id` lo pone el codigo y el que venga en los
 *     argumentos del modelo se ignora.
 *   - Es la unica herramienta del bucle. Las otras tres de
 *     `HERRAMIENTAS_DEL_AGENTE` quedan fuera porque van a la API de Canvas, y
 *     una respuesta del chat no deberia depender de que la cookie este viva.
 *   - Las citas se validan contra el material que de verdad llego: una clave
 *     inventada se borra antes de que la lea nadie.
 *   - Si el bucle falla en cualquier punto —Ollama caido, un plan ilegible, el
 *     plazo cumplido— se responde por el camino deterministico de antes. Lo peor
 *     que puede pasar es la respuesta que daba ayer.
 *
 * Se apaga con `PLATAFORMA_TOOLS=0`, y un perfil que no declara `herramientas`
 * no entra al bucle ni con la bandera prendida.
 */
import { listarHerramientas, llamar } from "./canvas.mjs";

const OLLAMA = (process.env.OLLAMA_URL || "http://127.0.0.1:11434").replace(/\/+$/, "");
const MODELO_URL = process.env.PLATAFORMA_MODELO_URL?.trim().replace(/\/+$/, "");
const MODELO_REMOTO = process.env.PLATAFORMA_MODELO_REMOTO?.trim();
export const MODELO = MODELO_URL
  ? MODELO_REMOTO || new URL(MODELO_URL).hostname
  : process.env.PLATAFORMA_MODELO || "gemma4:e4b";

/*
 * ───────── Perfiles de modelo ─────────
 *
 * Esto eran constantes sueltas calibradas a mano para llama3.1:8b, y cambiar de
 * modelo significaba editar codigo. Ahora cada modelo declara lo que aguanta y
 * `PLATAFORMA_MODELO` elige; un nombre que no este en el registro cae al perfil
 * generico, que es conservador a proposito.
 *
 * ── `contexto` arregla un error que estaba vivo ──
 *
 * `num_ctx` no se mandaba nunca, asi que el modelo corria con la ventana que
 * trajera su modelfile (el default de Ollama son 4096 tokens). Y lo que sobra no
 * da error: Ollama lo corta por ADELANTE. Justo por adelante van los anuncios,
 * que `armarBloques` pone primero a proposito, y la pregunta va al final. O sea
 * que el recorte se comia exactamente el material que el orden estaba cuidando,
 * y el modelo contestaba desde la cola. Sin aviso de ninguna clase.
 *
 * Las cuentas de hoy: 8000 caracteres de material (~2300 tokens de espanol) mas
 * cuatro turnos de historial de 2000 (~2300) mas el sistema (~200) mas 700 de
 * salida son ~5500 tokens contra una ventana de 4096. **Ya se estaba truncando
 * con llama3.1.** Por eso el perfil lo pide explicito. No se pide el maximo del
 * modelo porque `num_ctx` reserva cache en la VRAM, y 16K sobra: el prompt mas
 * grande que arma esta plataforma no llega a 6000 tokens.
 *
 * ── Por que los presupuestos de caracteres NO subieron ──
 *
 * Con 12.000 caracteres, llama3.1:8b se perdia: el anuncio que decia "Prueba 1,
 * contenidos Unidad I y Unidad II" estaba ahi, en los primeros 700 caracteres, y
 * el modelo igual contestaba suposiciones sobre un libro de automatas que venia
 * detras. Ese hallazgo es sobre ATENCION, no sobre tamano de ventana, y un 4B no
 * sostiene contextos largos mejor que un 8B. Lo que se arregla aca es que el
 * material quepa entero; cuanto material entra sigue siendo poco y bien elegido.
 *
 * ── Los presupuestos del bucle: calidad antes que rapidez ──
 *
 * `rondas`, `busquedas`, `revisiones`, `presupuestoAgente`, los tokens y `plazo`
 * son criterio, no medicion, y se dice para no hacerlos pasar por lo que no son.
 * El resto de los numeros de este registro los decidio el banco de pruebas.
 *
 * El criterio es uno y es del dueno de la plataforma: **no importa la rapidez,
 * importa la calidad del contenido**. Asi que estos numeros son generosos a
 * proposito y la cuenta ya no es "cuantos segundos mira el estudiante la
 * pantalla":
 *
 *   - 4 rondas y 10 busquedas: una pregunta de tres partes necesita tres
 *     busquedas y queda holgura para que el modelo insista cuando la primera no
 *     trajo lo que buscaba. El techo sigue existiendo porque un bucle sin techo
 *     es un bucle colgado, no porque el tiempo sea caro.
 *   - 8 revisiones: cada documento largo se mira de a uno (ver
 *     `SISTEMA_REVISION`). Son ocho llamadas mas al modelo, y ese es justo el
 *     gasto que la decision de arriba autoriza.
 *   - `presupuestoAgente` se queda en 11.000 y NO sube mas. No es por tiempo: es
 *     el hallazgo medido de que un modelo chico pierde atencion en contextos
 *     largos, y con 12.000 llama3.1 contestaba suposiciones teniendo el dato en
 *     los primeros 700 caracteres. Lo que mejora la calidad aca no es mas
 *     material, es material mejor elegido — que es a lo que se dedica el resto
 *     del archivo.
 *   - `plazo` es el techo de TODA la respuesta, no de una llamada. Antes eran 90
 *     segundos para que el chat se sintiera rapido; ahora son diez minutos, que
 *     es lo que puede tardar el camino completo con todas las revisiones.
 *
 * Si alguno importa de verdad, se mide igual que lo demas: con `npm run banco`
 * sobre el material del vault, no discutiendo el numero.
 */
const PERFIL_GENERICO = {
  contexto: 16_384,
  presupuesto: 8000,
  presupuestoAgente: 11_000,
  topeFuente: 1800,
  presupuestoSeccion: 2400,
  topeFuenteSeccion: 1200,
  tokensChat: 700,
  /* Responder varias partes no cabe en los 700 de una respuesta de una linea, y
   * pasarse no da un error: la respuesta se corta en media frase. Probado con el
   * vault real, enumerando el calendario del ramo. El prompt ademas le pide no
   * transcribir material, asi que esto es el techo, no la meta. */
  tokensRespuesta: 1600,
  tokensPlan: 700,
  /* La revision: cuantos documentos se miran de a uno y con cuanto para cada
   * uno. Ocho porque el criterio es calidad y no rapidez: son ocho llamadas mas,
   * y cada una es la unica forma de que el modelo chico lea un documento largo
   * en vez de reconocerlo. 500 tokens porque la salida son frases copiadas: con
   * 300 se cortaba una secuencia de semanas a la mitad. */
  revisiones: 8,
  tokensRevision: 500,
  /* La critica es una lista de lo que falta, no prosa: con poco alcanza. La
   * reescritura, en cambio, vuelve a escribir la respuesta entera. */
  tokensCritica: 300,
  tokensProsa: 450,
  historialTurnos: 4,
  historialCaracteres: 2000,
  buscarAvisos: 12_000,
  buscarGeneral: 36_000,
  rondas: 4,
  busquedas: 10,
  espera: 180_000,
  plazo: 900_000,
  razona: false,
  herramientas: false,
};

/*
 * El `razona` de cada perfil NO es una suposicion: esta medido.
 *
 * Importa en las dos direcciones, y las dos se comprobaron contra el Ollama de
 * esta maquina:
 *
 *   - A los que razonan hay que mandarles `think: false`. Sin eso se gastan el
 *     presupuesto de tokens pensando y devuelven `content` VACIO, asi que cada
 *     seccion de cada guia caeria a extracto literal sin explicar por que.
 *   - A los que no razonan NO se les puede mandar el campo: Ollama responde 400
 *     con `"llama3.1:latest" does not support thinking`.
 *
 * O sea que equivocarse en este booleano rompe la plataforma de un lado o del
 * otro. Si se agrega un modelo, se mide antes:
 *
 *   curl -s http://127.0.0.1:11434/api/chat -d '{"model":"<modelo>",
 *     "stream":false,"think":true,"messages":[{"role":"user","content":"hola"}]}'
 *
 * Si contesta con `message.thinking`, razona. Si contesta 400, no.
 */
const PERFILES = {
  /*
   * El que viene puesto: 6,1 GiB, y gano el banco de pruebas con 98,7 sobre 100.
   *
   * Gano por velocidad entre los que NO inventan nada. Cuatro candidatos
   * llegaron a fidelidad perfecta; de esos, este es seis veces mas rapido que el
   * siguiente, y encima es el que mejor conserva los datos duros (99% de las
   * fechas, horas y salas, contra 94-95% de los otros dos grandes).
   *
   * Entra completo en los 8 GB de la RTX 3070 con 16K de contexto, asi que va a
   * ~149 tok/s: una guia de seis secciones son segundos, no minutos. Y la nota
   * compuesta varia +-1 o 2 puntos entre corridas, asi que lo que decidio no fue
   * el decimal sino esas dos columnas, que si son reproducibles.
   */
  "gemma4:e4b": { ...PERFIL_GENERICO, espera: 120_000, plazo: 600_000, razona: true, herramientas: true },

  /* 4,0 GiB, cuantizacion entrenada (QAT). Mas chico y casi igual de rapido que
   * el e4b, pero inventa algo en 1 de cada 9 secciones donde el e4b no inventa
   * nada: 94,8 contra 98,7. Es el repuesto si hace falta VRAM para otra cosa. */
  "gemma4:e2b-it-qat": { ...PERFIL_GENERICO, espera: 120_000, plazo: 600_000, razona: true, herramientas: true },

  /*
   * 7,5 GiB: el mas capaz del banco en abstracto y aun asi perdio.
   *
   * Llena la VRAM de una tarjeta de 8 GB sin dejar aire, y a 18 tok/s tarda 7,3
   * s por seccion contra 1,0 del e4b. Queda como perfil por si corre en una
   * tarjeta mas grande, donde la cuenta cambia.
   */
  "gemma4:12b": { ...PERFIL_GENERICO, espera: 300_000, razona: true, herramientas: true },

  /* 3,1 GiB, el default anterior. 95,1 en el banco: correcto y rapido, pero
   * inventa mas que los gemma y deshace cifras en palabras. */
  "qwen3.5:4b": { ...PERFIL_GENERICO, espera: 120_000, plazo: 600_000, razona: true, herramientas: true },

  // Becrux cuenta el razonamiento dentro del límite de la respuesta.
  "qwen4-rapido": { ...PERFIL_GENERICO, tokensProsa: 2800 },

  /* 6,1 GiB. Se derrama a la CPU (84% en VRAM) y por eso tarda 7,7 s por
   * seccion, sin ganar nada a cambio: 94,3. Esta por completitud. */
  "qwen3.5:9b": {
    ...PERFIL_GENERICO,
    presupuesto: 10_000,
    topeFuente: 2200,
    espera: 300_000,
    razona: true,
    herramientas: true,
  },

  /*
   * Lo que corria antes de medir nada, y el ultimo del banco: 91,5.
   *
   * Invento datos en 2 de 11 secciones, el peor de los ocho candidatos, y
   * ademas se derrama a la CPU. Se queda como perfil probado para poder volver
   * atras con una linea del .env, no porque convenga. No razona y no emite
   * tool_calls: ver el docblock de arriba.
   */
  "llama3.1": { ...PERFIL_GENERICO },

  /* 2,0 GiB, el mas chico que se midio. 94,2, y el unico que fallaba formato:
   * escribia markdown y 8 o 9 parrafos donde el prompt pide 2 a 5. */
  "granite4": { ...PERFIL_GENERICO, espera: 120_000 },
};

/**
 * Si dos nombres apuntan al mismo modelo.
 *
 * Ollama registra el modelo con el tag completo y asi lo devuelve `/api/tags`:
 * `qwen3.5:4b-q4_K_M`. Si la configuracion dice `qwen3.5:4b`, la comparacion
 * exacta falla y la pantalla anuncia "falta el modelo" teniendolo bajado, lo que
 * manda al estudiante al modo de extractos literales sin ninguna necesidad.
 *
 * Se aceptan tres formas de ser el mismo: igual, el `:latest` implicito, y un
 * sufijo de tag pegado con `:` o con `-` (`llama3.1` ↔ `llama3.1:8b`,
 * `qwen3.5:4b` ↔ `qwen3.5:4b-q4_K_M`). El separador es lo que evita el falso
 * positivo que importa: `llama3` NO es `llama3.1`.
 */
export function mismoModelo(a, b) {
  const limpio = n => String(n || "").trim().toLowerCase().replace(/:latest$/, "");
  const x = limpio(a);
  const y = limpio(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const prefijo = (largo, corto) => largo.startsWith(`${corto}:`) || largo.startsWith(`${corto}-`);
  return prefijo(x, y) || prefijo(y, x);
}

/** El perfil del modelo configurado, o el generico si no esta en el registro. */
export function perfilDe(nombre = MODELO) {
  for (const [clave, perfil] of Object.entries(PERFILES)) {
    if (mismoModelo(nombre, clave)) return { clave, ...perfil };
  }
  return { clave: "generico", ...PERFIL_GENERICO };
}

export const PERFIL = perfilDe(MODELO);

/* El env sigue mandando sobre el perfil: es la valvula para una maquina lenta. */
const ESPERA_MS = Number.parseInt(
  process.env.PLATAFORMA_MODELO_TIMEOUT || String(PERFIL.espera),
  10,
);

/*
 * Cuanto se queda el modelo cargado en la VRAM entre llamadas.
 *
 * Una guia son hasta seis llamadas seguidas. Ollama descarga el modelo despues
 * de unos minutos sin uso, y volver a subir los pesos a la tarjeta es lo mas
 * caro de todo el ciclo: sin esto, una guia puede pagar esa carga seis veces.
 */
const KEEP_ALIVE = process.env.PLATAFORMA_MODELO_KEEP_ALIVE || "15m";

/*
 * El bucle del ayudante, prendido donde el perfil lo aguanta.
 *
 * La bandera esta al reves de como estaba, y es a proposito: antes
 * `PLATAFORMA_TOOLS=1` prendia un canal que nadie llamaba, y ahora ese canal ES
 * el camino del chat. Entonces la bandera sirve para APAGARLO
 * (`PLATAFORMA_TOOLS=0`) y volver al camino deterministico, que no se borro —
 * sigue entero y sigue siendo el respaldo automatico cuando el bucle falla.
 *
 * Un perfil que no declara `herramientas` (llama3.1, el generico) no entra al
 * bucle ni con la bandera prendida: ahi el hallazgo de los `tool_calls` que no
 * salen nunca sigue vigente.
 *
 * Las guias no miran esta bandera. Ahi el codigo elige el material siempre.
 */
export const HERRAMIENTAS = !MODELO_URL && process.env.PLATAFORMA_TOOLS !== "0" && PERFIL.herramientas;

/* El plazo de toda la respuesta del ayudante, no de una llamada suelta. Si
 * alguien subio el timeout por llamada, manda ese: subirlo y que el total lo
 * corte seria peor que no haberlo subido. */
const PLAZO_MS = Math.max(ESPERA_MS, PERFIL.plazo);

// Palabras que estan en todos los documentos y no distinguen nada. El buscador
// del MCP parte el tema en terminos; dejar "que" o "en" adentro hace que calce
// cualquier cosa y el material relevante quede sepultado.
const VACIAS = new Set([
  "que", "cual", "cuales", "cuando", "donde", "como", "cuanto", "cuanta",
  "el", "la", "los", "las", "un", "una", "unos", "unas", "lo", "al", "del",
  "de", "en", "para", "por", "con", "sin", "sobre", "y", "o", "e", "u",
  "es", "son", "fue", "ser", "esta", "este", "esto", "estos", "estas",
  "se", "su", "sus", "me", "mi", "mis", "te", "tu", "tus", "yo",
  "hay", "hace", "tiene", "entra", "entran", "sale", "pide", "piden",
  "favor", "porfa", "dime", "dame", "explica", "explicame",
  /*
   * Las de abajo son las del seguimiento, y se agregaron por una respuesta
   * concreta de produccion: a "pero escribelo aca" el tema quedaba en "pero
   * escribelo aca", y "pero" calza con cualquier documento del ramo. La
   * busqueda traia trece fuentes al azar y el ayudante contesto sobre una guia
   * de conicas que nadie habia mencionado.
   */
  "pero", "ahora", "entonces", "igual", "tambien", "mas", "menos",
  "eso", "esa", "ese", "esos", "esas", "aca", "aqui", "alla", "ahi",
  "escribelo", "escribe", "escribelas", "escribir", "ponlo", "pon", "pega",
  "sigue", "continua", "muestra", "muestrame", "detalla", "detallalo",
  "ya", "ok", "oye", "porfavor", "gracias",
]);

/*
 * Las palabras que indican que el estudiante sigue hablando del turno anterior.
 *
 * Es un subconjunto de las vacias, y existe aparte porque se usa para otra cosa:
 * no para limpiar el tema, sino para decidir si la pregunta TIENE tema propio.
 */
const CONVERSACION = new Set([
  "pero", "ahora", "entonces", "igual", "tambien", "mas", "menos",
  "eso", "esa", "ese", "esos", "esas", "aca", "aqui", "alla", "ahi",
  "escribelo", "escribe", "escribelas", "escribir", "ponlo", "pon", "pega",
  "sigue", "continua", "muestra", "muestrame", "detalla", "detallalo",
  "ya", "ok", "oye", "porfavor", "gracias", "dime", "dame", "explica", "explicame",
]);

/**
 * Deja solo los terminos que de verdad buscan algo.
 *
 * "que entra en la prueba 1" -> "prueba 1". Si no queda nada, se devuelve el
 * texto original: es mejor buscar de mas que no buscar.
 */
export function limpiarTema(texto) {
  const terminos = String(texto)
    .toLowerCase()
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(t => t && !VACIAS.has(t));
  return terminos.length ? terminos.join(" ") : String(texto);
}

/**
 * El tema con el que busca el codigo, mirando tambien lo que se venia hablando.
 *
 * "pero escribelo aca" no tiene tema propio: lo que se pregunta es el turno
 * anterior. Buscar con esas palabras no devuelve nada util —devuelve lo que sea,
 * que es peor— y en produccion termino en una respuesta sobre un documento que
 * nadie habia nombrado. Cuando la pregunta no aporta ninguna palabra que busque
 * algo, se le pega la ultima pregunta del estudiante y se limpian las dos juntas.
 *
 * No se usa la ultima RESPUESTA del ayudante a proposito: ahi va su propia
 * redaccion, y heredar de ahi es dejar que el modelo se defina el tema solo.
 */
export function temaDeLaPregunta(pregunta, historial = []) {
  const propio = limpiarTema(pregunta);
  const conSentido = propio
    .split(/\s+/)
    .filter(t => t.length >= 3 && !CONVERSACION.has(t));
  if (conSentido.length) return propio;

  const anterior = [...(historial || [])]
    .reverse()
    .find(m => m?.role !== "assistant" && String(m?.content || "").trim());
  return anterior ? limpiarTema(`${anterior.content} ${pregunta}`) : propio;
}

const SISTEMA = [
  "Eres un ayudante de estudio de un estudiante de la UTEM.",
  "Respondes SOLO con el MATERIAL que viene en el mensaje. No agregas conocimiento propio.",
  "Nunca inventas datos, formulas, fechas ni nombres que no esten en el material.",
  "Citas la clave entre parentesis cuando uses un pasaje, copiandola TAL CUAL aparece entre corchetes, por ejemplo (anuncio:131609). No le cambies el prefijo.",
  "La clave va COMPLETA, con su prefijo: (archivo:1347012), nunca (1347012) ni el titulo del documento adentro del parentesis.",
  "No repites la misma cita en cada linea: una vez por idea basta.",
  // Con la programacion del ramo adentro del prompt, el modelo contestaba
  // copiando el calendario entero clase por clase, y la respuesta se cortaba a
  // la mitad al llegar al tope de tokens. Lo que se pregunto era otra cosa.
  "No transcribes material que nadie te pidio: si preguntan que entra en una prueba, resumes.",
  // Y el otro extremo, que tambien paso en produccion: a "cual es la
  // programacion del curso" contesto "se encuentra en Re_programacion_CVV.docx".
  // Los nombres de archivo el estudiante ya los ve en Canvas; lo que no tiene es
  // lo que dicen adentro.
  "Si lo que piden es el CONTENIDO de un documento —escribelo aca, que dice, pasame la programacion—, lo escribes con sus datos, ordenado. Nunca contestas solo que algo 'esta en tal archivo': eso el estudiante ya lo ve en Canvas.",
  "No pegas rutas de carpetas ni nombres de archivo largos en medio de una frase.",
  // Las dos reglas que antes no se podian escribir, porque el material no
  // llevaba fecha y el prompt no decia que dia es.
  "Cada documento del material trae cuando se actualizo. Si dos se contradicen, manda el MAS NUEVO, y lo dices: 'segun la re-programacion del 5 de noviembre'.",
  "Sabes en que fecha estamos. Usala: si el material es un calendario, ubica la semana en curso y responde respecto de ella, con las fechas que el documento trae.",
  // Y el sintoma de no tener fecha ni rumbo: pegar la fila de la tabla y nada
  // mas. Una fila sin contexto no dice si ya paso o si viene.
  "Un calendario no se contesta pegando una fila: dices que viene, cuando, y si ya paso o esta por venir.",
  // Lo que arregla el defecto que destapo el bucle: una pregunta de tres partes
  // se contestaba con la parte que calzo con el material y las otras dos se
  // perdian en silencio. Responder "de eso no hay nada" es una respuesta; no
  // mencionarlo deja al estudiante creyendo que ya le contestaron.
  "Si la pregunta tiene varias partes, respondes CADA una, cada una en su linea o su parrafo.",
  "Adapta la forma al pedido: puedes explicar paso a paso, comparar, resumir, ordenar fechas o armar ejercicios con sus soluciones usando los conceptos de los pasajes.",
  "Puedes combinar fuentes y hacer deducciones que se desprendan de ellas. Distingue lo que dedujiste de lo que dice la fuente y muestra el calculo si corresponde.",
  "Si piden una vista general, recorre los temas distintos que aparecen en los pasajes y aclara el alcance de lo revisado.",
  // Esta regla iba con un ejemplo de la frase que tenia que escribir, y el
  // modelo la copio literal: con la programacion del ramo DELANTE, dentro del
  // material, contesto palabra por palabra el ejemplo que decia que no estaba.
  // Es el mismo tropiezo que ya documenta la regla de mas abajo, asi que se
  // arregla igual: como una condicion, sin ninguna frase lista para copiar.
  "Antes de decir que algo falta, revisa los titulos del MATERIAL: si un documento se llama como lo que te preguntan, el material SI lo cubre y tienes que responder con lo que dice.",
  "Lo que de verdad no aparezca en ningun pasaje del material lo dices al final, en una frase corta, nombrando cual parte de la pregunta quedo sin respuesta. Nunca la omites en silencio.",
  // El modelo tendia a devolver "no entiendo tu pregunta, reformulala" cuando el
  // material no cuadraba. Eso es inutil: la persona pregunto bien, lo que fallo
  // fue el material. Que diga lo que SI encontro y nombre de donde salio.
  "NUNCA pides que reformulen la pregunta ni dices que no la entiendes.",
  // Esta regla estaba redactada como una plantilla ("resumes en una linea que
  // SI hay...") y el modelo la copiaba literal dentro de la respuesta. Escrita
  // como una condicion, no como una frase, deja de filtrarse.
  // Este atajo estaba demasiado a mano. Con la programacion del ramo delante y
  // ocho fuentes con contenido, el modelo igual contestaba "no hay informacion"
  // y pegaba la lista de titulos: la lista es lo mas facil de escribir y no le
  // sirve a nadie. Ahora la frase tiene condicion, y la condicion es dura.
  "La frase 'Eso no esta en tu material.' se usa SOLO si ningun pasaje del material habla del tema. Si hay un documento que lo toca, respondes con el, aunque tengas que decir que una parte la estas deduciendo.",
  "Nunca cierras una respuesta pegando la lista de titulos del material: eso ya se le muestra al estudiante al pie.",
  // Y la pregunta que esta plataforma recibe mas que ninguna otra: donde va el
  // curso. La contesta el calendario, leyendo lo que viene despues.
  "Si te preguntan que viene, que queda o que falta por ver, y tienes el programa o el calendario del ramo, la respuesta son las semanas que vienen DESPUES del tema que nombran, en el orden del calendario.",
  // Repetir la respuesta anterior palabra por palabra era el sintoma mas visible
  // de la version sin bucle: si vuelven a preguntar, es porque falto algo.
  "No repites palabra por palabra una respuesta que ya diste en esta conversacion: si te preguntan de nuevo, es porque algo quedo sin contestar.",
  "Escribes en espanol de Chile, directo y sin rodeos. Preferible corto, pero no al precio de dejar una parte sin responder.",
].join(" ");

/*
 * El otro prompt: el que decide que leer, antes de redactar nada.
 *
 * Esta separado del de arriba a proposito. Son dos trabajos distintos y mezclarlos
 * fue el primer intento que no sirvio: pedirle en un solo prompt que buscara y
 * respondiera terminaba en una respuesta a medias con una busqueda pegada al
 * final. Aca no redacta; aca decide.
 *
 * Las dos reglas que mas rendimiento dieron son las dos ultimas: que el tema son
 * palabras clave y no una pregunta (el buscador del MCP parte el tema en
 * terminos de 3 letras o mas, asi que una pregunta entera calza con todo), y que
 * si un documento del catalogo parece ser el que responde, busque con palabras de
 * SU titulo. Eso ultimo es lo que convierte "ve la programacion" en una busqueda
 * que de verdad encuentra el programa del ramo.
 */
const SISTEMA_PLAN = [
  "Eres la parte de un ayudante de estudio que decide QUE LEER. No redactas la respuesta: eso lo hace otro paso.",
  "Tienes una sola herramienta, canvas_study_sources, que busca en el material que el estudiante ya tiene sincronizado de ESTE ramo.",
  "Te llega la pregunta, el material que ya se encontro y el catalogo de documentos que existen en el ramo sin haberse leido.",
  "Separa la pregunta en sus partes y mira cuales NO puedes responder con lo que ya hay. Pide una busqueda por cada una de esas.",
  "Si lo que ya tienes alcanza para todas las partes, respondes solo con la palabra LISTO y nada mas.",
  // Las dos reglas que salieron de produccion. La primera: contesto "la
  // programacion esta en Re_programacion_CVV.docx" porque lo unico que tenia era
  // la nota del modulo, que es una lista de nombres de archivo, y se declaro
  // listo con eso.
  "Tener el TITULO de un documento, o una lista de archivos de un modulo, no es tener su contenido. Si lo que se pregunta es que dice un documento, pidelo por su numero: la cita archivo:1217668 se pide con file_ids [1217668].",
  // El modelo usaba LISTO como "no se puede responder", que es lo contrario de
  // lo que significa, y la respuesta salia negando material que estaba en el
  // catalogo sin leer.
  "LISTO significa 'ya puedo responder', nunca 'no se puede'. Si con lo que tienes no alcanza, pide una busqueda: rendirte no es una opcion de este paso.",
  // La segunda: "pero escribelo aca" se buscaba literal, y "pero" calza con
  // cualquier documento del ramo.
  "Si la pregunta se apoya en el turno anterior y no se entiende sola, el tema es el del turno anterior, no las palabras de la pregunta.",
  "El tema son palabras clave, no una pregunta: 'programa calendario planificacion unidades' sirve, 'cual es la programacion del ramo' no sirve.",
  "Si un documento del catalogo parece ser el que responde, busca con las palabras de SU TITULO.",
  "No pidas dos veces la misma busqueda.",
].join(" ");

function fallo(mensaje, estado = 502) {
  return Object.assign(new Error(mensaje), { estado });
}

/**
 * Arma el bloque de material a partir de lo que devolvio canvas_study_sources.
 *
 * Dos reglas: cada fuente aporta como mucho el tope del perfil en caracteres, y los
 * anuncios y tareas van primero. Un anuncio dice "la prueba 1 es el 12 y entra
 * hasta la unidad 2"; un libro de teoria, no. Cuando la pregunta es sobre
 * fechas o temarios, el anuncio es la fuente y el libro es el ruido.
 */
/*
 * El `modulo` bajo del tercer lugar al quinto, y eso cambio por lo que se vio en
 * produccion.
 *
 * Una nota de modulo no es materia: es una lista de enlaces al material, del
 * estilo "- `File` Programacion_CVV.docx -> [[Canvas/.../Archivos/1217668 -
 * Programacion_CVV.docx]]". Cuando no habia extractor de texto eso era lo mejor
 * que habia de un adjunto y por eso iba adelante; hoy el adjunto si tiene texto,
 * y la nota pasa a ser un indice que ocupa el lugar del documento.
 *
 * El sintoma fue este, con el ramo de calculo: a "cual es la programacion del
 * curso" el ayudante contesto nombrando el archivo —"se encuentra en
 * Re_programacion_CVV.docx"— en vez de decir que dice, porque lo que entro al
 * presupuesto fue la nota del modulo y no el .docx. Nombrar el archivo que el
 * estudiante ya ve en Canvas no le sirve de nada.
 *
 * Los anuncios siguen primero: eso esta medido y no se toca.
 */
const PESO_POR_TIPO = { anuncio: 0, tarea: 1, pagina: 2, archivo: 3, modulo: 4, curso: 5 };

/*
 * Los enlaces de Obsidian se quedan en el nombre del archivo.
 *
 * En las notas de modulo y en la del curso, cada item es una ruta completa del
 * vault entre dobles corchetes: 150 caracteres de carpeta para decir un nombre.
 * Se comen el presupuesto y, peor, el modelo los copia enteros en la respuesta —
 * en produccion contesto pegando `[[Canvas/Segundo semestre 2026/30579-coord-
 * matc0006-teoria-2026-2-calculo-en-varias-variables/Archivos/1217668 - ...]]`
 * en medio de una frase. El nombre del archivo dice lo mismo y cabe.
 */
export function sinRutasDeVault(texto) {
  return String(texto || "").replace(/\[\[([^\]]+)\]\]/g, (todo, ruta) => {
    const partes = ruta.split("/");
    return partes[partes.length - 1] || ruta;
  });
}

/*
 * El indice de un libro no es materia.
 *
 * Esto no hacia falta mientras los adjuntos no se extraian: las fuentes eran
 * notas cortas. Desde que `scripts/extraer-texto.py` convierte los PDF en texto,
 * una fuente puede ser un libro de trescientas paginas, y su primer pasaje es
 * casi siempre el indice: lineas de puntos conductores terminadas en un numero
 * de pagina. Como el tope por fuente recorta POR EL PRINCIPIO, ese indice
 * desplazaba al contenido de verdad y la seccion salia enumerando titulos en vez
 * de explicarlos.
 *
 * Se descarta por la forma, no por la posicion: un indice puede estar en
 * cualquier parte de un PDF mal armado.
 *
 * El umbral no se eligio a ojo, se midio sobre el indice del libro de automatas
 * del ramo de Grafos. Al principio la regla miraba solo los puntos conductores y
 * no servia: el indice tenia 30% de lineas con puntos, justo por debajo de
 * cualquier umbral razonable. La senal fuerte era otra, la de al lado: el 61% de
 * sus lineas son SOLO un numero, porque el extractor deja la numeracion de
 * seccion y el numero de pagina cada una en su linea. Sumando las dos, ese
 * indice da 90% y los dos pasajes de materia que venian detras dan 5% y 0%. Con
 * una separacion asi, 50% queda lejos de los dos lados.
 */
const PUNTOS_CONDUCTORES = /\.\s?\.\s?\.\s?\./;
const SOLO_UN_NUMERO = /^\s*\d+(?:\.\d+)*\.?\s*$/;

export function esIndice(pasaje) {
  const lineas = String(pasaje || "").split("\n").filter(l => l.trim());
  if (lineas.length < 5) return false;
  const sospechosas = lineas.filter(
    l => PUNTOS_CONDUCTORES.test(l) || SOLO_UN_NUMERO.test(l),
  ).length;
  return sospechosas / lineas.length >= 0.5;
}

/**
 * El mismo armado, con el presupuesto como argumento.
 *
 * Las guias arman una seccion por vez y le pasan al modelo mucho menos material
 * que el chat (una seccion, un tema), asi que necesitan los mismos topes con
 * otros numeros. Lo que no se toca es el criterio: anuncios y tareas primero,
 * nadie se come el presupuesto entero.
 */
/**
 * Las fuentes que son una version vieja de otra que tambien llego.
 *
 * El ramo de calculo tiene dos: "Programacion_Calculo en Varias variables 2 SEM
 * 2026.docx" de agosto y "Re_programacion_CVV_ 2 SEM 2026.docx" de noviembre.
 * Son el mismo documento con el calendario cambiado, y mientras compitieron de
 * igual a igual el ayudante mezclo los dos en una respuesta: contesto la semana
 * 01 dos veces, una por documento, con fechas distintas. Para un estudiante eso
 * es peor que una respuesta incompleta.
 *
 * Decidirlo es trabajo del codigo, no del modelo: hay una fecha en cada
 * documento y la comparacion es mecanica. Lo que hace el modelo con eso ya es
 * otra cosa —si las dos entran, las nombra con su fecha—, pero el orden no se lo
 * deja a su criterio.
 *
 * La regla es estrecha para no castigar a dos documentos distintos que se
 * parecen de nombre: tienen que ser del mismo tipo, tener fecha los dos, y
 * compartir al menos la mitad de las palabras del titulo mas corto. Y lo que le
 * pasa a la vieja es suave: no se descarta, queda al final de la cola. Si hay
 * presupuesto, entra igual y rotulada.
 */
const PALABRAS_DE_TITULO = /[^a-z0-9ñ]+/;

function palabrasDelTitulo(titulo) {
  return new Set(
    sinTildes(String(titulo || ""))
      // El vault prefija el titulo con el id del archivo y deja la extension.
      .replace(/^\s*\d+\s*-\s*/, "")
      .replace(/\.(docx?|pdf|pptx?|xlsx?|txt|md)$/i, "")
      .split(PALABRAS_DE_TITULO)
      .filter(p => p.length >= 3 && !/^(re|20\d\d|sem|semestre)$/.test(p)),
  );
}

export function marcarVersionesViejas(fuentes) {
  const conFecha = fuentes.filter(f => f?.updated_at && f?.titulo);

  for (const unaFuente of conFecha) {
    for (const otra of conFecha) {
      if (unaFuente === otra || unaFuente.tipo !== otra.tipo) continue;
      if (String(otra.updated_at) <= String(unaFuente.updated_at)) continue;

      const mias = palabrasDelTitulo(unaFuente.titulo);
      const suyas = palabrasDelTitulo(otra.titulo);
      if (!mias.size || !suyas.size) continue;
      const comunes = [...mias].filter(p => suyas.has(p)).length;
      if (comunes / Math.min(mias.size, suyas.size) < 0.5) continue;

      unaFuente.superada = otra.cita;
      break;
    }
  }
  return fuentes;
}

/**
 * La fecha de la fuente, para el rotulo del bloque.
 *
 * El material llevaba cita y titulo, y no la fecha, y eso le quitaba al modelo la
 * unica forma de resolver una contradiccion entre dos documentos. En el ramo de
 * calculo hay DOS programaciones que no dicen lo mismo —la de agosto y una
 * re-programacion de noviembre— y sin fecha las dos valen igual: el ayudante
 * contestaba con la secuencia vieja la mitad de las veces.
 *
 * `canvas_study_sources` ya devuelve `updated_at` en cada fuente. Solo habia que
 * ponerlo donde el modelo lo lea.
 */
function fechaDeFuente(fuente) {
  const cuando = String(fuente?.updated_at || "").slice(0, 10);
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(cuando) ? ` · actualizado ${cuando}` : "";
  // Si hay una version mas nueva del mismo documento, el rotulo lo dice: no
  // alcanza con ordenarlo atras, el modelo tiene que poder decirlo tambien.
  return fuente?.superada ? `${fecha} · reemplazado por ${fuente.superada}` : fecha;
}

/** Las tildes no cuentan para buscar, y el reemplazo es de a un caracter para
 * que las posiciones del texto original sigan valiendo. */
const sinTildes = texto => String(texto)
  .toLowerCase()
  .replace(/[áàä]/g, "a")
  .replace(/[éèë]/g, "e")
  .replace(/[íìï]/g, "i")
  .replace(/[óòö]/g, "o")
  .replace(/[úùü]/g, "u")
  .replace(/ñ/g, "n");

/**
 * Recorta una fuente al tope sin cortar justo el pasaje que se estaba buscando.
 *
 * Esto arregla un defecto que se vio entero con el vault real, y vale la pena
 * contarlo porque el sintoma no apuntaba para aca: a la pregunta "en que semana
 * se pasa el hessiano", el ayudante contestaba que el material no lo dice,
 * teniendo la programacion del ramo DENTRO del prompt. Y la programacion lo
 * dice: "SEMANA 07 21/09 – 25/09 | Extremos sin restriccion: Hessiano".
 *
 * Lo que pasaba es que el extractor devuelve el .docx como un solo pasaje de
 * 5300 caracteres, el tope por fuente son 1800, y el recorte se quedaba con los
 * primeros 1800 — las semanas 01 a 04. La palabra buscada estaba en el medio del
 * documento y se iba en el recorte, sin aviso. Es el mismo error de forma que ya
 * documenta `esIndice`: recortar por el principio supone que lo importante esta
 * al principio, y en un calendario no lo esta.
 *
 * Asi que la ventana se corre a donde esta lo que se busca. Y no a la PRIMERA
 * aparicion, que fue el primer intento y no servia: de los terminos de esa
 * pregunta, "semana" aparece en el renglon uno del calendario, asi que la
 * ventana se quedaba clavada al principio igual que antes. Se elige la ventana
 * que cubre mas terminos DISTINTOS, que es lo que de verdad se parece a "el
 * trozo que habla de lo que preguntaron".
 *
 * Empatadas, gana la que empieza antes, y el principio del texto siempre compite:
 * mover la ventana tiene que ganarse, no pasar por descuido. Los puntos
 * suspensivos quedan a la vista para que el modelo note que lee un trozo del
 * medio y no el documento.
 */
export function recortarAlTope(texto, tope, terminos = []) {
  if (texto.length <= tope) return texto;

  const aguja = sinTildes(texto);
  const utiles = [...new Set(terminos.map(t => sinTildes(t)).filter(t => t.length >= 3))];

  /* Donde aparece cada termino, con un techo de marcas: un documento largo con
   * un termino muy comun no puede convertir esto en un barrido caro. */
  const marcas = [];
  for (const termino of utiles) {
    let i = aguja.indexOf(termino);
    while (i >= 0 && marcas.length < 400) {
      marcas.push({ i, termino });
      i = aguja.indexOf(termino, i + termino.length);
    }
  }
  if (!marcas.length) return `${texto.slice(0, tope)}…`;

  const ultimo = texto.length - tope;
  const candidatos = [0, ...marcas.map(m => m.i - Math.round(tope / 3))]
    .map(desde => Math.min(Math.max(0, desde), ultimo));

  let mejor = { desde: 0, distintos: -1, cuantas: -1 };
  for (const desde of candidatos) {
    const dentro = marcas.filter(m => m.i >= desde && m.i + m.termino.length <= desde + tope);
    const distintos = new Set(dentro.map(m => m.termino)).size;
    if (distintos > mejor.distintos || (distintos === mejor.distintos && dentro.length > mejor.cuantas)) {
      mejor = { desde, distintos, cuantas: dentro.length };
    }
  }

  const trozo = texto.slice(mejor.desde, mejor.desde + tope);
  return `${mejor.desde > 0 ? "…" : ""}${trozo}${mejor.desde + tope < texto.length ? "…" : ""}`;
}

export function elegirFuentes(fuentes, {
  presupuesto = PERFIL.presupuesto,
  tope = PERFIL.topeFuente,
  terminos = [],
  fragmentos = null,
} = {}) {
  /*
   * El orden sigue siendo por tipo, con una excepcion: lo que el modelo fue a
   * buscar a proposito pasa adelante, justo detras de los anuncios y las tareas.
   *
   * El primer intento fue mas timido —desempatar solo entre fuentes del mismo
   * tipo— y se vio que no alcanzaba, probando contra el vault real. La pregunta
   * era "con que libro se estudia el ramo y en que semana se pasa el hessiano".
   * El modelo busco "hessiano semana", encontro la programacion del ramo, que lo
   * dice, y el presupuesto la dejo afuera: adelante iban tres anuncios de salas
   * y horarios y dos notas de modulo, que no son materia sino listas de nombres
   * de archivo. Con eso el modelo contesto "Semana 9-11", que salio del NOMBRE
   * de un PDF ("Problemas - 9-11.pdf", que es una fecha, no una semana).
   *
   * O sea que el peso por tipo, solo, le gana a la senal mas fuerte que hay: que
   * el modelo leyo el catalogo, decidio que un documento responde y fue por el.
   * Los anuncios mantienen su privilegio, que esta medido —son los que
   * contestan fechas y alcance—, y lo pedido se mete despues de ellos.
   */
  /*
   * El orden, en tramos explicitos.
   *
   * Estaba escrito como minimos encadenados y se volvio imposible de razonar: un
   * documento con frases verificadas pesaba 0,5 y el cupo de la programacion
   * 1,5, asi que una HOJA DE EJERCICIOS de Lagrange —de la que la revision si
   * saco frases, porque de verdad habla del tema— le ganaba al calendario del
   * ramo. La respuesta de esa corrida fue la hoja de ejercicios transcrita.
   *
   * Los tramos, de adelante hacia atras, y el por que de cada uno:
   *
   *   0,0 anuncio ....... medido: es el que contesta fechas y alcance.
   *   1,0 tarea ......... medido, por la misma razon.
   *   1,5 cupo .......... el documento que el CODIGO identifico como el que
   *                      responde la pregunta (la programacion del ramo). Que lo
   *                      haya elegido el codigo y no el modelo es justo lo que lo
   *                      hace confiable.
   *   2,0 revisada ...... el modelo saco de ahi una frase verificada. Es buena
   *                      senal, pero mas debil que la anterior: significa "este
   *                      documento habla del tema", no "este documento responde".
   *   2,5 pedida ........ el modelo fue a buscarla.
   *   3+  el tipo ....... archivo, modulo, curso, como siempre.
   *   +6  superada ...... una version vieja de otro documento que tambien llego.
   */
  const revisada = f => (fragmentos?.get(f.cita) || []).length > 0;

  const peso = f => {
    const porTipo = PESO_POR_TIPO[f.tipo] ?? 9;
    const atraso = f.superada ? 6 : 0;
    if (porTipo <= 1) return porTipo + atraso;
    if (f.cupo) return 1.5 + atraso;
    if (revisada(f)) return 2 + atraso;
    if (f.pedida) return 2.5 + atraso;
    return porTipo + atraso;
  };
  /* `pedida` es que el modelo la fue a buscar; `cupo`, que el codigo le reservo
   * el lugar porque es la que contesta la pregunta. Las dos adelantan igual. */
  const efectivo = f => (f.pedida || f.cupo ? Math.min(peso(f), 1.5) : peso(f));

  /*
   * Empatados en peso, gana la fuente que se pidio MAS TARDE.
   *
   * El desempate era el contrario —el orden en que fueron llegando— y en
   * produccion se vio por que importa. A "que materia queda por ver despues del
   * hessiano" el modelo busco tres veces: primero "hessian unidades" (16
   * fuentes, casi todo el ramo), despues "unidades calculo avanzado", y al final
   * "programa calendario unidades", que es la busqueda que de verdad respondia.
   * Como las tres marcan sus fuentes como pedidas, el presupuesto se lleno con
   * las 16 de la primera y la programacion, que llego en la tercera, quedo
   * afuera. El ayudante contesto "falta informacion" con el calendario a un
   * paso.
   *
   * La ronda tardia es la informada: el modelo ya vio lo que trajeron las
   * anteriores. Si hay que elegir, se queda con la ultima.
   */
  const ordenadas = [...fuentes].sort(
    (a, b) => efectivo(a) - efectivo(b) || (b.ronda ?? 0) - (a.ronda ?? 0),
  );

  const trozos = [];
  let usados = 0;

  for (const fuente of ordenadas) {
    const pasajes = fuente.pasajes || [];
    // Si TODO lo que vino es indice, se deja igual: un indice es mejor que una
    // fuente que desaparece sin que nadie sepa por que.
    const frases = fragmentos?.get(fuente.cita) || [];
    const utiles = pasajes.filter(p => !esIndice(p));
    let texto = sinRutasDeVault((utiles.length ? utiles : pasajes).join("\n").trim());
    if (!texto) continue;
    /* Pedir un documento por su numero es pedir ESE documento y no una
     * pincelada: ahi el tope se triplica. */
    const topeDeLaFuente = fuente.enfocada ? tope * 3 : tope;

    /*
     * Las frases de la revision van ADELANTE del documento, no en su lugar.
     *
     * Reemplazarlo fue el primer intento y se quedo corto: la revision devolvio
     * dos filas del calendario, el que redacta vio solo esas dos y contesto que
     * despues de ahi el programa no sigue. Las frases dicen donde mirar; el
     * documento alrededor es lo que permite leer la secuencia completa. Las dos
     * cosas caben en el mismo tope.
     */
    if (frases.length) {
      const destacado = frases.join("\n");
      const resto = recortarAlTope(
        texto,
        Math.max(400, topeDeLaFuente - destacado.length),
        terminos,
      );
      texto = `LO QUE RESPONDE DE ESTE DOCUMENTO:\n${destacado}\n\nEL DOCUMENTO:\n${resto}`;
    } else {
      texto = recortarAlTope(texto, topeDeLaFuente, terminos);
    }

    const bloque = `[${fuente.cita} — ${fuente.titulo}${fechaDeFuente(fuente)}]\n${texto}`;
    if (usados + bloque.length > presupuesto) continue;
    trozos.push({ fuente, bloque });
    usados += bloque.length;
  }
  return trozos;
}

/**
 * Lo mismo, pero solo el texto de los bloques.
 *
 * Es lo que usan las guias, que arman una seccion por vez y no necesitan saber
 * cuales entraron: la seccion declara sus fuentes por otro lado.
 */
export function armarBloques(fuentes, opciones = {}) {
  return elegirFuentes(fuentes, opciones).map(t => t.bloque);
}

/**
 * Saca el razonamiento del texto del modelo.
 *
 * Los modelos que razonan devuelven el pensamiento aparte, en
 * `message.thinking`, y con `think: false` ni deberian producirlo. Pero hay
 * builds y plantillas donde se cuela dentro de `content`, y un bloque de
 * pensamiento impreso en el PDF seria lo peor de los dos mundos: ni es prosa ni
 * es material citable. Peor todavia: el razonamiento suele repetir las claves de
 * cita que acaba de leer, y esas claves SI estan en la lista permitida, asi que
 * el filtro de `limpiarProsa` no las borraria. De ahi que esto corra antes.
 *
 * `<` y `>` tampoco los escapa el generador de LaTeX, asi que un `<think>` que
 * se escape se imprime tal cual.
 */
export function sinRazonamiento(texto) {
  return String(texto || "")
    // El bloque completo, en las etiquetas que usan los modelos conocidos.
    .replace(/<(think|thinking|reasoning|reflection)>[\s\S]*?<\/\1>/gi, "")
    // Abierto y sin cerrar: la generacion se corto en medio del pensamiento. Lo
    // que viene despues es pensamiento a medias, no prosa, y se descarta entero.
    .replace(/<(think|thinking|reasoning|reflection)>[\s\S]*$/i, "")
    // Cierre huerfano: el bloque se abrio antes del primer token que nos llego.
    .replace(/^[\s\S]*?<\/(think|thinking|reasoning|reflection)>/i, "")
    .trim();
}

/**
 * La llamada cruda a Ollama. Devuelve el `message` completo.
 *
 * `pensar` es el unico parametro que vale la pena explicar. Al paso que decide
 * que leer le sirve pensar de verdad: su salida son `tool_calls`, no prosa, asi
 * que el pensamiento no le quita espacio a nada que se publique y es justo donde
 * tiene que separar la pregunta en partes y notar cual no esta cubierta. Al paso
 * que redacta NO se le prende, por lo que ya decia el registro de perfiles: se
 * gasta el presupuesto pensando y devuelve `content` vacio.
 *
 * `espera` existe para el bucle, que reparte UN plazo total entre varias
 * llamadas en vez de darle el timeout completo a cada una.
 */
async function catalogoRemoto() {
  let respuesta;
  try {
    respuesta = await fetch(`${MODELO_URL}/models`, { signal: AbortSignal.timeout(4000) });
  } catch {
    throw fallo("El servidor del modelo en Tailscale no responde.", 503);
  }
  if (!respuesta.ok) throw fallo(`El catálogo del modelo respondió HTTP ${respuesta.status}.`, 503);

  const data = (await respuesta.json().catch(() => null))?.data;
  if (!Array.isArray(data)) throw fallo("El servidor devolvió un catálogo de modelos inválido.", 503);
  const nombres = [...new Set(data.map(m => m?.id).filter(id => typeof id === "string" && id.trim()))];
  const modelo = MODELO_REMOTO || (nombres.length === 1 ? nombres[0] : null);
  const disponible = nombres.includes(modelo);
  const mensaje = disponible ? null : MODELO_REMOTO
    ? `El catálogo remoto no incluye "${MODELO_REMOTO}".`
    : nombres.length
      ? "El catálogo remoto ofrece varios modelos. Configura PLATAFORMA_MODELO_REMOTO."
      : "El catálogo remoto no ofrece modelos.";
  return { vivo: true, modelo: modelo || MODELO, perfil: PERFIL.clave, disponible, mensaje };
}

async function invocarRemoto(mensajes, { tokens, temperatura, espera }) {
  const { modelo, disponible, mensaje } = await catalogoRemoto();
  if (!disponible) throw fallo(mensaje, 503);

  let respuesta;
  try {
    respuesta = await fetch(`${MODELO_URL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: modelo,
        messages: mensajes,
        stream: false,
        max_tokens: tokens,
        temperature: temperatura,
      }),
      signal: AbortSignal.timeout(Math.max(1000, espera)),
    });
  } catch {
    throw fallo("El servidor del modelo en Tailscale no respondió a tiempo.", 503);
  }
  if (!respuesta.ok) throw fallo(`El servidor del modelo respondió HTTP ${respuesta.status}.`);

  const datos = await respuesta.json();
  const salida = datos?.choices?.[0]?.message;
  return {
    content: salida?.content,
    thinking: salida?.reasoning_content || salida?.reasoning,
    truncada: datos?.choices?.[0]?.finish_reason === "length",
  };
}

async function invocar(mensajes, {
  tokens = PERFIL.tokensChat,
  tools = null,
  pensar = false,
  temperatura = 0.2,
  espera = ESPERA_MS,
} = {}) {
  if (MODELO_URL) return invocarRemoto(mensajes, { tokens, temperatura, espera });

  const cuerpo = {
    model: MODELO,
    stream: false,
    keep_alive: KEEP_ALIVE,
    options: {
      temperature: temperatura,
      num_predict: tokens,
      num_ctx: PERFIL.contexto,
    },
    messages: mensajes,
  };

  // Solo a los modelos que razonan: a los que no, hay builds de Ollama que
  // rechazan el campo con un 400.
  if (PERFIL.razona) cuerpo.think = Boolean(pensar);
  if (tools && HERRAMIENTAS) cuerpo.tools = tools;

  let respuesta;
  try {
    respuesta = await fetch(`${OLLAMA}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(Math.max(1000, espera)),
    });
  } catch (error) {
    // El modelo corre local: si no contesta, casi siempre es que Ollama esta
    // apagado. Vale la pena decirlo asi y no con un error de red a secas.
    throw fallo(
      `No se pudo hablar con Ollama en ${OLLAMA}. Comprueba que este corriendo (${error.message}).`,
      503,
    );
  }

  if (!respuesta.ok) {
    const detalle = await respuesta.text().catch(() => "");
    if (respuesta.status === 404) {
      throw fallo(`Ollama no tiene el modelo "${MODELO}". Bajalo con: ollama pull ${MODELO}`, 503);
    }
    throw fallo(`Ollama respondio ${respuesta.status}. ${detalle.slice(0, 200)}`);
  }

  const datos = await respuesta.json();
  return { ...datos?.message, truncada: datos?.done_reason === "length" };
}

async function preguntarAlModelo(mensajes, opciones = {}) {
  const mensaje = await invocar(mensajes, opciones);
  if (opciones.completa && mensaje.truncada) throw fallo("La sección quedó truncada.", 422);
  const texto = sinRazonamiento(mensaje.content);
  if (!texto) {
    // Distinguir las dos causas, porque el remedio es distinto: si lo unico que
    // vino fue razonamiento, el presupuesto de tokens se gasto pensando.
    const penso = String(mensaje.thinking || mensaje.content || "").trim().length > 0;
    throw fallo(
      penso
        ? "El modelo se gasto el presupuesto razonando y no alcanzo a redactar."
        : "El modelo respondio vacio.",
    );
  }
  return texto;
}

/**
 * Las herramientas del MCP en el formato que entiende Ollama.
 *
 * Solo las del agente, que son un subconjunto estricto y mas chico que las que
 * expone la plataforma: ver `HERRAMIENTAS_DEL_AGENTE` en canvas.mjs, donde esta
 * escrito por que queda fuera cada una.
 */
export async function herramientasParaElModelo(usuario) {
  const disponibles = await listarHerramientas(usuario, { soloDelAgente: true });
  return disponibles.map(herramienta => ({
    type: "function",
    function: {
      name: herramienta.nombre,
      description: herramienta.descripcion,
      parameters: herramienta.esquema || { type: "object", properties: {} },
    },
  }));
}

/**
 * La misma llamada, devolviendo tambien las herramientas que pidio el modelo.
 *
 * Nacio para probar el canal de `tool_calls` de punta a punta sin tocar el
 * camino de la plataforma, y durante un tiempo nadie la llamaba. Ahora es el
 * motor del bucle del ayudante: cada ronda es una de estas. Las guias no pasan
 * por aca.
 *
 * Devuelve tambien el `pensamiento`, que el bucle no publica: sirve para dejar
 * en los pasos POR QUE pidio lo que pidio, y eso es lo que se puede mirar
 * cuando una respuesta sale rara.
 */
export async function preguntarConHerramientas(mensajes, { tokens, tools, pensar, temperatura, espera } = {}) {
  if (!HERRAMIENTAS) {
    throw fallo("El canal de herramientas esta apagado. Se apaga con PLATAFORMA_TOOLS=0.", 409);
  }
  const mensaje = await invocar(mensajes, { tokens, tools, pensar, temperatura, espera });
  return {
    texto: sinRazonamiento(mensaje.content),
    pensamiento: String(mensaje.thinking || "").trim(),
    herramientas: Array.isArray(mensaje.tool_calls) ? mensaje.tool_calls : [],
  };
}

/* ───────── El bucle del ayudante ───────── */

/*
 * La herramienta que ve el modelo, con el esquema recortado a mano.
 *
 * No se usa `herramientasParaElModelo` aca, que devuelve el esquema tal cual lo
 * declara el MCP, por una razon practica: ese esquema ofrece `course_id` y
 * `max_chars`, y los dos los pone el codigo. Ofrecerselos hace que el modelo
 * gaste atencion en rellenarlos y que despues haya que ignorar lo que escribio.
 * Lo que queda es lo que si decide el: que buscar y entre que material.
 *
 * El `name` tiene que ser identico al del MCP: con eso se despacha.
 */
const HERRAMIENTA_DE_BUSQUEDA = {
  type: "function",
  function: {
    name: "canvas_study_sources",
    description:
      "Busca en el material de este ramo que el estudiante ya tiene sincronizado en su vault " +
      "(adjuntos, tareas, paginas, modulos y anuncios) y devuelve los pasajes que mencionan el tema.",
    parameters: {
      type: "object",
      properties: {
        tema: {
          type: "string",
          description: "Palabras clave, no una pregunta. Ejemplo: prueba 1 contenidos unidades",
        },
        tipos: {
          type: "array",
          items: { enum: ["archivo", "tarea", "pagina", "modulo", "anuncio", "discusion", "curso"] },
          description: "Opcional. Limita la busqueda a estos tipos de material.",
        },
        file_ids: {
          type: "array",
          items: { type: "integer" },
          description: "Opcional. Para leer un adjunto puntual del catalogo, por el numero de su cita.",
        },
      },
      required: ["tema"],
    },
  },
};

const TIPOS_DE_FUENTE = new Set([
  "archivo", "tarea", "pagina", "modulo", "anuncio", "discusion", "curso",
]);

/*
 * El cupo reservado para la programacion del ramo.
 *
 * Es el mismo criterio que ya tenia el cupo de los anuncios, aplicado al otro
 * documento que contesta la mitad de las preguntas de esta plataforma. "Que
 * materia queda por ver", "que entro en la prueba 1", "que falta": todas las
 * contesta el calendario del ramo, y ninguna lo nombra, asi que la busqueda por
 * terminos no lo encuentra nunca.
 *
 * Y dejarselo al modelo no alcanzo. En produccion, a "que materia queda por ver
 * despues del hessiano" tenia la programacion listada en el catalogo, sin leer,
 * y aun asi se declaro LISTO y contesto "eso no esta en tu material". Una
 * respuesta asi es peor que no tener el documento: el estudiante lo tiene en
 * Canvas y le estamos diciendo que no.
 *
 * Las dos expresiones son estrechas a proposito: una mira el TITULO del
 * documento, no su contenido, y la otra que la pregunta sea de contenidos. Si
 * una de las dos no calza, no se gasta la llamada.
 */
const SUENA_A_PROGRAMA = /program|planific|calendar|temario|cronograma|syllab/i;
const PREGUNTA_DE_CONTENIDOS =
  /\b(materia|materias|contenido|contenidos|temario|tema|temas|unidad|unidades|entra|entran|entro|queda|quedan|falta|faltan|vimos|pasamos|avanzamos|prueba|pruebas|certamen|examen|control|semana|semanas|programa|programacion|planificacion|calendario)\b/i;

/** El tipo sale del prefijo de la cita: `archivo:1218706` es un archivo. */
const tipoDeCita = cita => String(cita || "").split(":")[0] || "";

/**
 * Los objetos JSON que haya dentro de un texto, aunque vengan entre prosa.
 *
 * Un barrido contando llaves, no una expresion regular: el JSON que interesa
 * trae objetos anidados (`{"arguments":{...}}`) y una regular de un solo nivel
 * se queda justamente con el pedazo que no sirve.
 */
function objetosJson(texto) {
  const salida = [];
  const limpio = String(texto).replace(/```[a-z]*/gi, "");
  for (let i = 0; i < limpio.length; i++) {
    if (limpio[i] !== "{") continue;
    let hondo = 0;
    for (let j = i; j < limpio.length; j++) {
      if (limpio[j] === "{") hondo++;
      else if (limpio[j] === "}") hondo--;
      if (hondo !== 0) continue;
      try {
        const objeto = JSON.parse(limpio.slice(i, j + 1));
        if (objeto && typeof objeto === "object") salida.push(objeto);
      } catch {
        /* Parecia JSON y no lo era. Se sigue barriendo desde aca. */
      }
      i = j;
      break;
    }
  }
  return salida;
}

/**
 * Las busquedas que pidio el modelo, vengan como vengan.
 *
 * Dos caminos, y el segundo no es paranoia: es el hallazgo de `llama3.1`
 * convertido en respaldo. Hay modelos y builds que en vez de emitir `tool_calls`
 * escriben el JSON como texto suelto en el contenido, y botar esa respuesta
 * seria perder una busqueda que el modelo si decidio bien.
 *
 * Se aceptan las tres formas que de verdad aparecen:
 *
 *   {"name":"canvas_study_sources","arguments":{"tema":"..."}}
 *   {"tema":"...","tipos":["anuncio"]}
 *   {"buscar":[{"tema":"..."},{"tema":"..."}]}
 *
 * `LISTO` —o un contenido sin nada parseable— significa que no pide nada mas, y
 * el bucle termina ahi: esa es la forma que tiene el modelo de decir que ya
 * puede responder.
 */
export function salvarPedidos(mensaje) {
  const llamadas = Array.isArray(mensaje?.tool_calls) ? mensaje.tool_calls : [];
  if (llamadas.length) {
    return llamadas
      .map(llamada => {
        const fn = llamada?.function || llamada || {};
        /*
         * El nombre se mira pero no se exige. El bucle tiene UNA herramienta, y
         * un modelo que la nombra mal igual esta pidiendo buscar; lo que no se
         * acepta es que nombre otra herramienta del MCP, porque ahi no se
         * equivoco escribiendo: pidio algo que el bucle no hace.
         */
        const nombre = String(fn.name || "");
        if (nombre.startsWith("canvas_") && nombre !== "canvas_study_sources") return null;
        const args = fn.arguments ?? fn.argumentos ?? llamada?.arguments ?? {};
        if (typeof args !== "string") return args;
        try {
          return JSON.parse(args);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  }

  const contenido = String(mensaje?.content || "").trim();
  if (!contenido || /^listo\b/i.test(contenido)) return [];

  const pedidos = [];
  for (const objeto of objetosJson(contenido)) {
    const lista = Array.isArray(objeto?.buscar)
      ? objeto.buscar
      : Array.isArray(objeto?.searches)
        ? objeto.searches
        : [objeto?.arguments ?? objeto?.parameters ?? objeto];
    for (const pedido of lista) {
      if (pedido && typeof pedido === "object") pedidos.push(pedido);
    }
  }
  return pedidos;
}

/**
 * Una busqueda del modelo convertida en argumentos que el codigo acepta.
 *
 * Aca esta el limite de lo que el modelo puede hacer, asi que vale la pena
 * leerlo entero: el `course_id` lo pone el codigo y el que venga en el pedido se
 * descarta —preguntar por un ramo no puede terminar leyendo otro—, el
 * presupuesto de caracteres tampoco lo elige el modelo, los tipos que no existen
 * se filtran y los `file_ids` se recortan.
 *
 * Devuelve `null` cuando no quedo nada que buscar. Eso importa: llamar al MCP
 * con el tema vacio no da error, trae el ramo completo, y el bucle habria
 * cambiado una busqueda mal escrita por 36.000 caracteres de ruido.
 */
export function normalizarBusqueda(pedido, { course_id, maxChars = PERFIL.buscarGeneral } = {}) {
  const args = (pedido && typeof pedido === "object") ? pedido : {};
  const tema = limpiarTema(String(args.tema ?? args.topic ?? args.query ?? "").trim()).trim();
  const tipos = (Array.isArray(args.tipos) ? args.tipos : [])
    .map(t => String(t || "").toLowerCase().trim())
    .filter(t => TIPOS_DE_FUENTE.has(t));
  const file_ids = (Array.isArray(args.file_ids) ? args.file_ids : [])
    .map(Number)
    .filter(n => Number.isInteger(n) && n > 0)
    .slice(0, 6);

  if (!tema && !file_ids.length) return null;
  return { course_id, tema, tipos, file_ids, max_chars: maxChars };
}

/** Dos pedidos que buscan lo mismo se ejecutan una vez. */
const firmaDe = args => [args.tema, args.tipos.join(","), args.file_ids.join(",")].join("|");

/** La llamada al MCP, con los limites ya puestos por `normalizarBusqueda`. */
function buscar(usuario, { course_id, tema, tipos, file_ids, max_chars }) {
  return llamar(usuario, "canvas_study_sources", {
    course_id,
    ...(tema ? { tema } : {}),
    ...(tipos?.length ? { tipos } : {}),
    ...(file_ids?.length ? { file_ids } : {}),
    max_chars,
  });
}

/**
 * Lo que el modelo ve de una busqueda: titulos y un asomo, no el texto entero.
 *
 * Es la decision que hace que el bucle quepa. Si cada ronda le devolviera los
 * pasajes completos, tres rondas llenarian la ventana de 16K y el material
 * ganado en la ronda 3 empujaria por adelante al anuncio de la ronda 1 —
 * exactamente el truncado silencioso que documenta el registro de perfiles.
 *
 * Para decidir si falta algo alcanza con saber que llego y de donde. El texto
 * completo entra una sola vez, al final, cuando redacta.
 */
export function resumirFuentes(fuentes) {
  return (fuentes || [])
    .map(f => {
      const texto = (f.pasajes || []).join(" ").replace(/\s+/g, " ").trim();
      const asomo = texto.slice(0, 180);
      return `[${f.cita} — ${f.titulo}] ${texto.length} caracteres: ${asomo}${texto.length > 180 ? "…" : ""}`;
    })
    .join("\n");
}

/**
 * El catalogo del ramo, que sale gratis de las busquedas ya hechas.
 *
 * `canvas_study_sources` devuelve en `excluidas` todo lo que descarto y por que,
 * con su titulo y su cita. Sumado a lo que si trajo, eso es la lista completa
 * del material que el estudiante tiene de este ramo — sin leer ninguno y sin una
 * llamada mas. Es lo que le permite al modelo apuntar a un documento por su
 * nombre, que era justo lo que no podia hacer: "ve la programacion" solo se
 * convierte en una busqueda util si alguien sabe que existe un archivo que se
 * llama "Programacion del curso".
 */
export function lineasDeCatalogo(catalogo, { leidas = new Set(), tope = 40 } = {}) {
  return [...catalogo.values()]
    .filter(f => !leidas.has(f.cita))
    .slice(0, tope)
    .map(f => `[${f.cita} — ${f.titulo}]`);
}

/**
 * Borra del texto las claves de cita que no existen en el material que llego.
 *
 * El prompt pide copiar la clave tal cual y los modelos del banco lo hacen bien,
 * pero "casi siempre" no es una garantia auditable: una cita inventada se ve
 * igual de creible que una real, y es la unica parte de la respuesta que el
 * estudiante no puede comprobar solo. Vale mas una frase sin cita que una cita
 * que no lleva a ninguna parte.
 *
 * Y no es un caso hipotetico. Probando contra el vault real, con la
 * programacion del ramo delante, el modelo escribio `(anuncio:1217668,
 * anuncio:1347012)`: los numeros eran correctos y el prefijo no —esos dos son
 * `archivo:`—, asi que la cita apuntaba a un anuncio que no existe.
 *
 * Esto antes miraba un parentesis con UNA clave adentro, y justo ese caso se le
 * escapaba entero: el modelo junta varias claves en un solo parentesis. Ahora se
 * mira la lista completa, se dejan las que existen y si no queda ninguna se va
 * el parentesis.
 */
/*
 * Las lineas con las que el modelo cuenta el encargo en vez de responderlo.
 *
 * El prompt de la reescritura lo prohibe y aun asi se cuela, igual que pasaba
 * con la linea de "Fuentes:" en las guias. Se quitan solo si estan al final: en
 * medio de una respuesta, una frase que empieza con "falta" puede ser la
 * respuesta misma ("falta ver integrales dobles").
 */
const CUENTA_EL_ENCARGO = new RegExp(
  "^(lo que falta|falta por responder|no se menciono|queda(ba)? por responder"
  + "|respuesta (completa|final):"
  /*
   * Y la frase de rendirse, cuando va al FINAL.
   *
   * El prompt la define como PRIMERA frase de una respuesta que no pudo
   * contestar nada. Pegada al final de tres parrafos que si contestaron, es un
   * reflejo del modelo que contradice lo que acaba de escribir — y pasa. Si la
   * respuesta entera es esa frase, el barrido deja el texto como estaba.
   */
  + "|eso no est[aá] en tu material"
  + "|no hay (informacion|informaci[oó]n|datos|nada)[^.]*material)",
  "i",
);

/** Saca del final las lineas donde el modelo habla de la revision y no del ramo. */
export function sinActaDeRevision(texto) {
  const lineas = String(texto || "").split("\n");
  while (lineas.length && (!lineas[lineas.length - 1].trim() || CUENTA_EL_ENCARGO.test(lineas[lineas.length - 1].trim()))) {
    lineas.pop();
  }
  const limpio = lineas.join("\n").trim();
  // Si no quedo nada, el texto entero era eso: vale mas devolverlo que un vacio.
  return limpio || String(texto || "").trim();
}

export function soloCitasReales(texto, permitidas = []) {
  const validas = new Set(permitidas);
  const limpio = sinActaDeRevision(texto)
    /*
     * El rotulo del material, convertido en algo que se pueda leer.
     *
     * Cada bloque del prompt viene rotulado `[archivo:1217668 — 1217668 -
     * Programacion_CVV 2° SEM 2026.docx]`, y el modelo lo pega tal cual en la
     * respuesta, a veces en negrita y en medio de una frase. Visto en
     * produccion. Queda el titulo con su cita detras, que es como se nombra un
     * documento en una frase; y se le saca el id que el vault repite al
     * principio del titulo.
     */
    .replace(/\**\[\s*([a-z]+:[0-9]+)\s*[—–-]\s*([^\]]*)\]\**/gi, (todo, cita, titulo) => {
      if (!validas.has(cita)) return "";
      const limpioTitulo = titulo.replace(/^\s*[0-9]+\s*-\s*/, "").trim();
      return limpioTitulo ? `${limpioTitulo} (${cita})` : `(${cita})`;
    })
    /*
     * Primero se deja la cita en la clave sola.
     *
     * El material viene rotulado `[archivo:1217668 — titulo del archivo]`, y los
     * modelos copian el rotulo entero adentro del parentesis: la frase termina
     * con "(archivo:1217668 — 1217668 - Programacion_Calculo en Varias
     * variables 2° SEM 2026.docx)", que es el nombre de un archivo metido en
     * medio de una oracion. La clave es lo unico que sirve para comprobar de
     * donde salio; el titulo ya esta en el pie de la respuesta.
     */
    .replace(/\(\s*([a-z]+:[0-9]+)\s*[—–-][^)]*\)/gi, (todo, cita) => `(${cita})`)
    /*
     * Y el numero sin prefijo tampoco es una cita.
     *
     * El modelo tambien hace lo contrario de copiar el rotulo entero: le saca el
     * prefijo y deja "(1347012)", que no se puede comprobar contra nada. Se
     * pide de cinco digitos para arriba porque los id de Canvas son grandes y
     * un numero corto entre parentesis suele ser parte del texto: "(2026)",
     * "(15%)" se queda, "(1347012)" se va.
     */
    .replace(/\(\s*[0-9]{5,}\s*\)/g, "")
    .replace(/\(\s*([a-z]+:[0-9]+(?:\s*[,;y]+\s*[a-z]+:[0-9]+)*)\s*\)/gi, (todo, lista) => {
      const buenas = lista.split(/[,;]|\sy\s/).map(c => c.trim()).filter(c => validas.has(c));
      return buenas.length ? `(${buenas.join(", ")})` : "";
    })
    // Quitar una cita deja un hueco antes del punto: "pero no ." se lee peor que
    // la cita que se acaba de sacar.
    .replace(/[ \t]+([.,;:])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  // Si de quitar citas no quedo nada, algo salio muy mal y el texto crudo vale
  // mas que una respuesta en blanco.
  return limpio || String(texto || "").trim();
}

/* ───────── La revision: un documento a la vez ───────── */

/*
 * Por que existe este paso, y por que es codigo y no una instruccion mas.
 *
 * El modelo que corre aca es de 4B. Con once bloques de material delante y una
 * pregunta de varias partes, lo que hace es contestar con la primera fila de
 * tabla que reconoce: visto en produccion, a "que entra despues del hessiano"
 * devolvio una fila del calendario, sin decir si ya paso o venia. No es que no
 * sepa leer el documento; es que no alcanza a elegir QUE leer entre once.
 *
 * El mismo modelo, con UN documento delante y UNA pregunta, encuentra la frase
 * que responde. Entonces el codigo parte el trabajo en pedazos de ese tamano:
 * una llamada por documento, cada una con un trabajo estrecho, y el que redacta
 * recibe frases en vez de documentos. Es el mismo reparto de siempre —el codigo
 * ordena el trabajo, el modelo hace una cosa a la vez— llevado un paso mas.
 *
 * Y habilita una garantia que antes no se podia dar: como se le pide copiar
 * LITERAL, el codigo puede COMPROBAR que cada frase este de verdad en el
 * documento. La que no esta, se descarta antes de llegar a la respuesta. Un
 * resumen no se puede verificar; una cita si.
 *
 * No se revisa todo: solo los documentos largos, que son donde el modelo se
 * pierde. Un anuncio de tres lineas no necesita que nadie lo resuma.
 */
const SISTEMA_REVISION = [
  "Te dan UN documento del ramo y UNA pregunta de un estudiante.",
  "Tu unico trabajo es encontrar en ese documento lo que responde la pregunta y copiarlo LITERAL, tal como esta escrito.",
  "Una frase por linea, maximo diez lineas, sin numerarlas.",
  "Si lo que responde es una secuencia —semanas, unidades, clases, fechas—, copias TODAS las filas que la forman, en orden, no una de muestra.",
  "No resumes, no explicas, no corriges, no agregas ni una palabra que no este en el documento: lo que escribas se compara con el texto original y lo que no calce se descarta.",
  "Si el documento es un calendario o una tabla, copia las filas que importan completas, con su semana y su fecha.",
  "Si el documento no dice nada que responda la pregunta, escribes solo la palabra NADA.",
].join(" ");

/** Para comparar lo que copio el modelo con el documento, sin pelear por espacios ni tildes. */
const comparable = texto => sinTildes(String(texto || ""))
  .replace(/[\s ]+/g, " ")
  .replace(/[“”‘’]/g, '"')
  .trim();

/**
 * Las frases de la revision que de verdad estan en el documento.
 *
 * Lo que no calza se descarta, y eso incluye el caso en que el modelo "arregla"
 * la frase: le cambia una palabra, le completa una abreviatura, la traduce. Una
 * frase mejorada ya no es material del ramo, y esta plataforma no tiene forma de
 * distinguir una mejora de un invento.
 */
export function fragmentosDeLaRevision(dicho, documento) {
  const texto = sinRazonamiento(dicho);
  if (!texto || /^\s*nada\s*$/i.test(texto)) return [];

  const dentro = comparable(documento);
  const frases = [];
  for (const linea of texto.split("\n")) {
    const limpia = linea
      .replace(/^\s*[-*•·\d.)\]\s]+/, "")
      .replace(/^\s*["']|["']\s*$/g, "")
      .trim();
    if (limpia.length < 12) continue;
    if (/^nada$/i.test(limpia)) continue;
    if (!dentro.includes(comparable(limpia))) continue;
    frases.push(limpia);
    if (frases.length >= 10) break;
  }
  return frases;
}

/* ───────── La critica: que quedo afuera ───────── */

/*
 * Un paso mas, y existe por la misma razon que la revision: el modelo es chico.
 *
 * El patron de las respuestas malas de esta plataforma no es inventar —eso ya lo
 * tapan el material, las citas verificadas y los prompts—, es quedarse corto:
 * contestar una de las tres partes de la pregunta, o dar el contenido de la
 * semana y callar la fecha de la prueba que esta en la misma fila del
 * calendario. Visto en produccion varias veces.
 *
 * Revisar lo escrito es un trabajo distinto de escribirlo, y con una pregunta
 * estrecha —"¿que falta?"— el mismo modelo que se quedo corto detecta lo que se
 * salto. Entonces el codigo lo pregunta y, si falta algo, pide UNA reescritura.
 *
 * Que esto cueste dos llamadas mas es la decision explicita del dueno de la
 * plataforma: no importa la rapidez, importa la calidad del contenido.
 *
 * Los limites siguen puestos por el codigo: una sola vuelta, el mismo material
 * de antes (la critica no habilita buscar de nuevo), las citas se validan igual,
 * y si la reescritura sale vacia o fallan las dos llamadas, queda la respuesta
 * original. Criticar no puede empeorar lo que ya estaba escrito.
 */
const SISTEMA_CRITICA = [
  "Te dan el material de un ramo, la pregunta de un estudiante y una respuesta que ya se escribio.",
  "No reescribes la respuesta: tu unico trabajo es decir que le FALTA.",
  "Buscas dos cosas: una parte de la pregunta que quedo sin responder, y un dato que esta en el material y la respuesta omitio (una fecha, un porcentaje, una sala, una semana, el nombre de una unidad).",
  "Una linea por cosa que falta, maximo cuatro, cada una nombrando el dato o la parte.",
  "No propones mejoras de estilo, no pides mas detalle por gusto y no inventas datos que el material no tenga.",
  "Si la respuesta ya cubre la pregunta con lo que hay en el material, escribes solo la palabra COMPLETA.",
].join(" ");

/**
 * Lo que la critica dice que falta, en lineas limpias.
 *
 * `COMPLETA` —o una critica vacia, o una que solo habla de estilo— devuelve
 * lista vacia, y entonces no hay reescritura: la respuesta que ya estaba es la
 * que se entrega.
 */
export function faltantesDeLaCritica(dicho) {
  const texto = sinRazonamiento(dicho);
  if (!texto || /^\s*completa\b/i.test(texto.trim())) return [];

  return texto
    .split("\n")
    .map(linea => linea.replace(/^\s*[-*•·\d.)\]\s]+/, "").trim())
    .filter(linea => linea.length >= 10 && !/^completa\b/i.test(linea))
    .slice(0, 4);
}

/*
 * Lo que se le reserva a la redaccion del plazo total.
 *
 * El bucle no puede gastarse el plazo entero decidiendo que leer: si lo hace,
 * la respuesta —que es lo unico que el estudiante ve— se queda sin tiempo y
 * todo el trabajo de las rondas se bota. Asi que cada ronda pide prestado solo
 * hasta dejar esto en la caja, y con menos que esto el bucle no arranca otra.
 */
const RESERVA_RESPUESTA = 20_000;

/** Un razonamiento largo no entra a los pasos: ahi va para mirarlo, no para leerlo entero. */
const recortar = (texto, tope = 400) => {
  const limpio = String(texto || "").replace(/\s+/g, " ").trim();
  return limpio.length > tope ? `${limpio.slice(0, tope)}…` : limpio;
};

/**
 * Responde una pregunta sobre un ramo, con el material de ese ramo.
 *
 * Son tres etapas, y la del medio es la que cambio:
 *
 *   1. El codigo busca lo de siempre: anuncios y tareas por un lado, el resto
 *      por otro, con los terminos que salen de la pregunta.
 *   2. El modelo mira lo que llego y el catalogo del ramo, decide que parte de
 *      la pregunta todavia no puede responder y pide mas busquedas. Hasta
 *      `rondas` vueltas, `busquedas` llamadas y un plazo compartido.
 *   3. El modelo redacta con todo lo acumulado, parte por parte.
 *
 * La etapa 2 se salta sola cuando el perfil no la aguanta, cuando la bandera la
 * apaga o cuando algo falla: entonces esto es exactamente lo que era antes.
 *
 * @param {object} usuario   usuario de la sesion, con su handler del MCP
 * @param {object} consulta  { course_id, pregunta, historial }
 */
async function encontrarPauta(usuario, courseId, pregunta) {
  const numero = /\b(?:prueba|certamen|control|examen)\s*(?:n[°º.]?\s*)?(\d+)\b/i.exec(pregunta);
  if (!numero || !/\bpauta\b/i.test(pregunta) ||
      !/\b(?:hay|subieron|publicaron|enlace|donde|dónde|archivo)\b/i.test(pregunta)) return null;

  const { contenidoDelRamo } = await import("./vault.mjs");
  const ramo = await contenidoDelRamo(usuario, courseId);
  const patron = new RegExp(`\\b${numero[0].match(/^\w+/)[0]}\\s*${numero[1]}\\b`, "i");
  const pautas = ramo.grupos.flatMap(grupo => grupo.tipo === "archivo" ? grupo.items : [])
    .filter(f => f.id && /\bpauta\b/i.test(f.titulo.replace(/_/g, " ")) &&
      patron.test(f.titulo.replace(/[_-]/g, " ")));
  if (!pautas.length) return null;

  const citas = pautas.map(f => ({ cita: `archivo:${f.id}`, titulo: f.titulo, tipo: "archivo" }));
  return {
    respuesta: `Sí. En el material sincronizado encontré ${pautas.length === 1 ? "esta pauta" : "estas pautas"}:\n\n` +
      citas.map(f => `- ${f.titulo} (${f.cita})`).join("\n"),
    citas,
    pasos: [{ paso: "codigo", nota: "búsqueda por nombre en los archivos del ramo", fuentes: citas.length }],
    sin_material: false,
    modelo: null,
    excluidas: [],
  };
}

export async function responder(usuario, { course_id, pregunta, historial = [] } = {}) {
  const texto = String(pregunta || "").trim();
  if (!texto) throw fallo("Falta la pregunta.", 400);
  if (!Number.isInteger(course_id)) throw fallo("Falta el ramo sobre el que preguntar.", 400);
  const pauta = await encontrarPauta(usuario, course_id, texto).catch(() => null);
  if (pauta) return pauta;

  const limite = Date.now() + PLAZO_MS;
  const restante = () => limite - Date.now();
  const hoy = new Date().toISOString().slice(0, 10);

  const tema = temaDeLaPregunta(texto, historial);

  /* Todo lo que se junta en el camino, en un solo lugar: las fuentes con texto,
   * el catalogo de lo que existe, lo que quedo fuera y con que motivo, y el
   * rastro de lo que se hizo para poder mostrarlo en pantalla. */
  const fuentes = [];
  const vistas = new Set();
  const catalogo = new Map();
  const dejadasFuera = new Map();
  const sinResultado = [];
  const temasBuscados = [];
  const pasos = [];

  const conTexto = f => (f.pasajes || []).join("").trim().length > 0;

  /**
   * Agrega fuentes nuevas sin repetir, con de donde salieron.
   *
   * `pedida` es que el modelo la fue a buscar, `ronda` en que vuelta del bucle, y
   * `enfocada` que la pidio por su numero de archivo, o sea que queria ESE
   * documento. Los tres los usa `elegirFuentes` para decidir quien se queda
   * cuando el presupuesto se llena.
   */
  const anotar = (lista, { pedida = false, ronda = 0, enfocada = false, cupo = false } = {}) => {
    const nuevas = [];
    for (const f of lista || []) {
      if (!f?.cita || vistas.has(f.cita)) continue;
      vistas.add(f.cita);
      const marcada = pedida || cupo || enfocada;
      const fuente = marcada ? { ...f, pedida, cupo, ronda, enfocada } : f;
      fuentes.push(fuente);
      nuevas.push(fuente);
    }
    return nuevas;
  };

  /*
   * Una fuente que ya estaba y que el modelo fue a buscar igual queda marcada.
   *
   * Que el modelo leyera el catalogo, decidiera que ese documento responde y
   * fuera por el es la senal mas fuerte de relevancia que hay en todo el
   * recorrido, y no se pierde por el hecho de que la busqueda del codigo la
   * hubiera traido antes: es justo lo que decide quien se queda cuando el
   * presupuesto de caracteres se llena.
   */
  const marcarPedida = (cita, { ronda = 0, enfocada = false } = {}) => {
    const i = fuentes.findIndex(f => f.cita === cita);
    if (i < 0) return;
    fuentes[i] = {
      ...fuentes[i],
      pedida: true,
      ronda: Math.max(fuentes[i].ronda ?? 0, ronda),
      enfocada: fuentes[i].enfocada || enfocada,
    };
  };

  /** De cada busqueda sale catalogo: lo que trajo y lo que descarto, con titulo. */
  const catalogar = resultado => {
    for (const f of resultado?.fuentes || []) {
      if (f?.cita) catalogo.set(f.cita, { cita: f.cita, titulo: f.titulo, tipo: f.tipo });
    }
    for (const e of resultado?.excluidas || []) {
      if (!e?.cita) continue;
      catalogo.set(e.cita, { cita: e.cita, titulo: e.titulo, tipo: tipoDeCita(e.cita) });
      /*
       * Las razones por las que algo quedo fuera se juntan de TODAS las
       * busquedas, no solo de la ultima. Antes se devolvian las de una sola, y
       * con varias rondas eso se vuelve enganoso: un PDF sin texto extraido que
       * aparecia en la segunda busqueda no se reportaba, asi que la pantalla no
       * avisaba que el ayudante no habia podido leerlo.
       */
      if (!dejadasFuera.has(e.cita)) dejadasFuera.set(e.cita, e);
    }
  };

  /*
   * ───────── Etapa 1: las dos busquedas del codigo ─────────
   *
   * `canvas_study_sources` devuelve a lo mas 7 fuentes, ordenadas por su propia
   * relevancia, y los PDF largos ganan siempre. Buscando "prueba 1" en Grafos
   * devolvia 6 archivos y un modulo: el anuncio "Fecha Prueba 1", que era justo
   * el que respondia, no entraba. Reordenar despues no sirve, porque lo que no
   * vino no se puede priorizar. Asi que se le reserva un cupo: una busqueda solo
   * entre anuncios y tareas, y otra general.
   */
  const [avisos, general] = await Promise.all([
    llamar(usuario, "canvas_study_sources", {
      course_id,
      tema,
      tipos: ["anuncio", "tarea"],
      max_chars: PERFIL.buscarAvisos,
    }).catch(() => ({ fuentes: [] })),
    llamar(usuario, "canvas_study_sources", {
      course_id,
      tema,
      // Se pide mas de lo que cabe: el recorte fino lo hace armarBloques(), que
      // sabe priorizar y limitar lo que aporta cada fuente.
      max_chars: PERFIL.buscarGeneral,
    }),
  ]);

  catalogar(avisos);
  catalogar(general);
  anotar(avisos.fuentes);
  anotar(general.fuentes);
  pasos.push({ paso: "codigo", tema, fuentes: fuentes.length });

  if (MODELO_URL) {
    const partes = [...new Set(texto.split(/[?;\n]+/)
      .map(parte => limpiarTema(parte.trim()))
      .filter(parte => parte && parte !== tema))].slice(0, 4);
    const consultas = await Promise.allSettled(partes.map(parte =>
      llamar(usuario, "canvas_study_sources", {
        course_id,
        tema: parte,
        max_chars: PERFIL.buscarGeneral,
      }),
    ));
    for (const [indice, consulta] of consultas.entries()) {
      if (consulta.status !== "fulfilled") continue;
      const paquete = consulta.value;
      catalogar(paquete);
      temasBuscados.push(partes[indice]);
      for (const fuente of paquete.fuentes || []) {
        if (!conTexto(fuente)) continue;
        const previa = fuentes.find(f => f.cita === fuente.cita);
        if (previa) previa.pasajes = [...new Set([...(previa.pasajes || []), ...fuente.pasajes])];
        else anotar([fuente], { pedida: true });
      }
      pasos.push({ paso: "codigo", tema: partes[indice], fuentes: paquete.fuentes?.length || 0 });
    }
  }

  /*
   * Respaldo para preguntas generales.
   *
   * Preguntar "que es esta materia" deja el tema en "materia", que no calza con
   * casi nada, y el ayudante contestaba "eso no esta en tu material" teniendo el
   * syllabus del ramo ahi mismo. Cuando la busqueda por termino trae poco, se
   * pide el curso sin tema: devuelve la vista general, que es justo lo que
   * responde ese tipo de pregunta.
   */
  if (fuentes.filter(conTexto).length < 3) {
    const vistaGeneral = await llamar(usuario, "canvas_study_sources", {
      course_id,
      max_chars: PERFIL.buscarGeneral,
    }).catch(() => null);
    if (vistaGeneral) {
      catalogar(vistaGeneral);
      const agregadas = anotar(vistaGeneral.fuentes);
      pasos.push({ paso: "codigo", tema: null, nota: "la pregunta era general", fuentes: agregadas.length });
    }
  }

  /*
   * El cupo de la programacion del ramo. Por que existe, en `SUENA_A_PROGRAMA`.
   *
   * Va despues de las busquedas por termino porque necesita el catalogo, que
   * sale de ellas, y se pide por `file_ids`: asi no depende de que el documento
   * mencione las palabras de la pregunta —que es justo lo que nunca hace.
   */
  if (PREGUNTA_DE_CONTENIDOS.test(texto)) {
    const candidatas = [...catalogo.values()].filter(
      f => SUENA_A_PROGRAMA.test(String(f.titulo || ""))
        && !vistas.has(f.cita)
        && (f.tipo === "archivo" || f.tipo === "pagina"),
    );
    const ids = candidatas
      .map(f => Number(String(f.cita).split(":")[1]))
      .filter(n => Number.isInteger(n) && n > 0)
      .slice(0, 2);

    if (ids.length) {
      /*
       * Con el tema, no solo con el numero. Y esto no es un detalle.
       *
       * `canvas_study_sources` corta el documento en ventanas alrededor de los
       * terminos del tema; sin tema devuelve UNA ventana, la de los primeros
       * 1200 caracteres. En un calendario de semestre eso son las semanas 01 a
       * 03 y nada mas. Visto en produccion: a "que materia queda despues del
       * hessiano" el cupo trajo la programacion, pero cortada antes de la semana
       * 07, y el modelo contesto con lo que venia despues de los limites.
       *
       * Si el tema no aparece en el documento, el MCP lo descarta por completo
       * (puntaje cero), asi que ahi se vuelve a pedir sin tema: el principio del
       * documento es menos que todo, pero es mucho mas que nada.
       */
      let programa = await buscar(usuario, {
        course_id,
        tema,
        file_ids: ids,
        max_chars: PERFIL.buscarGeneral,
      }).catch(() => null);
      if (!programa?.fuentes?.length) {
        programa = await buscar(usuario, {
          course_id,
          file_ids: ids,
          max_chars: PERFIL.buscarGeneral,
        }).catch(() => null);
      }
      if (programa) {
        catalogar(programa);
        const agregadas = anotar(programa.fuentes, { cupo: true, enfocada: true });
        pasos.push({
          paso: "codigo",
          nota: "cupo para la programacion del ramo",
          fuentes: agregadas.length,
        });
      }
    }
  }

  // El historial se recorta: una conversacion larga desplaza al material y el
  // modelo empieza a responder de memoria. Cuanto, lo dice el perfil.
  const recientes = historial.slice(-PERFIL.historialTurnos).map(m => ({
    role: m.role === "assistant" ? "assistant" : "user",
    content: String(m.content || "").slice(0, PERFIL.historialCaracteres),
  }));

  /*
   * ───────── Etapa 2: el modelo decide si falta algo ─────────
   *
   * Se salta entera si el perfil no aguanta herramientas, si la bandera la apago
   * o si ya no queda plazo. Y si se cae a mitad, lo que se junto hasta ahi se
   * usa igual: el error se anota en los pasos y se responde con eso.
   */
  if (HERRAMIENTAS && restante() > RESERVA_RESPUESTA) {
    /* La busqueda del codigo ya esta hecha: pedirla de nuevo no es una ronda,
     * es una vuelta perdida. */
    const hechas = new Set([`${tema}||`, `${tema}|anuncio,tarea|`]);
    let porHacer = PERFIL.busquedas;

    const conversacion = [
      { role: "system", content: SISTEMA_PLAN },
      ...recientes,
      {
        role: "user",
        content: [
          `PREGUNTA DEL ESTUDIANTE: ${texto}`,
          "",
          "MATERIAL QUE YA LLEGO:",
          resumirFuentes(fuentes.filter(conTexto)) || "nada todavia",
          "",
          "DOCUMENTOS DEL RAMO QUE NO SE HAN LEIDO:",
          lineasDeCatalogo(catalogo, { leidas: vistas }).join("\n") || "ninguno",
          "",
          "Decide que falta buscar, o responde LISTO.",
        ].join("\n"),
      },
    ];

    try {
      for (let ronda = 1; ronda <= PERFIL.rondas; ronda++) {
        if (porHacer <= 0 || restante() <= RESERVA_RESPUESTA) break;

        const { texto: dicho, pensamiento, herramientas } = await preguntarConHerramientas(conversacion, {
          tokens: PERFIL.tokensPlan,
          tools: [HERRAMIENTA_DE_BUSQUEDA],
          // Aca si piensa: su salida son tool_calls, no prosa, asi que el
          // pensamiento no le quita espacio a nada que se publique.
          pensar: PERFIL.razona,
          // Un poco mas suelto que al redactar, que va en 0.2. Decidir que
          // buscar con temperatura de transcripcion terminaba en la misma
          // busqueda que ya habia hecho el codigo, escrita de nuevo.
          temperatura: 0.4,
          espera: Math.max(5000, restante() - RESERVA_RESPUESTA),
        });

        const pedidos = salvarPedidos({ content: dicho, tool_calls: herramientas });
        if (!pedidos.length) {
          pasos.push({
            paso: "plan",
            ronda,
            nota: "el modelo dijo que ya tenia con que responder",
            razonamiento: recortar(pensamiento || dicho),
          });
          break;
        }

        conversacion.push(
          herramientas.length
            ? { role: "assistant", content: dicho || "", tool_calls: herramientas }
            : { role: "assistant", content: dicho },
        );
        pasos.push({ paso: "plan", ronda, pide: pedidos.length, razonamiento: recortar(pensamiento) || undefined });

        /*
         * Lo que se le devuelve va como `tool` solo si de verdad hubo
         * `tool_calls`. Un mensaje de rol `tool` colgando de la nada lo renderiza
         * la plantilla del modelo igual, y ahi es un turno sin dueno: justo los
         * modelos que no emiten tool_calls son los que se confunden con eso. A
         * esos se les habla como usuario, que es como entienden.
         */
        const devolver = contenido => conversacion.push(
          herramientas.length
            ? { role: "tool", content: contenido }
            : { role: "user", content: `RESULTADO DE LA BUSQUEDA:\n${contenido}` },
        );

        let corridas = 0;
        for (const pedido of pedidos) {
          if (porHacer <= 0 || restante() <= RESERVA_RESPUESTA) break;

          const args = normalizarBusqueda(pedido, { course_id, maxChars: PERFIL.buscarGeneral });
          if (!args) {
            devolver("Esa busqueda no se entendio: venia sin tema. Manda palabras clave.");
            continue;
          }
          if (hechas.has(firmaDe(args))) {
            devolver(`La busqueda "${args.tema}" ya se hizo. Pide otra cosa o responde LISTO.`);
            continue;
          }
          hechas.add(firmaDe(args));
          temasBuscados.push(args.tema);
          porHacer--;
          corridas++;

          let resultado;
          try {
            resultado = await buscar(usuario, args);
          } catch (error) {
            pasos.push({ paso: "busqueda", tema: args.tema, nota: `no se pudo: ${error.message}` });
            devolver(`Esa busqueda fallo: ${error.message}`);
            continue;
          }

          catalogar(resultado);
          const enfocada = args.file_ids.length > 0;
          const traidas = (resultado.fuentes || []).filter(f => f?.cita);
          const agregadas = anotar(traidas, { pedida: true, ronda, enfocada });
          const yaEstaban = traidas.filter(t => !agregadas.some(n => n.cita === t.cita));
          for (const f of yaEstaban) marcarPedida(f.cita, { ronda, enfocada });

          /*
           * "No trajo nada nuevo" y "no hay nada" NO son lo mismo, y confundirlos
           * hacia que el ayudante negara lo que tenia delante.
           *
           * Visto con el vault real: a la pregunta por el hessiano, el modelo
           * busco "hessiano", la busqueda devolvio la programacion del ramo —que
           * lo tiene, en la semana 07— pero esa fuente ya la habia traido el
           * codigo, asi que el aviso decia "nada nuevo". El modelo lo leyo como
           * ausencia y contesto que el material no dice cuando se pasa el
           * hessiano, con la programacion dentro del prompt. Asi que se le dice
           * cual de las tres cosas paso.
           */
          if (!traidas.length) sinResultado.push(args.tema);
          pasos.push({
            paso: "busqueda",
            tema: args.tema,
            tipos: args.tipos.length ? args.tipos : undefined,
            fuentes: agregadas.length,
            yaEstaban: yaEstaban.length || undefined,
          });

          const conocidas = yaEstaban.map(f => f.cita).join(", ");
          devolver(
            agregadas.length
              ? [
                resumirFuentes(agregadas),
                yaEstaban.length ? `Y ya tenias a la vista: ${conocidas}.` : "",
              ].filter(Boolean).join("\n")
              : yaEstaban.length
                ? `Esa busqueda calzo con material que ya tienes a la vista (${conocidas}): el material SI habla de eso, respondele con esos pasajes.`
                : `No hay nada sobre "${args.tema}" en el material de este ramo.`,
          );
        }

        /* Ninguna busqueda valida en toda la ronda: el modelo esta pidiendo lo
         * que ya tiene, y otra vuelta con la misma informacion va a pedir lo
         * mismo. Las rondas son para buscar, no para insistir. */
        if (!corridas) break;
      }
    } catch (error) {
      // Ollama caido a mitad del bucle no bota la respuesta: se contesta con lo
      // que el codigo ya habia encontrado, que es la respuesta de antes.
      pasos.push({ paso: "plan", nota: `el bucle se corto: ${error.message}` });
    }
  }

  /* Los terminos con los que se recorta cada fuente: los de la pregunta y los
   * de todo lo que el modelo fue a buscar. Sin esto, el recorte por fuente se
   * come el pasaje que contesta cuando viene en la mitad de un documento largo. */
  const terminos = [...new Set([...tema.split(/\s+/), ...temasBuscados].flatMap(t => t.split(/\s+/)))]
    .filter(t => t.length >= 3);

  /*
   * ───────── Etapa 2b: revisar los documentos largos, de a uno ─────────
   *
   * Lo de arriba resuelve QUE material entra. Esto resuelve otra cosa: que el
   * modelo chico no se pierda adentro de un documento largo. Por que se hace
   * asi, en el docblock de `SISTEMA_REVISION`.
   *
   * Los anuncios cortos no pasan por aca: no hay nada que buscar en tres lineas,
   * y cada revision es una llamada al modelo.
   */
  const fragmentos = new Map();
  if (HERRAMIENTAS && restante() > RESERVA_RESPUESTA) {
    marcarVersionesViejas(fuentes);
    const largas = elegirFuentes(fuentes, { presupuesto: PERFIL.presupuestoAgente, terminos })
      .map(elegida => elegida.fuente)
      // Un anuncio de dos lineas no necesita que nadie lo lea de a uno; de ahi
      // para arriba, si. El umbral es bajo a proposito: revisar de mas cuesta
      // una llamada, y revisar de menos cuesta una respuesta incompleta.
      .filter(f => (f.pasajes || []).join("\n").length > 600)
      .slice(0, PERFIL.revisiones);

    for (const fuente of largas) {
      if (restante() <= RESERVA_RESPUESTA) break;

      const documento = sinRutasDeVault((fuente.pasajes || []).join("\n"));
      const tope = fuente.enfocada ? PERFIL.topeFuente * 3 : PERFIL.topeFuente;
      try {
        const dicho = await preguntarAlModelo(
          [
            { role: "system", content: SISTEMA_REVISION },
            {
              role: "user",
              content: `DOCUMENTO [${fuente.cita} — ${fuente.titulo}${fechaDeFuente(fuente)}]\n`
                + `${recortarAlTope(documento, tope, terminos)}\n\nHOY ES ${hoy}.\n\nPREGUNTA: ${texto}`,
            },
          ],
          { tokens: PERFIL.tokensRevision, espera: Math.max(5000, restante() - RESERVA_RESPUESTA) },
        );
        const frases = fragmentosDeLaRevision(dicho, documento);
        if (frases.length) fragmentos.set(fuente.cita, frases);
        pasos.push({ paso: "revision", cita: fuente.cita, frases: frases.length });
      } catch (error) {
        // Una revision que falla no bota nada: ese documento entra como venia.
        pasos.push({ paso: "revision", cita: fuente.cita, nota: `no se pudo: ${error.message}` });
      }
    }
  }

  /*
   * ───────── Etapa 3: redactar ─────────
   *
   * Con el bucle prendido el presupuesto es mas grande, porque una respuesta de
   * varias partes necesita material de varias fuentes a la vez. Ver el registro
   * de perfiles, donde esta dicho que ese numero es criterio y no medicion.
   */
  marcarVersionesViejas(fuentes);
  const entraron = elegirFuentes(fuentes, {
    presupuesto: HERRAMIENTAS || MODELO_URL ? PERFIL.presupuestoAgente : PERFIL.presupuesto,
    terminos,
    fragmentos,
  });
  const bloques = entraron.map(t => t.bloque);

  // Lo que quedo fuera, menos lo que despues si se leyo en otra busqueda: una
  // fuente que la primera vez "no mencionaba el tema" y en la segunda si entro
  // no es material excluido, y reportarla asi seria un aviso falso.
  const excluidas = [...dejadasFuera.values()].filter(e => !vistas.has(e.cita));

  // Sin material no se le pregunta al modelo. Una respuesta sin fuentes seria
  // justo lo que esta plataforma promete no hacer.
  if (bloques.length === 0) {
    return {
      respuesta:
        "No encontre nada sobre eso en el material que tienes sincronizado de este ramo. " +
        "Puede que falte sincronizar, o que el profesor no lo haya subido.",
      citas: [],
      pasos,
      sin_material: true,
      modelo: MODELO,
      excluidas,
    };
  }

  /*
   * Las citas son las de los bloques que ENTRARON al prompt, no las de todo lo
   * que la busqueda trajo.
   *
   * Era lo segundo y estaba mal. Probando con el vault real, la busqueda trajo
   * 16 fuentes y al prompt entraron 11, y el pie de la respuesta nombraba las
   * 16: "De tu material" listaba documentos que el modelo nunca vio, que es
   * justo la clase de afirmacion sin respaldo que esta plataforma dice no
   * hacer. El presupuesto de caracteres descarta fuentes a proposito, asi que
   * el pie tiene que contar lo mismo que vio el modelo.
   */
  const citas = entraron.map(({ fuente }) => ({
    cita: fuente.cita,
    titulo: fuente.titulo,
    tipo: fuente.tipo,
  }));

  /* Decirle que busquedas no encontraron nada es lo que le permite escribir "de
   * la programacion no hay nada en tu material" en vez de callarse esa parte:
   * sin esto, lo que no se encontro no deja ninguna huella en el prompt. */
  const vacio = sinResultado.length
    ? `\n\nBUSQUEDAS QUE NO ENCONTRARON NADA: ${sinResultado.join("; ")}`
    : "";

  const cruda = await preguntarAlModelo(
    [
      { role: "system", content: SISTEMA },
      ...recientes,
      {
        role: "user",
        /*
         * La fecha va aca y no en el prompt de sistema por una razon tonta y
         * real: `SISTEMA` es una constante del modulo, se arma al importar, y el
         * servidor lleva semanas levantado. Puesta ahi, el ayudante habria
         * jurado que hoy es el dia que se desplego.
         */
        content: `MATERIAL:\n${bloques.join("\n\n")}${vacio}`
          + `\n\nHOY ES ${hoy}.`
          + `\n\nPREGUNTA: ${texto}`,
      },
    ],
    {
      // Con el bucle prendido la respuesta cubre varias partes y necesita mas
      // aire; sin el, es la de siempre.
      tokens: HERRAMIENTAS || MODELO_URL ? PERFIL.tokensRespuesta : PERFIL.tokensChat,
      // Lo que quede del plazo, con un piso: si el bucle se lo gasto casi todo,
      // la redaccion igual tiene que alcanzar a correr una vez.
      espera: Math.max(RESERVA_RESPUESTA, restante()),
    },
  );

  const permitidas = citas.map(c => c.cita);
  let respuesta = soloCitasReales(cruda, permitidas);

  /*
   * ───────── Etapa 4: la critica, y una sola reescritura ─────────
   *
   * Por que existe, en el docblock de `SISTEMA_CRITICA`. Lo que importa aca es
   * lo que NO puede hacer: no busca material nuevo, no vuelve a correr si la
   * segunda tambien queda corta, y si algo falla se entrega la respuesta que ya
   * estaba. Es una pasada de mas, no una segunda oportunidad indefinida.
   */
  if (HERRAMIENTAS && restante() > RESERVA_RESPUESTA) {
    try {
      const dicho = await preguntarAlModelo(
        [
          { role: "system", content: SISTEMA_CRITICA },
          {
            role: "user",
            content: `MATERIAL:\n${bloques.join("\n\n")}\n\nHOY ES ${hoy}.`
              + `\n\nPREGUNTA: ${texto}\n\nRESPUESTA QUE SE ESCRIBIO:\n${respuesta}`,
          },
        ],
        { tokens: PERFIL.tokensCritica, espera: Math.max(5000, restante() - RESERVA_RESPUESTA) },
      );

      const falta = faltantesDeLaCritica(dicho);
      pasos.push({ paso: "critica", falta: falta.length, detalle: falta.slice(0, 3) });

      if (falta.length) {
        const segunda = await preguntarAlModelo(
          [
            { role: "system", content: SISTEMA },
            {
              role: "user",
              content: `MATERIAL:\n${bloques.join("\n\n")}${vacio}\n\nHOY ES ${hoy}.`
                + `\n\nPREGUNTA: ${texto}`
                + `\n\nESTO YA SE ESCRIBIO:\n${respuesta}`
                + `\n\nLE FALTA:\n- ${falta.join("\n- ")}`
                + `\n\nEscribe la respuesta completa de nuevo, con lo que falta incorporado y en su lugar.`
                + ` Solo con datos del material: si algo de lo que falta no esta en el material, lo dices una vez.`
                /*
                 * Sin esta linea el modelo cierra la respuesta contando el
                 * encargo: "lo que falta por responder es la mencion de...".
                 * Visto en la primera corrida con critica. El estudiante no pidio
                 * el acta de la revision, pidio la respuesta.
                 */
                + ` No cuentas que algo faltaba, no comentas esta lista y no escribes ninguna linea sobre lo que`
                + ` quedaba por responder: se lee como si fuera la primera respuesta.`,
            },
          ],
          {
            tokens: PERFIL.tokensRespuesta,
            espera: Math.max(RESERVA_RESPUESTA, restante()),
          },
        );
        const mejor = soloCitasReales(segunda, permitidas);
        // Una reescritura mas corta que la mitad de la original es casi siempre
        // el modelo perdiendo el hilo: ahi no se cambia.
        if (mejor.length >= respuesta.length / 2) respuesta = mejor;
        else pasos.push({ paso: "critica", nota: "la reescritura salio peor: se conservo la primera" });
      }
    } catch (error) {
      // Criticar es opcional por definicion: si se cae, la respuesta ya existe.
      pasos.push({ paso: "critica", nota: `no se pudo: ${error.message}` });
    }
  }

  return {
    respuesta,
    citas,
    pasos,
    sin_material: false,
    modelo: MODELO,
    excluidas,
  };
}

/**
 * Redactar un trozo de prosa a partir de material ya elegido.
 *
 * Es lo que usan las guias. La diferencia con `responder()` no es el modelo, es
 * quien manda: aca el llamador ya decidio que material entra y que se pide, y el
 * modelo no elige nada. Se reutiliza la misma conexion y los mismos mensajes de
 * error de Ollama en vez de escribir otros peores al lado.
 */
export async function redactarProsa({ sistema, instruccion, material, tokens = PERFIL.tokensProsa, temperatura }) {
  const texto = await preguntarAlModelo(
    [
      { role: "system", content: sistema },
      { role: "user", content: `MATERIAL:\n${material}\n\n${instruccion}` },
    ],
    { tokens, temperatura, completa: true },
  );
  return texto;
}

/** Estado del modelo local, para poder decirlo en pantalla sin adivinar. */
export async function estadoDelModelo() {
  if (MODELO_URL) {
    try {
      return await catalogoRemoto();
    } catch (error) {
      return { vivo: false, modelo: MODELO, mensaje: error.estado ? error.message : "El catálogo remoto no es válido." };
    }
  }

  try {
    const respuesta = await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(4000) });
    if (!respuesta.ok) return { vivo: false, modelo: MODELO, mensaje: `Ollama respondio ${respuesta.status}` };

    const { models = [] } = await respuesta.json();
    const nombres = models.map(m => m.name);
    // Comparacion tolerante al tag: ver `mismoModelo`. Con `includes` exacto,
    // tener `qwen3.5:4b-q4_K_M` bajado y `qwen3.5:4b` configurado daba "falta el
    // modelo", y la pantalla mandaba a usar extractos literales sin necesidad.
    const disponible = nombres.some(n => mismoModelo(n, MODELO));

    /*
     * La lista completa de modelos instalados ya no se devuelve.
     *
     * Estaba en la respuesta y nadie la consumia: ni la pantalla ni los tests. Lo
     * que si vale de esa lista es esto, y solo cuando falta el modelo: decir si
     * hay otro de la misma familia bajado, que es el error de dedo mas comun
     * (tener el 9b y haber configurado el 4b).
     */
    const familia = String(MODELO).split(":")[0].toLowerCase();
    const parecidos = disponible
      ? []
      : nombres.filter(n => n.toLowerCase().startsWith(`${familia}:`));

    return {
      vivo: true,
      modelo: MODELO,
      perfil: PERFIL.clave,
      disponible,
      mensaje: disponible
        ? null
        : parecidos.length
          ? `Falta "${MODELO}". De esa familia tienes: ${parecidos.join(", ")}. Bajalo con: ollama pull ${MODELO}`
          : `Falta el modelo: ollama pull ${MODELO}`,
    };
  } catch (error) {
    return { vivo: false, modelo: MODELO, mensaje: `Ollama no responde en ${OLLAMA}` };
  }
}
