/**
 * El agente contra un Ollama de mentira.
 *
 * Un servidor `node:http` en un puerto al azar, no un `fetch` parcheado: asi se
 * ejercita el fetch de verdad, el AbortSignal de verdad y los codigos de estado
 * de verdad, y cuesta un milisegundo. Corre en CI sin Ollama y sin modelo.
 *
 * El modelo y la URL se leen al importar el modulo, asi que cada variante se
 * importa con la query cambiada para saltarse el cache de ESM.
 */
import assert from "node:assert/strict";
import http from "node:http";
import test, { after } from "node:test";

/* ───────── El Ollama de mentira ───────── */

/** Lo ultimo que se le pidio, para poder revisar el cuerpo de la peticion. */
let ultimoPedido = null;
/** Todo lo que se le pidio, en orden: un bucle son varias llamadas seguidas. */
let pedidosAlModelo = [];
/** Lo que va a contestar el proximo /api/chat. */
let respuestaDelModelo = { message: { content: "" } };
/** Respuestas en fila, para los casos de varios turnos: se gastan en orden y
 * cuando se acaban vuelve a mandar `respuestaDelModelo`. */
let colaDelModelo = [];
/** Con que estado HTTP lo contesta. */
let estadoDeChat = 200;
/** Lo que reporta /api/tags. */
let instalados = [];

const servidor = http.createServer((pedido, respuesta) => {
  let crudo = "";
  pedido.on("data", trozo => { crudo += trozo; });
  pedido.on("end", () => {
    const json = (estado, cuerpo) => {
      respuesta.writeHead(estado, { "content-type": "application/json" });
      respuesta.end(JSON.stringify(cuerpo));
    };

    if (pedido.url === "/api/tags") {
      json(200, { models: instalados.map(name => ({ name })) });
      return;
    }

    ultimoPedido = { url: pedido.url, cuerpo: crudo ? JSON.parse(crudo) : null };
    pedidosAlModelo.push(ultimoPedido);
    const contesta = colaDelModelo.length ? colaDelModelo.shift() : respuestaDelModelo;
    json(estadoDeChat, estadoDeChat === 200 ? contesta : { error: "a proposito" });
  });
});

await new Promise(listo => servidor.listen(0, "127.0.0.1", listo));
const base = `http://127.0.0.1:${servidor.address().port}`;

/* Un puerto que ya nadie escucha, para el caso de Ollama apagado. */
const cerrado = http.createServer();
await new Promise(listo => cerrado.listen(0, "127.0.0.1", listo));
const baseMuerta = `http://127.0.0.1:${cerrado.address().port}`;
await new Promise(listo => cerrado.close(listo));

after(() => servidor.close());

/* ───────── Las variantes del modulo ───────── */

process.env.OLLAMA_URL = base;
process.env.PLATAFORMA_MODELO = "qwen3.5:4b-q4_K_M";
delete process.env.PLATAFORMA_TOOLS;
delete process.env.PLATAFORMA_MODELO_TIMEOUT;

/** El caso normal: modelo que razona, herramientas apagadas. */
const agente = await import("../web/src/agente.mjs");

/** El mismo modelo configurado sin la cuantizacion en el nombre. */
process.env.PLATAFORMA_MODELO = "qwen3.5:4b";
const sinCuantizacion = await import("../web/src/agente.mjs?sinCuantizacion");

/** Un modelo que no esta en el registro: tiene que caer al perfil generico. */
process.env.PLATAFORMA_MODELO = "modelo-que-nadie-conoce:1b";
const desconocido = await import("../web/src/agente.mjs?desconocido");

/** Con el bucle apagado a mano: tiene que quedar el camino deterministico. */
process.env.PLATAFORMA_MODELO = "qwen3.5:4b-q4_K_M";
process.env.PLATAFORMA_TOOLS = "0";
const sinBucle = await import("../web/src/agente.mjs?sinBucle");
delete process.env.PLATAFORMA_TOOLS;

/** Apuntando a un Ollama que no esta. */
process.env.OLLAMA_URL = baseMuerta;
const apagado = await import("../web/src/agente.mjs?apagado");
process.env.OLLAMA_URL = base;

/** Un modelo del registro que NO razona. */
process.env.PLATAFORMA_MODELO = "llama3.1:latest";
const noRazona = await import("../web/src/agente.mjs?noRazona");

const redactar = (modulo = agente) => modulo.redactarProsa({
  sistema: "sistema",
  instruccion: "instruccion",
  material: "MATERIAL",
});

/* ───────── mismoModelo ───────── */

test("el mismo modelo escrito de varias formas", () => {
  const { mismoModelo } = agente;

  // El :latest implicito, en las dos direcciones.
  assert.ok(mismoModelo("llama3.1", "llama3.1:latest"));
  assert.ok(mismoModelo("llama3.1:latest", "llama3.1"));

  // La cuantizacion pegada al tamano, que es el caso que daba el falso negativo.
  assert.ok(mismoModelo("qwen3.5:4b", "qwen3.5:4b-q4_K_M"));
  assert.ok(mismoModelo("qwen3.5:4b-q4_K_M", "qwen3.5:4b"));

  // Un tag de tamano sobre la familia.
  assert.ok(mismoModelo("llama3.1", "llama3.1:8b"));

  // Mayusculas y espacios no cuentan.
  assert.ok(mismoModelo(" QWEN3.5:4B ", "qwen3.5:4b"));
});

test("dos modelos distintos no se confunden aunque el nombre empiece igual", () => {
  const { mismoModelo } = agente;

  // El caso que importa: sin exigir separador, "llama3" calzaria con "llama3.1".
  assert.ok(!mismoModelo("llama3", "llama3.1:latest"));
  assert.ok(!mismoModelo("qwen3.5:4b", "qwen3.5:9b"));
  assert.ok(!mismoModelo("gemma4:e2b", "gemma3:e2b"));
  assert.ok(!mismoModelo("", "qwen3.5:4b"));
  assert.ok(!mismoModelo(undefined, undefined));
});

/* ───────── Perfiles ───────── */

test("el perfil sale del nombre del modelo, con la cuantizacion o sin ella", () => {
  assert.equal(agente.PERFIL.clave, "qwen3.5:4b");
  assert.equal(sinCuantizacion.PERFIL.clave, "qwen3.5:4b");
  assert.equal(noRazona.PERFIL.clave, "llama3.1");
});

test("un modelo fuera del registro cae al perfil generico, no se queda sin arrancar", () => {
  assert.equal(desconocido.PERFIL.clave, "generico");
  // Y el generico es conservador: no le manda a un modelo desconocido el
  // presupuesto del mas grande del registro.
  assert.equal(desconocido.PERFIL.presupuesto, 8000);
  assert.equal(desconocido.PERFIL.razona, false);
  assert.equal(desconocido.PERFIL.herramientas, false);
});

/* ───────── El cuerpo de la peticion ───────── */

test("la peticion lleva num_ctx, que es lo que evitaba el truncado silencioso", async () => {
  estadoDeChat = 200;
  respuestaDelModelo = { message: { content: "Una seccion con suficiente largo para pasar el minimo." } };

  await redactar();

  assert.equal(ultimoPedido.url, "/api/chat");
  assert.equal(ultimoPedido.cuerpo.options.num_ctx, agente.PERFIL.contexto);
  assert.equal(ultimoPedido.cuerpo.options.num_predict, agente.PERFIL.tokensProsa);
  assert.equal(ultimoPedido.cuerpo.stream, false);
  assert.equal(ultimoPedido.cuerpo.model, "qwen3.5:4b-q4_K_M");
});

test("el modelo se queda cargado entre llamadas", async () => {
  respuestaDelModelo = { message: { content: "Una seccion con suficiente largo para pasar el minimo." } };
  await redactar();
  assert.ok(ultimoPedido.cuerpo.keep_alive, "sin keep_alive, una guia paga la carga en cada seccion");
});

test("think: false solo se manda a los modelos que razonan", async () => {
  respuestaDelModelo = { message: { content: "Una seccion con suficiente largo para pasar el minimo." } };

  await redactar();
  assert.equal(ultimoPedido.cuerpo.think, false);

  await redactar(noRazona);
  // Hay builds de Ollama que responden 400 si se les manda el campo.
  assert.ok(!("think" in ultimoPedido.cuerpo));
});

test("redactar una guia nunca lleva herramientas, con bucle o sin el", async () => {
  respuestaDelModelo = { message: { content: "Una seccion con suficiente largo para pasar el minimo." } };

  await redactar();
  assert.ok(!("tools" in ultimoPedido.cuerpo), "en una guia el material lo elige el codigo");
  await redactar(sinBucle);
  assert.ok(!("tools" in ultimoPedido.cuerpo));
});

test("el bucle viene prendido donde el perfil lo aguanta, y la bandera lo apaga", () => {
  // Al reves de como estaba: la bandera dejo de prender un canal que nadie
  // llamaba y paso a apagar el camino del ayudante.
  assert.equal(agente.HERRAMIENTAS, true);
  assert.equal(sinBucle.HERRAMIENTAS, false);
});

test("un perfil que no emite tool_calls no entra al bucle ni con la bandera", () => {
  // llama3.1 sobre Ollama 0.21.2 devolvia el JSON como texto y hasta `<nil>`.
  assert.equal(noRazona.PERFIL.herramientas, false);
  assert.equal(noRazona.HERRAMIENTAS, false);
  assert.equal(desconocido.HERRAMIENTAS, false, "el perfil generico es conservador a proposito");
});

/* ───────── El razonamiento ───────── */

test("el razonamiento que viene en su propio campo no se usa", async () => {
  respuestaDelModelo = {
    message: {
      thinking: "A ver, el estudiante pregunta por la unidad IV, deberia revisar...",
      content: "La unidad IV entra en la prueba, segun el calendario del ramo.",
    },
  };
  const texto = await redactar();
  assert.equal(texto, "La unidad IV entra en la prueba, segun el calendario del ramo.");
  assert.doesNotMatch(texto, /A ver/);
});

test("el razonamiento que se cuela dentro del contenido se saca", async () => {
  respuestaDelModelo = {
    message: {
      content: "<think>Primero reviso el anuncio (anuncio:131609) y despues redacto.</think>\nLa unidad IV entra en la prueba del viernes.",
    },
  };
  const texto = await redactar();
  assert.equal(texto, "La unidad IV entra en la prueba del viernes.");
  assert.doesNotMatch(texto, /Primero reviso/);
});

test("un bloque de razonamiento sin cerrar no se publica a medias", async () => {
  // Pasa cuando num_predict se agota en medio del pensamiento.
  respuestaDelModelo = { message: { content: "<think>Voy a revisar el calendario y despues" } };
  await assert.rejects(redactar(), error => {
    // El remedio es otro que el de una respuesta vacia: hay que subir los
    // tokens o apagarle el razonamiento, no reintentar.
    assert.match(error.message, /razonando/i);
    return true;
  });
});

test("sinRazonamiento aguanta las etiquetas de los distintos modelos", () => {
  const { sinRazonamiento } = agente;
  assert.equal(sinRazonamiento("<thinking>bla</thinking>Hola."), "Hola.");
  assert.equal(sinRazonamiento("<reasoning>bla</reasoning>\n\nHola."), "Hola.");
  assert.equal(sinRazonamiento("<THINK>bla</THINK>Hola."), "Hola.");
  // Cierre huerfano: el bloque se abrio antes del primer token que llego.
  assert.equal(sinRazonamiento("bla bla</think>Hola."), "Hola.");
  // Y un texto sin razonamiento queda intacto.
  assert.equal(sinRazonamiento("Hola, esto no tiene razonamiento."), "Hola, esto no tiene razonamiento.");
  assert.equal(sinRazonamiento(null), "");
});

test("el modelo que responde vacio y el que se gasto pensando dan mensajes distintos", async () => {
  respuestaDelModelo = { message: { content: "" } };
  await assert.rejects(redactar(), /respondio vacio/);

  respuestaDelModelo = { message: { content: "", thinking: "pensando y pensando" } };
  await assert.rejects(redactar(), /razonando/i);
});

/* ───────── Los errores ───────── */

test("un 404 dice como bajar el modelo, con el nombre configurado", async () => {
  estadoDeChat = 404;
  await assert.rejects(redactar(), error => {
    assert.equal(error.estado, 503);
    assert.match(error.message, /ollama pull qwen3\.5:4b-q4_K_M/);
    return true;
  });
  estadoDeChat = 200;
});

test("cualquier otro estado de Ollama es un 502", async () => {
  estadoDeChat = 500;
  await assert.rejects(redactar(), error => {
    assert.equal(error.estado, 502);
    return true;
  });
  estadoDeChat = 200;
});

test("Ollama apagado es un 503 que nombra la direccion", async () => {
  await assert.rejects(redactar(apagado), error => {
    assert.equal(error.estado, 503);
    assert.match(error.message, /No se pudo hablar con Ollama/);
    assert.ok(error.message.includes(baseMuerta));
    return true;
  });
});

/* ───────── Estado del modelo ───────── */

test("el modelo bajado con la cuantizacion en el tag cuenta como disponible", async () => {
  instalados = ["qwen3.5:4b-q4_K_M", "llama3.1:latest"];

  const exacto = await agente.estadoDelModelo();
  assert.equal(exacto.vivo, true);
  assert.equal(exacto.disponible, true);
  assert.equal(exacto.mensaje, null);

  // El caso que mandaba al estudiante a los extractos literales sin necesidad.
  const parcial = await sinCuantizacion.estadoDelModelo();
  assert.equal(parcial.disponible, true, "qwen3.5:4b configurado contra qwen3.5:4b-q4_K_M bajado");
  assert.equal(parcial.modelo, "qwen3.5:4b");
});

test("si de verdad falta el modelo, lo dice con el comando para bajarlo", async () => {
  instalados = ["llama3.1:latest"];
  const estado = await agente.estadoDelModelo();
  assert.equal(estado.vivo, true);
  assert.equal(estado.disponible, false);
  assert.match(estado.mensaje, /ollama pull qwen3\.5:4b-q4_K_M/);
});

test("si hay otro de la misma familia bajado, el mensaje lo nombra", async () => {
  // El error de dedo tipico: tener el 9b y haber configurado el 4b.
  instalados = ["qwen3.5:9b-q4_K_M"];
  const estado = await agente.estadoDelModelo();
  assert.equal(estado.disponible, false);
  assert.match(estado.mensaje, /qwen3\.5:9b-q4_K_M/);
});

test("el estado no filtra la lista de modelos que tiene la maquina", async () => {
  instalados = ["qwen3.5:4b-q4_K_M", "un-modelo-privado:latest"];
  const estado = await agente.estadoDelModelo();
  assert.ok(!("instalados" in estado));
  assert.ok(!JSON.stringify(estado).includes("un-modelo-privado"));
});

test("Ollama apagado no lanza: devuelve vivo:false para que la pantalla lo diga", async () => {
  const estado = await apagado.estadoDelModelo();
  assert.equal(estado.vivo, false);
  assert.ok(estado.mensaje.includes(baseMuerta));
});

/* ───────── El canal de herramientas ───────── */

test("con la bandera apagada, pedir herramientas falla en vez de llamar al modelo", async () => {
  await assert.rejects(
    sinBucle.preguntarConHerramientas([{ role: "user", content: "hola" }], { tools: [{ name: "x" }] }),
    error => {
      assert.equal(error.estado, 409);
      assert.match(error.message, /PLATAFORMA_TOOLS/);
      return true;
    },
  );
});

test("con la bandera prendida, las herramientas van en el cuerpo y las tool_calls vuelven", async () => {
  assert.equal(agente.HERRAMIENTAS, true);
  respuestaDelModelo = {
    message: {
      content: "",
      tool_calls: [{ function: { name: "canvas_study_sources", arguments: { course_id: 1 } } }],
    },
  };

  const tools = [{ type: "function", function: { name: "canvas_study_sources" } }];
  const salida = await agente.preguntarConHerramientas(
    [{ role: "user", content: "hola" }],
    { tools },
  );

  assert.deepEqual(ultimoPedido.cuerpo.tools, tools);
  assert.equal(salida.herramientas.length, 1);
  assert.equal(salida.herramientas[0].function.name, "canvas_study_sources");
});

/* ───────── armarBloques y limpiarTema ───────── */

const fuente = (cita, tipo, texto) => ({ cita, tipo, titulo: `titulo de ${cita}`, pasajes: [texto] });

test("los anuncios y las tareas van primero, aunque lleguen al final", () => {
  const bloques = agente.armarBloques([
    fuente("archivo:1", "archivo", "teoria de automatas"),
    fuente("anuncio:2", "anuncio", "la prueba 1 es el 12"),
    fuente("tarea:3", "tarea", "entrega el viernes"),
  ]);

  assert.match(bloques[0], /anuncio:2/);
  assert.match(bloques[1], /tarea:3/);
  assert.match(bloques[2], /archivo:1/);
});

test("una fuente larga no se come el presupuesto entero", () => {
  const largo = "x".repeat(10_000);
  const bloques = agente.armarBloques(
    [fuente("archivo:1", "archivo", largo), fuente("anuncio:2", "anuncio", "la prueba 1 es el 12")],
    { presupuesto: 3000, tope: 500 },
  );

  // El anuncio entra igual, que es el punto del tope por fuente.
  assert.ok(bloques.some(b => b.includes("anuncio:2")));
  assert.ok(bloques.every(b => b.length < 700));
});

test("el indice de un libro no desplaza al contenido", () => {
  /*
   * Desde que los adjuntos se extraen, una fuente puede ser un libro entero y
   * su primer pasaje es el indice. Como el tope recorta por el principio, ese
   * indice se comia el cupo y la seccion salia enumerando titulos.
   */
  const indice = [
    "2.2.4.",
    "Extension a cadenas de la funcion de transicion . . . . . . . . . . . . . . 41",
    "2.2.5.",
    "El lenguaje de un AFD . . . . . . . . . . . . . . . . . . 43",
    "2.2.6.",
    "Ejercicios de la Seccion 2.2 . . . . . . . . . . . . . . . 45",
  ].join("\n");
  const materia = "Un AFD acepta una cadena w si delta(q0, w) pertenece a F, segun el apunte.";

  const bloques = agente.armarBloques([
    { cita: "archivo:1", tipo: "archivo", titulo: "Libro", pasajes: [indice, materia] },
  ]);

  assert.ok(bloques[0].includes("Un AFD acepta"));
  assert.doesNotMatch(bloques[0], /\. \. \. \./);
});

/*
 * El indice de prueba tiene la forma que deja el extractor de verdad: el titulo
 * con puntos conductores en una linea y el numero de pagina en la siguiente. Y
 * tiene que pasar de cinco lineas, porque debajo de eso `esIndice` ni mira el
 * contenido. Las primeras versiones de estas dos pruebas usaban tres lineas y
 * por eso pasaban sin llegar nunca a la regla que decian probar.
 */
const INDICE_LARGO = [
  "Capitulo 1 . . . . . . . . . .",
  "3",
  "Capitulo 2 . . . . . . . . . .",
  "9",
  "Capitulo 3 . . . . . . . . . .",
  "17",
  "Capitulo 4 . . . . . . . . . .",
  "25",
].join("\n");

test("si todo lo que vino es indice, se usa igual", () => {
  // Desaparecer la fuente seria peor: nadie sabria por que falta.
  assert.ok(agente.esIndice(INDICE_LARGO), "el caso tiene que entrar al respaldo de verdad");

  const bloques = agente.armarBloques([
    { cita: "archivo:1", tipo: "archivo", titulo: "Solo indice", pasajes: [INDICE_LARGO] },
  ]);
  assert.equal(bloques.length, 1);
  assert.ok(bloques[0].includes("Capitulo 1"));
});

test("esIndice no confunde prosa con un indice", () => {
  // Puntos suspensivos, numeracion de ejercicios y formulas: nada de eso es un
  // indice, y todo eso aparece en los apuntes de un ramo de matematicas.
  const prosa = [
    "Y entonces... bueno... eso fue todo lo que alcanzamos a ver en clases.",
    "Ejercicio 2.2.8. Sea A un AFD y a un simbolo de entrada particular de A.",
    "Demuestre por induccion sobre la longitud de la entrada que para toda w",
    "se cumple que delta(q, w) = q para todos los estados q del automata.",
    "El resultado vale tambien para los automatas no deterministas.",
    "Queda propuesto como ejercicio para la prueba del viernes.",
  ].join("\n");
  assert.equal(prosa.split("\n").length, 6, "tiene que superar el minimo de lineas");
  assert.ok(!agente.esIndice(prosa));
});

test("un pasaje corto nunca se descarta como indice", () => {
  // Debajo de cinco lineas no hay con que decidir, y descartar material de
  // verdad es peor que dejar pasar un indice de tres lineas.
  assert.ok(!agente.esIndice("Capitulo 1 . . . . 3\nCapitulo 2 . . . . 9"));
});

test("una fuente sin texto no genera bloque", () => {
  const bloques = agente.armarBloques([
    { cita: "archivo:1", tipo: "archivo", titulo: "vacio", pasajes: [] },
    fuente("anuncio:2", "anuncio", "la prueba 1 es el 12"),
  ]);
  assert.equal(bloques.length, 1);
  assert.match(bloques[0], /anuncio:2/);
});

test("limpiarTema deja los terminos que buscan algo", () => {
  assert.equal(agente.limpiarTema("que entra en la prueba 1"), "prueba 1");
  assert.equal(agente.limpiarTema("¿Cuándo es la Prueba 2?"), "prueba 2");
  // Si no queda nada, es mejor buscar de mas que no buscar.
  assert.equal(agente.limpiarTema("que es"), "que es");
});

/* ───────── El bucle del ayudante ───────── */

/*
 * Un vault de mentira, en memoria, con tres documentos que se parecen a los de
 * verdad: un anuncio corto que responde una cosa, la programacion del ramo que
 * responde otra, y un libro largo que no responde ninguna de las dos. Es el caso
 * que destapo el defecto: la pregunta tenia tres partes y la busqueda del codigo
 * solo alcanzaba a una.
 */
const DOCUMENTOS = [
  {
    cita: "anuncio:11",
    tipo: "anuncio",
    titulo: "Contenidos de la prueba 2",
    texto: "La prueba 2 evalua derivadas parciales, regla de la cadena y el criterio del hessiano.",
  },
  {
    cita: "archivo:22",
    tipo: "archivo",
    titulo: "Programacion del curso 2026-2",
    texto: "Unidad I limites. Unidad II derivadas. La prueba 1 cubrio las unidades I y II.",
  },
  {
    cita: "archivo:33",
    tipo: "archivo",
    titulo: "Libro de calculo en varias variables",
    texto: "Capitulo de integrales multiples y coordenadas polares.",
  },
  {
    cita: "curso:1",
    tipo: "curso",
    titulo: "Calculo en varias variables, vista general",
    texto: "Ramo de calculo. Se evalua con prueba 1, prueba 2 y un examen.",
  },
  {
    cita: "archivo:55",
    tipo: "archivo",
    titulo: "Calendario de evaluaciones 2026-2",
    texto: "SEMANA 07: extremos sin restriccion, hessiano. SEMANA 14: multiplicadores de Lagrange.",
  },
];

/** Lo que se le pidio al MCP, en orden. */
let busquedasDelMcp = [];
/** Si el MCP tiene que caerse, y a la cuantas llamadas. */
let mcpSeCaeEnLaLlamada = 0;

function vaultDeMentira(args) {
  const terminos = String(args.tema || "")
    .toLowerCase()
    .split(/\s+/)
    .filter(t => t.length >= 3);
  const calza = d =>
    !terminos.length || terminos.some(t => `${d.titulo} ${d.texto}`.toLowerCase().includes(t));
  const delTipo = d => !args.tipos?.length || args.tipos.includes(d.tipo);

  /* Pedir por file_ids es pedir ESOS documentos, y el tema no entra en la
   * cuenta: es como se comporta el MCP de verdad, y es lo que usa el cupo de la
   * programacion. Sin esto, una llamada por id devolvia el ramo completo. */
  const pedidos = Array.isArray(args.file_ids) && args.file_ids.length
    ? new Set(args.file_ids.map(Number))
    : null;
  const numeroDe = d => Number(String(d.cita).split(":")[1]);

  const elegidas = pedidos
    ? DOCUMENTOS.filter(d => pedidos.has(numeroDe(d)))
    : DOCUMENTOS.filter(d => delTipo(d) && calza(d));
  return {
    fuentes: elegidas.map(d => ({ ...d, pasajes: [d.texto] })),
    excluidas: DOCUMENTOS.filter(d => !elegidas.includes(d)).map(d => ({
      cita: d.cita,
      titulo: d.titulo,
      motivo: "no menciona el tema",
    })),
  };
}

const usuarioDeMentira = {
  id: "prueba",
  handler: async pedido => {
    if (pedido.method === "tools/list") return { result: { tools: [] } };
    busquedasDelMcp.push(pedido.params.arguments);
    if (mcpSeCaeEnLaLlamada && busquedasDelMcp.length === mcpSeCaeEnLaLlamada) {
      return { error: { message: "el vault se cayo a proposito" } };
    }
    return {
      jsonrpc: "2.0",
      id: pedido.id,
      result: { structuredContent: vaultDeMentira(pedido.params.arguments) },
    };
  },
};

/**
 * Deja el Ollama de mentira y el MCP de mentira limpios antes de cada caso.
 *
 * Lo que quede despues de la cola contesta COMPLETA, que es como la critica dice
 * "no falta nada": asi un caso que no habla de la critica no se encuentra con una
 * reescritura que no pidio. El que si la prueba, pone su propia respuesta.
 */
function alinear(...cola) {
  pedidosAlModelo = [];
  busquedasDelMcp = [];
  mcpSeCaeEnLaLlamada = 0;
  colaDelModelo = [...cola];
  respuestaDelModelo = { message: { content: "COMPLETA" } };
}

/** Un turno del modelo pidiendo una busqueda como se debe, con tool_calls. */
const pide = (tema, extra = {}) => ({
  message: {
    content: "",
    tool_calls: [{ function: { name: "canvas_study_sources", arguments: { tema, ...extra } } }],
  },
});

const LISTO = { message: { content: "LISTO" } };
const contesta = texto => ({ message: { content: texto } });

/**
 * El material que vio el turno que REDACTA.
 *
 * Ya no es el ultimo pedido: despues de redactar viene la critica, que tambien
 * manda el material y ademas la respuesta escrita. Se busca el ultimo turno que
 * trae material y no trae una respuesta para criticar.
 */
const materialDeLaRespuesta = () => {
  for (let i = pedidosAlModelo.length - 1; i >= 0; i--) {
    const mensajes = pedidosAlModelo[i].cuerpo.messages;
    const ultimo = String(mensajes[mensajes.length - 1].content || "");
    if (ultimo.startsWith("MATERIAL:") && !/RESPUESTA QUE SE ESCRIBIO|ESTO YA SE ESCRIBIO/.test(ultimo)) {
      return ultimo;
    }
  }
  throw new Error("ningun turno recibio material");
};

const preguntar = (modulo, pregunta, historial = []) =>
  modulo.responder(usuarioDeMentira, { course_id: 31_151, pregunta, historial });

test("el modelo pide una busqueda y lo que trae llega a la redaccion", async () => {
  alinear(
    pide("integrales multiples polares"),
    LISTO,
    contesta("La prueba 2 evalua derivadas parciales (anuncio:11)."),
  );

  const salida = await preguntar(agente, "que entra en la prueba 2");

  const pedida = busquedasDelMcp.find(b => /integrales/.test(b.tema || ""));
  assert.ok(pedida, "la busqueda que decidio el modelo tiene que haberse ejecutado");
  // El libro solo aparece si esa busqueda corrio: la del codigo no lo traia.
  assert.match(materialDeLaRespuesta(), /archivo:33/);
  assert.ok(
    salida.pasos.some(p => p.paso === "busqueda" && /integrales/.test(p.tema)),
    "el rastro tiene que decir que se busco eso",
  );
});

test("el ramo lo pone el codigo: si el modelo pide otro, se ignora", async () => {
  alinear(pide("integrales", { course_id: 99_999 }), LISTO, contesta("Una respuesta cualquiera."));

  await preguntar(agente, "que entra en la prueba 2");

  assert.ok(busquedasDelMcp.length >= 3, "tienen que haberse hecho varias busquedas");
  for (const busqueda of busquedasDelMcp) {
    assert.equal(busqueda.course_id, 31_151, "preguntar por un ramo no puede leer otro");
  }
});

test("el presupuesto de caracteres tampoco lo elige el modelo", async () => {
  alinear(pide("integrales", { max_chars: 5_000_000 }), LISTO, contesta("Una respuesta cualquiera."));

  await preguntar(agente, "que entra en la prueba 2");

  const pedida = busquedasDelMcp.find(b => /integrales/.test(b.tema || ""));
  assert.equal(pedida.max_chars, agente.PERFIL.buscarGeneral);
});

test("si el modelo dice LISTO, no se gasta ninguna busqueda de mas", async () => {
  alinear(LISTO, contesta("Lo que entra esta en el anuncio (anuncio:11)."));

  const salida = await preguntar(agente, "que entra en la prueba 2");

  // Las dos por termino y el cupo de la programacion: las tres son del codigo.
  assert.equal(busquedasDelMcp.length, 3);
  assert.ok(!salida.pasos.some(p => p.paso === "busqueda"), "ninguna la pidio el modelo");
  assert.ok(salida.pasos.some(p => p.paso === "plan" && /ya tenia/.test(p.nota || "")));
});

test("el JSON suelto en el contenido se rescata y se ejecuta igual", async () => {
  // El hallazgo de llama3.1: el modelo escribe la herramienta como texto.
  alinear(
    contesta('Voy a buscar esto:\n```json\n{"name":"canvas_study_sources","arguments":{"tema":"integrales multiples"}}\n```'),
    LISTO,
    contesta("Una respuesta cualquiera."),
  );

  await preguntar(agente, "que entra en la prueba 2");

  assert.ok(
    busquedasDelMcp.some(b => /integrales/.test(b.tema || "")),
    "un tool_call escrito como texto sigue siendo una busqueda que el modelo decidio",
  );
});

test("la misma busqueda no se hace dos veces", async () => {
  alinear(pide("integrales multiples"), pide("integrales multiples"), contesta("Una respuesta cualquiera."));

  await preguntar(agente, "que entra en la prueba 2");

  const repetidas = busquedasDelMcp.filter(b => /integrales/.test(b.tema || ""));
  assert.equal(repetidas.length, 1);
});

test("una ronda sin ninguna busqueda valida corta el bucle", async () => {
  // Un pedido sin tema no se puede ejecutar: llamar al MCP con el tema vacio
  // traeria el ramo completo.
  alinear(pide(""), contesta("Una respuesta cualquiera."));

  await preguntar(agente, "que entra en la prueba 2");

  // Las del codigo y ninguna del bucle, y aun asi se respondio.
  assert.equal(busquedasDelMcp.length, 3);
  assert.equal(pedidosAlModelo.length, 3, "plan, redaccion y critica");
});

test("el bucle no se pasa del techo de busquedas del perfil", async () => {
  // Siempre tres mas que el techo del perfil, aunque el techo cambie.
  const muchas = {
    message: {
      content: "",
      tool_calls: Array.from({ length: agente.PERFIL.busquedas + 3 }, (_, i) => ({
        function: { name: "canvas_study_sources", arguments: { tema: `tema numero ${i} polares` } },
      })),
    },
  };
  alinear(muchas, contesta("Una respuesta cualquiera."));

  await preguntar(agente, "que entra en la prueba 2");

  const delBucle = busquedasDelMcp.filter(b => /tema numero/.test(b.tema || ""));
  assert.equal(delBucle.length, agente.PERFIL.busquedas);
});

test("si una busqueda del modelo falla, se responde con lo que ya habia", async () => {
  alinear(pide("integrales multiples"), LISTO, contesta("Respuesta con lo que si se pudo leer."));
  mcpSeCaeEnLaLlamada = 4; // las tres primeras son del codigo, cupo incluido

  const salida = await preguntar(agente, "que entra en la prueba 2");

  assert.match(salida.respuesta, /lo que si se pudo leer/);
  assert.ok(
    salida.pasos.some(p => p.paso === "busqueda" && /no se pudo/.test(p.nota || "")),
    "el rastro tiene que decir que esa busqueda se cayo",
  );
});

test("una cita que el modelo se invento no sale en la respuesta", async () => {
  alinear(LISTO, contesta("Entran derivadas parciales (anuncio:11) y tambien integrales (anuncio:99)."));

  const salida = await preguntar(agente, "que entra en la prueba 2");

  assert.match(salida.respuesta, /\(anuncio:11\)/);
  assert.doesNotMatch(salida.respuesta, /anuncio:99/);
});

test("al redactar no se le mandan herramientas: ese turno es para escribir", async () => {
  alinear(LISTO, contesta("Una respuesta cualquiera."));

  await preguntar(agente, "que entra en la prueba 2");

  const [plan, redaccion] = pedidosAlModelo;
  assert.ok(plan.cuerpo.tools, "el turno que decide si lleva herramientas");
  assert.equal(plan.cuerpo.think, true, "y piensa: su salida no es prosa");
  assert.ok(!redaccion.cuerpo.tools, "el turno que redacta, no");
  assert.equal(redaccion.cuerpo.think, false, "y no piensa: se gastaria el presupuesto");
});

test("las busquedas que no encontraron nada se le dicen al que redacta", async () => {
  alinear(pide("termodinamica cuantica relativista"), LISTO, contesta("Una respuesta cualquiera."));

  await preguntar(agente, "que entra en la prueba 2");

  assert.match(materialDeLaRespuesta(), /BUSQUEDAS QUE NO ENCONTRARON NADA/);
  assert.match(materialDeLaRespuesta(), /termodinamica/);
});

test("con PLATAFORMA_TOOLS=0 el ayudante vuelve al camino de antes", async () => {
  alinear(contesta("La respuesta de siempre, con una sola llamada."));

  const salida = await preguntar(sinBucle, "que entro en la prueba 1 y 2, ve la programacion");

  assert.equal(pedidosAlModelo.length, 1, "una sola llamada al modelo: no hay bucle");
  assert.equal(busquedasDelMcp.length, 3, "las del codigo: dos por termino y el cupo");
  assert.ok(!salida.pasos.some(p => p.paso === "plan"));
  assert.match(salida.respuesta, /una sola llamada/);
});

test("el rastro de lo que hizo vuelve en la respuesta, para poder mirarlo", async () => {
  alinear(pide("integrales multiples polares"), LISTO, contesta("Una respuesta cualquiera."));

  const salida = await preguntar(agente, "que entra en la prueba 2");

  assert.equal(salida.pasos[0].paso, "codigo");
  assert.ok(salida.pasos.some(p => p.paso === "plan"));
  assert.ok(salida.pasos.some(p => p.paso === "busqueda" && p.fuentes > 0));
});

/* ───────── Las piezas del bucle, por separado ───────── */

test("salvarPedidos entiende las tres formas en que llega una busqueda", () => {
  const { salvarPedidos } = agente;

  // Un tool_call como se debe.
  assert.deepEqual(
    salvarPedidos({ tool_calls: [{ function: { name: "canvas_study_sources", arguments: { tema: "prueba 1" } } }] }),
    [{ tema: "prueba 1" }],
  );

  // Los argumentos como string, que tambien pasa.
  assert.deepEqual(
    salvarPedidos({ tool_calls: [{ function: { name: "canvas_study_sources", arguments: '{"tema":"prueba 1"}' } }] }),
    [{ tema: "prueba 1" }],
  );

  // JSON suelto en el contenido, en sus tres formas.
  assert.deepEqual(salvarPedidos({ content: '{"tema":"prueba 1"}' }), [{ tema: "prueba 1" }]);
  assert.deepEqual(
    salvarPedidos({ content: 'uso la herramienta {"name":"canvas_study_sources","arguments":{"tema":"prueba 1"}}' }),
    [{ tema: "prueba 1" }],
  );
  assert.deepEqual(
    salvarPedidos({ content: '{"buscar":[{"tema":"prueba 1"},{"tema":"programa"}]}' }),
    [{ tema: "prueba 1" }, { tema: "programa" }],
  );
});

test("salvarPedidos no convierte una respuesta en una busqueda", () => {
  const { salvarPedidos } = agente;
  assert.deepEqual(salvarPedidos({ content: "LISTO" }), []);
  assert.deepEqual(salvarPedidos({ content: "listo, con lo que tengo alcanza" }), []);
  assert.deepEqual(salvarPedidos({ content: "" }), []);
  assert.deepEqual(salvarPedidos({ content: "La prueba 2 entra el viernes." }), []);
});

test("salvarPedidos rechaza otra herramienta del MCP, no una mal escrita", () => {
  const { salvarPedidos } = agente;

  // Pedir sincronizar son minutos de red que nadie pidio: eso no es un error de
  // tipeo, es otra cosa.
  assert.deepEqual(
    salvarPedidos({ tool_calls: [{ function: { name: "canvas_sync_course", arguments: { tema: "x" } } }] }),
    [],
  );
  // En cambio el nombre mal escrito sigue siendo una busqueda: hay una sola.
  assert.deepEqual(
    salvarPedidos({ tool_calls: [{ function: { name: "buscar_material", arguments: { tema: "prueba 1" } } }] }),
    [{ tema: "prueba 1" }],
  );
});

test("normalizarBusqueda es el limite de lo que el modelo puede pedir", () => {
  const { normalizarBusqueda } = agente;

  const args = normalizarBusqueda(
    { tema: "cual es la programacion del ramo", tipos: ["anuncio", "inventado"], file_ids: [22, "no", 0, -3], course_id: 999 },
    { course_id: 31_151, maxChars: 1234 },
  );
  assert.equal(args.course_id, 31_151);
  assert.equal(args.max_chars, 1234);
  assert.deepEqual(args.tipos, ["anuncio"], "un tipo que no existe se cae");
  assert.deepEqual(args.file_ids, [22], "lo que no es un id se cae");
  // El tema se limpia igual que el de la pregunta: sin eso, "cual" y "del"
  // calzan con todos los documentos del ramo.
  assert.equal(args.tema, "programacion ramo");

  // Sin tema y sin ids no hay busqueda: llamar asi traeria el ramo completo.
  assert.equal(normalizarBusqueda({ tema: "   " }, { course_id: 1 }), null);
  assert.equal(normalizarBusqueda(null, { course_id: 1 }), null);
  // Con solo un adjunto puntual, si: es leer ese documento.
  assert.deepEqual(normalizarBusqueda({ file_ids: [22] }, { course_id: 1 }).file_ids, [22]);
});

test("lo que el modelo ve de una busqueda es un asomo, no el texto entero", () => {
  const largo = "x".repeat(900);
  const resumen = agente.resumirFuentes([
    { cita: "archivo:22", titulo: "Programacion del curso", pasajes: [largo] },
  ]);

  assert.match(resumen, /archivo:22 — Programacion del curso/);
  assert.match(resumen, /900 caracteres/);
  assert.ok(resumen.length < 300, "si le devolviera el texto completo, tres rondas llenan la ventana");
});

test("el catalogo nombra lo que existe y deja fuera lo que ya se leyo", () => {
  const catalogo = new Map([
    ["anuncio:11", { cita: "anuncio:11", titulo: "Contenidos de la prueba 2" }],
    ["archivo:22", { cita: "archivo:22", titulo: "Programacion del curso" }],
  ]);

  const lineas = agente.lineasDeCatalogo(catalogo, { leidas: new Set(["anuncio:11"]) });
  assert.deepEqual(lineas, ["[archivo:22 — Programacion del curso]"]);
});

test("soloCitasReales borra la clave inventada y deja la frase legible", () => {
  const { soloCitasReales } = agente;

  assert.equal(
    soloCitasReales("Entran derivadas (anuncio:11) y tambien integrales (anuncio:99).", ["anuncio:11"]),
    "Entran derivadas (anuncio:11) y tambien integrales.",
  );
  // Si de quitar citas no queda nada, vale mas el texto crudo que un vacio.
  assert.equal(soloCitasReales("(anuncio:99)", []), "(anuncio:99)");
});

test("varias claves en un mismo parentesis tambien se revisan", () => {
  const { soloCitasReales } = agente;

  // El caso de verdad: el modelo junto las dos y le puso el prefijo de otro
  // tipo. Los numeros existian; `anuncio:1217668` no.
  assert.equal(
    soloCitasReales(
      "La semana 01 es el espacio 3D (anuncio:1217668, anuncio:1347012).",
      ["archivo:1217668", "archivo:1347012"],
    ),
    "La semana 01 es el espacio 3D.",
  );
  // Y si en la lista hay una buena, se queda sola.
  assert.equal(
    soloCitasReales("Entra el hessiano (archivo:1347012, anuncio:1347012).", ["archivo:1347012"]),
    "Entra el hessiano (archivo:1347012).",
  );
  // Un parentesis que no es una cita no se toca.
  const normal = "Conviene repasar la unidad 2 (ver los apuntes) antes de la prueba.";
  assert.equal(soloCitasReales(normal, []), normal);
});

test("un numero suelto entre parentesis no pasa por cita", () => {
  const { soloCitasReales } = agente;

  // El modelo le saca el prefijo a la clave y deja el id pelado, que no se
  // puede comprobar contra nada.
  assert.equal(
    soloCitasReales("La semana 07 es el hessiano (1347012).", ["archivo:1347012"]),
    "La semana 07 es el hessiano.",
  );
  // Un numero corto entre parentesis es parte del texto y no se toca.
  const texto = "El control 2 es individual (15%) y entra el 2026 (2026).";
  assert.equal(soloCitasReales(texto, []), texto);
});

test("la cita se queda en la clave y no arrastra el titulo del documento", () => {
  const { soloCitasReales } = agente;

  // Pasa de verdad: el material viene rotulado "[clave — titulo]" y el modelo
  // copia el rotulo completo adentro del parentesis.
  assert.equal(
    soloCitasReales(
      "La semana 01 es el espacio 3D (archivo:1217668 — 1217668 - Programacion_CVV 2° SEM 2026.docx).",
      ["archivo:1217668"],
    ),
    "La semana 01 es el espacio 3D (archivo:1217668).",
  );
  // Y si la clave con titulo era inventada, se va igual que antes.
  assert.equal(
    soloCitasReales("Entra el hessiano (anuncio:1217668 — un titulo cualquiera).", ["archivo:1217668"]),
    "Entra el hessiano.",
  );
});

test("el recorte por fuente no se come el pasaje que contesta", () => {
  const { recortarAlTope } = agente;

  // El caso real, en chico: un calendario donde lo preguntado esta en la mitad
  // y la palabra "semana" aparece en el primer renglon.
  const calendario = [
    "PROGRAMACION. Semana lectiva y contenidos.",
    "SEMANA 01: el espacio 3D.".padEnd(300, " "),
    "SEMANA 04: regla de la cadena.".padEnd(300, " "),
    "SEMANA 07: extremos sin restriccion, Hessiano.",
    "SEMANA 09: integrales.".padEnd(300, " "),
  ].join(" ");

  const corte = recortarAlTope(calendario, 400, ["semana", "hessiano"]);
  assert.match(corte, /Hessiano/, "la ventana tiene que moverse a donde esta lo buscado");
  assert.ok(corte.length <= 402, "y seguir respetando el tope");
  assert.match(corte, /^…/, "se ve que es un trozo del medio");

  // Sin terminos se conserva el principio, que es lo que se hacia siempre.
  assert.match(recortarAlTope(calendario, 400, []), /^PROGRAMACION/);
  // Un texto que cabe no se toca ni le aparecen puntos suspensivos.
  assert.equal(recortarAlTope("corto y al grano", 400, ["corto"]), "corto y al grano");
});

test("si lo buscado esta al principio, el recorte no se mueve", () => {
  const texto = `El hessiano se pasa en la semana 07. ${"relleno ".repeat(200)}`;
  const corte = agente.recortarAlTope(texto, 400, ["hessiano"]);
  assert.match(corte, /^El hessiano/);
});

test("el codigo le reserva un cupo a la programacion aunque la pregunta no la nombre", async () => {
  alinear(LISTO, contesta("El hessiano es en la semana 07 (archivo:55)."));

  const salida = await preguntar(agente, "que contenidos quedan para la prueba 2");

  const porId = busquedasDelMcp.find(b => Array.isArray(b.file_ids) && b.file_ids.includes(55));
  assert.ok(porId, "se pide por file_ids: el calendario no menciona las palabras de la pregunta");
  assert.ok(salida.pasos.some(p => /cupo para la programacion/.test(p.nota || "")));
  // Y llega a la redaccion, que es el punto: en produccion quedaba fuera.
  assert.match(materialDeLaRespuesta(), /archivo:55/);
});

test("una pregunta que no es de contenidos no gasta el cupo", async () => {
  alinear(LISTO, contesta("Una respuesta cualquiera."));

  await preguntar(agente, "con que software se hacen los graficos");

  assert.ok(
    !busquedasDelMcp.some(b => b.file_ids),
    "pedir el programa de un ramo solo tiene sentido si lo que se pregunta es de contenidos",
  );
});

test("si la critica encuentra un hueco, la respuesta se reescribe una vez", async () => {
  alinear(
    LISTO,
    contesta("Entran derivadas parciales (anuncio:11)."),
    contesta("Falta la fecha de la prueba, que esta en el material."),
    contesta("Entran derivadas parciales y la prueba es el viernes (anuncio:11)."),
  );

  const salida = await preguntar(agente, "que entra en la prueba 2 y cuando es");

  assert.match(salida.respuesta, /la prueba es el viernes/, "se entrega la reescritura");
  assert.ok(salida.pasos.some(p => p.paso === "critica" && p.falta === 1));
});

test("si la critica dice COMPLETA no se reescribe nada", async () => {
  alinear(LISTO, contesta("Entran derivadas parciales (anuncio:11)."), contesta("COMPLETA"));

  const salida = await preguntar(agente, "que entra en la prueba 2");

  assert.equal(salida.respuesta, "Entran derivadas parciales (anuncio:11).");
  assert.ok(salida.pasos.some(p => p.paso === "critica" && p.falta === 0));
  assert.equal(pedidosAlModelo.length, 3, "plan, redaccion y critica: sin reescritura");
});

test("una reescritura que sale mas corta no reemplaza a la primera", async () => {
  const buena = "Entran derivadas parciales, regla de la cadena y el criterio del hessiano (anuncio:11).";
  alinear(LISTO, contesta(buena), contesta("Falta decir cuando es la prueba."), contesta("No se."));

  const salida = await preguntar(agente, "que entra en la prueba 2 y cuando es");

  assert.equal(salida.respuesta, buena, "perder la respuesta buena es peor que quedarse corto");
  assert.ok(salida.pasos.some(p => /reescritura salio peor/.test(p.nota || "")));
});

test("la respuesta no cuenta el encargo de la reescritura", () => {
  const { soloCitasReales } = agente;

  // Visto en la primera corrida con critica: la respuesta cerraba contando que
  // algo faltaba, que es el acta de la revision y no la respuesta.
  const conActa = [
    "Despues de la semana 14 entra la SEMANA 15 (archivo:11).",
    "Lo que falta por responder es la mencion de las integrales dobles.",
  ].join("\n");
  assert.equal(
    soloCitasReales(conActa, ["archivo:11"]),
    "Despues de la semana 14 entra la SEMANA 15 (archivo:11).",
  );

  // Pero "falta" en medio de una respuesta puede ser la respuesta.
  const legitima = "Falta ver integrales dobles y coordenadas polares.\nLa prueba 3 es el 30/11.";
  assert.equal(soloCitasReales(legitima, []), legitima);

  // Y la frase de rendirse, pegada al final de una respuesta que si respondio,
  // contradice lo que el propio modelo acaba de escribir.
  assert.equal(
    soloCitasReales("La semana 15 son integrales dobles.\nEso no esta en tu material.", []),
    "La semana 15 son integrales dobles.",
  );
  // Si la respuesta ES esa frase, se queda: ahi es la respuesta correcta.
  assert.equal(soloCitasReales("Eso no esta en tu material.", []), "Eso no esta en tu material.");
});

test("faltantesDeLaCritica distingue un hueco de una critica de estilo", () => {
  const { faltantesDeLaCritica } = agente;

  assert.deepEqual(faltantesDeLaCritica("COMPLETA"), []);
  assert.deepEqual(faltantesDeLaCritica(""), []);
  assert.deepEqual(
    faltantesDeLaCritica("- Falta la fecha de la prueba 2.\n- Falta la sala."),
    ["Falta la fecha de la prueba 2.", "Falta la sala."],
  );
  // Cuatro como maximo: una lista larga es el modelo opinando, no un hueco.
  assert.equal(faltantesDeLaCritica(Array.from({ length: 9 }, (_, i) => `falta el dato numero ${i}`).join("\n")).length, 4);
});

test("la version vieja del mismo documento queda atras y rotulada", () => {
  // Los titulos son los de verdad del ramo de calculo: el mismo calendario, con
  // una re-programacion tres meses despues.
  const fuentes = [
    {
      cita: "archivo:1217668",
      tipo: "archivo",
      titulo: "1217668 - Programacion_Calculo en Varias variables 2° SEM 2026.docx",
      updated_at: "2026-08-11T22:39:31Z",
      pasajes: ["SEMANA 01: el espacio 3D."],
    },
    {
      cita: "archivo:1347012",
      tipo: "archivo",
      titulo: "1347012 - Re_programacion_CVV_ 2° SEM 2026.docx",
      updated_at: "2026-11-05T12:08:49Z",
      pasajes: ["SEMANA 01: el espacio 3D, con otras fechas."],
    },
    {
      cita: "archivo:1332014",
      tipo: "archivo",
      titulo: "1332014 - guia_conicas_cuadricas.pdf",
      updated_at: "2026-10-01T00:00:00Z",
      pasajes: ["Las cuadricas distinguidas."],
    },
  ];

  agente.marcarVersionesViejas(fuentes);
  assert.equal(fuentes[0].superada, "archivo:1347012");
  assert.equal(fuentes[1].superada, undefined, "la nueva no la supera nadie");
  assert.equal(fuentes[2].superada, undefined, "una guia no es una version de la programacion");

  // La vigente va primero, y el rotulo de la vieja dice que la reemplazaron.
  const bloques = agente.armarBloques(fuentes);
  assert.match(bloques[0], /archivo:1347012/);
  assert.match(bloques.find(b => /archivo:1217668/.test(b)), /reemplazado por archivo:1347012/);
});

test("sin fecha no se supone nada: las dos valen igual", () => {
  const fuentes = [
    { cita: "archivo:1", tipo: "archivo", titulo: "Programacion del curso", pasajes: ["a"] },
    { cita: "archivo:2", tipo: "archivo", titulo: "Programacion del curso", pasajes: ["b"] },
  ];
  agente.marcarVersionesViejas(fuentes);
  assert.ok(!fuentes.some(f => f.superada), "sin fecha no hay forma de saber cual es la vieja");
});

test("las frases de la revision que no estan en el documento se descartan", () => {
  const { fragmentosDeLaRevision } = agente;
  const documento = "SEMANA 07 21/09 - 25/09 | Extremos sin restriccion: Hessiano.\nSEMANA 08 | SEMANA DE PRUEBAS";

  // Copiada tal cual: pasa, aunque cambien los espacios.
  assert.deepEqual(
    fragmentosDeLaRevision("SEMANA 07   21/09 - 25/09 | Extremos sin restriccion: Hessiano.", documento),
    ["SEMANA 07   21/09 - 25/09 | Extremos sin restriccion: Hessiano."],
  );
  // "Mejorada" por el modelo: no esta en el documento, se va. Una frase
  // adornada no se distingue de una inventada.
  assert.deepEqual(fragmentosDeLaRevision("La semana 7 trata del Hessiano y sus aplicaciones.", documento), []);
  assert.deepEqual(fragmentosDeLaRevision("NADA", documento), []);
});

test("el rotulo del material no se publica tal cual en la respuesta", () => {
  const { soloCitasReales } = agente;

  // Pasa en produccion: el modelo pega el rotulo del bloque, en negrita y en
  // medio de la frase.
  assert.equal(
    soloCitasReales(
      "La programacion es esta: **[archivo:1217668 — 1217668 - Programacion_CVV.docx]** semana 01...",
      ["archivo:1217668"],
    ),
    "La programacion es esta: Programacion_CVV.docx (archivo:1217668) semana 01...",
  );
  // Si la clave del rotulo no es de este material, se va completo.
  assert.equal(
    soloCitasReales("Mira [anuncio:999 — un anuncio inventado] y nada mas.", ["archivo:1"]),
    "Mira y nada mas.",
  );
});

test("un seguimiento sin tema propio hereda el del turno anterior", () => {
  const { temaDeLaPregunta } = agente;
  const historial = [
    { role: "user", content: "cual es la programacion del curso" },
    { role: "assistant", content: "Esta en Re_programacion_CVV.docx." },
  ];

  // "pero escribelo aca" buscado literal traia trece fuentes al azar: "pero"
  // calza con cualquier documento del ramo.
  assert.equal(temaDeLaPregunta("pero escribelo aca", historial), "programacion curso");
  // Una pregunta con tema propio no hereda nada.
  assert.equal(temaDeLaPregunta("que entra en la prueba 2", historial), "prueba 2");
  // Y sin historial no hay de donde heredar: queda lo que haya.
  assert.equal(temaDeLaPregunta("pero escribelo aca", []), "pero escribelo aca");
});

test("las rutas del vault se quedan en el nombre del archivo", () => {
  const nota = "- `File` Programacion.docx -> [[Canvas/Segundo semestre 2026/30579-coord/Archivos/1217668 - Programacion.docx]]";
  const limpio = agente.sinRutasDeVault(nota);

  assert.doesNotMatch(limpio, /Canvas\/Segundo/);
  assert.match(limpio, /1217668 - Programacion\.docx/);
  assert.ok(limpio.length < nota.length - 40, "y de paso deja de comerse el presupuesto");
});

test("entre dos pedidas, la de la ronda mas tardia es la informada", () => {
  // En produccion: la primera busqueda trajo media asignatura y la tercera —la
  // que de verdad respondia— quedo afuera del presupuesto por llegar despues.
  const temprana = { ...fuente("archivo:1", "archivo", "a".repeat(1500)), pedida: true, ronda: 1 };
  const tardia = { ...fuente("archivo:2", "archivo", "b".repeat(1500)), pedida: true, ronda: 3 };

  const bloques = agente.armarBloques([temprana, tardia], { presupuesto: 1600, tope: 1500 });
  assert.equal(bloques.length, 1);
  assert.match(bloques[0], /archivo:2/);
});

test("una nota de modulo ya no desplaza al documento que si tiene texto", () => {
  // La nota de modulo es una lista de enlaces; el .docx es la materia.
  const bloques = agente.armarBloques(
    [
      fuente("modulo:83414", "modulo", "## Items - `File` Programacion.docx -> [[x]]"),
      fuente("archivo:1217668", "archivo", "SEMANA 07: extremos sin restriccion, hessiano."),
    ],
    { presupuesto: 120, tope: 90 },
  );

  assert.equal(bloques.length, 1);
  assert.match(bloques[0], /archivo:1217668/);
});

test("un documento pedido por su numero entra mas completo", () => {
  const largo = "SEMANA 07: hessiano. " + "x".repeat(4000);
  const sueltos = agente.armarBloques([fuente("archivo:1", "archivo", largo)], { tope: 1000 });
  const enfocado = agente.armarBloques(
    [{ ...fuente("archivo:1", "archivo", largo), enfocada: true }],
    { tope: 1000 },
  );

  assert.ok(enfocado[0].length > sueltos[0].length * 2, "pedir un documento es pedir ese documento");
});

test("lo que el modelo fue a buscar le gana a una nota de modulo", () => {
  // El caso de verdad: la programacion del ramo quedaba afuera del presupuesto
  // y adelante entraba una nota de modulo, que es una lista de nombres de
  // archivo. El modelo termino contestando con el nombre de un PDF.
  const bloques = agente.armarBloques(
    [
      fuente("modulo:83414", "modulo", "## Items - `File` Programacion_CVV.docx -> [[...]]"),
      { ...fuente("archivo:1217668", "archivo", "SEMANA 07: extremos sin restriccion, hessiano."), pedida: true },
    ],
    { presupuesto: 120, tope: 90 },
  );

  assert.equal(bloques.length, 1);
  assert.match(bloques[0], /archivo:1217668/);
});

test("un anuncio sigue yendo primero, incluso antes de lo que se pidio", () => {
  // Esa parte si esta medida: los anuncios son los que contestan fechas y
  // alcance, y por eso no los desplaza nada.
  const bloques = agente.armarBloques(
    [
      { ...fuente("archivo:1217668", "archivo", "SEMANA 07: hessiano."), pedida: true },
      fuente("anuncio:130396", "anuncio", "La prueba 1 se cambio de hora."),
    ],
    { presupuesto: 400, tope: 200 },
  );

  assert.match(bloques[0], /anuncio:130396/);
  assert.match(bloques[1], /archivo:1217668/);
});

test("entre dos fuentes del mismo tipo, primero la que el modelo fue a buscar", () => {
  const llegoSola = { ...fuente("archivo:1", "archivo", "a".repeat(1500)), titulo: "la que llego sola" };
  const laPidio = {
    ...fuente("archivo:2", "archivo", "b".repeat(1500)),
    titulo: "la que pidio el modelo",
    pedida: true,
  };
  // Presupuesto para una sola: la que entra tiene que ser la que se pidio.
  const bloques = agente.armarBloques([llegoSola, laPidio], { presupuesto: 1600, tope: 1500 });

  assert.equal(bloques.length, 1);
  assert.match(bloques[0], /archivo:2/);
});
