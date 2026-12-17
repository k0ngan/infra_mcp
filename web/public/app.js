/**
 * Frontend de la plataforma. JavaScript a mano, sin framework y sin paso de
 * compilacion: se abre el archivo y es lo que corre.
 *
 * Dos cosas que no viven aqui, a proposito:
 *
 *   - El token de sesion. Va en una cookie HttpOnly que este codigo no puede
 *     leer; el navegador la manda sola en cada peticion.
 *   - El usuario con el que se trabaja. Lo decide el servidor a partir de la
 *     sesion. Aca no hay forma de pedir el vault de otro.
 */

import { formatearRespuesta } from "./formato-chat.js";

const $ = s => document.querySelector(s);
const estado = { yo: null, modo: "entrar", primerUsuario: false, chats: new Map(), ramoAbierto: null };
let consultaPendientes = 0;

async function pedir(ruta, opciones) {
  const respuesta = await fetch(ruta, { credentials: "same-origin", ...opciones });
  const datos = await respuesta.json().catch(() => ({ error: respuesta.statusText }));

  if (!respuesta.ok) {
    // Un 401 estando adentro significa que la sesion se cayo (expiro, o alguien
    // reinicio el servidor). Mostrar "Inicia sesion" dentro del chat no ayuda a
    // nadie: hay que devolver a la pantalla de acceso y decir por que.
    if (respuesta.status === 401 && estado.yo && !ruta.startsWith("/api/sesion")) {
      estado.yo = null;
      sesionCaida();
      throw Object.assign(new Error("Tu sesion se cerro."), { estado: 401, manejado: true });
    }
    const error = Object.assign(new Error(datos.error || `Error ${respuesta.status}`), { datos });
    error.estado = respuesta.status;
    throw error;
  }
  return datos;
}

/** Vuelve al acceso explicando que paso, sin perder lo que la persona escribio. */
function sesionCaida() {
  limpiarChats();
  $("#app").hidden = true;
  $("#acceso").hidden = false;
  estado.modo = "entrar";
  pintarModoDeAcceso();
  nota(
    $("#aviso-acceso"),
    "Tu sesion se cerro.",
    " Puede haber vencido o el servidor se reinicio. Vuelve a entrar para continuar.",
  );
}

const enviar = (ruta, cuerpo) =>
  pedir(ruta, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(cuerpo || {}),
  });

/** Aviso de error que se calla si el fallo ya se resolvio en otra parte. */
function avisoDeError(elemento, titulo, error) {
  if (error?.manejado) return;
  nota(elemento, titulo, ` ${error.message}`, "mala");
}

/*
 * Lo mismo que dice la caja de aviso, dicho tambien en voz alta.
 *
 * Sincronizar un ramo y armar una guia son minutos, y el avance se pintaba en
 * la caja y nada mas: quien no la ve se quedaba mirando un boton apagado sin
 * saber si quedaban dos ramos o doce.
 *
 * Es UNA region, siempre en el DOM y nunca oculta. Poner `aria-live` en cada
 * caja de aviso no sirve: esas aparecen y desaparecen con [hidden], y una
 * region viva que entra y sale del arbol de accesibilidad no se anuncia de
 * forma fiable. Y se compara con lo anterior porque el avance se repregunta
 * cada tres segundos: sin eso, el mismo "4 de 12" se repetiria solo.
 */
let ultimoAnuncio = "";

function anunciar(texto) {
  const limpio = texto.trim();
  if (!limpio || limpio === ultimoAnuncio) return;
  ultimoAnuncio = limpio;
  $("#anuncio").textContent = limpio;
}

function nota(elemento, titulo, detalle, tono = "") {
  elemento.className = `nota ${tono}`.trim();
  elemento.innerHTML = "";
  if (titulo) {
    const fuerte = document.createElement("strong");
    fuerte.textContent = titulo;
    elemento.append(fuerte);
  }
  if (detalle) elemento.append(document.createTextNode(detalle));
  elemento.hidden = false;
  anunciar(`${titulo || ""} ${detalle || ""}`);
}

const ocultar = elemento => { elemento.hidden = true; };

function pintarSesionCanvas(viva) {
  const insignia = $("#estado-sesion");
  insignia.className = `insignia ${viva ? "viva" : "muerta"}`;
  insignia.textContent = viva ? "Canvas conectado" : "sin sesion de Canvas";
}

/* ───────── Acceso ───────── */

function pintarModoDeAcceso() {
  const registro = estado.modo === "registro";
  $("#campo-vault-inicial").hidden = !estado.primerUsuario;
  for (const campo of document.querySelectorAll(".campo-registro")) campo.hidden = !registro;
  for (const boton of document.querySelectorAll("#modos button")) {
    boton.classList.toggle("activa", boton.dataset.modo === estado.modo);
  }

  $("#acceso-clave").autocomplete = registro ? "new-password" : "current-password";

  if (estado.primerUsuario) {
    $("#modos").hidden = true;
    $("#titulo-acceso").textContent = "Crear administrador";
    $("#enviar-acceso").textContent = "Crear administrador";
    $("#ayuda-acceso").textContent =
      "Todavia no hay nadie. El primero que se registra queda como administrador y puede crear al resto.";
    for (const campo of document.querySelectorAll(".campo-registro")) campo.hidden = false;
    return;
  }

  $("#modos").hidden = false;
  $("#titulo-acceso").textContent = registro ? "Crear cuenta" : "Iniciar sesion";
  $("#enviar-acceso").textContent = registro ? "Crear cuenta" : "Iniciar sesion";
  $("#ayuda-acceso").textContent = registro
    ? "Se te crea un vault propio y vacio. La cookie de Canvas se pega despues, adentro."
    : "Entra con el correo con el que creaste tu cuenta.";
}

async function enviarAcceso(evento) {
  evento.preventDefault();
  const boton = $("#enviar-acceso");
  boton.disabled = true;

  const credenciales = {
    correo: $("#acceso-correo").value,
    contrasena: $("#acceso-clave").value,
  };
  // Sin identificador: el servidor lo deriva del correo. Nadie tiene por que
  // inventarse uno habiendo dado ya su direccion.
  const altaNueva = () => ({
    ...credenciales,
    nombre: $("#acceso-nombre").value,
  });

  try {
    if (estado.primerUsuario) {
      await enviar("/api/bootstrap", { ...altaNueva(), vault: $("#acceso-vault").value });
    } else if (estado.modo === "registro") {
      await enviar("/api/registro", altaNueva());
    } else {
      await enviar("/api/sesion", credenciales);
    }
    // La clave se limpia apenas se manda: no se queda en el formulario.
    $("#acceso-clave").value = "";
    ocultar($("#aviso-acceso"));
    await arrancar();
  } catch (error) {
    nota($("#aviso-acceso"), "No se pudo entrar", ` ${error.message}`, "mala");
  } finally {
    boton.disabled = false;
  }
}

async function salir() {
  await enviar("/api/sesion/cerrar").catch(() => {});
  limpiarChats();
  estado.yo = null;
  await arrancar();
}

/* ───────── Material ───────── */

function nombreDeCurso(curso) {
  const titulo = curso.titulo || curso.carpeta;
  return titulo.replace(/^(?:coord\.?\s+)?[a-z]{3,5}\d{4}[\s-]+(?:\d+[\s-]+)?teor[ií]a[\s-]+20\d{2}[\s-]+[12]\s*[: -]*/i, "")
    .replace(/^./u, letra => letra.toLocaleUpperCase("es-CL")) || titulo;
}

function periodoDelCurso(titulo) {
  const periodo = /\b(20\d{2})[\s-]+([12])\b/.exec(titulo);
  return periodo ? `${periodo[1]} · semestre ${periodo[2]}` : "";
}

function tarjetaDeCurso(curso) {
  const tarjeta = document.createElement(curso.course_id ? "button" : "p");
  tarjeta.className = "ramo-indice";
  const titulo = document.createElement("span");
  titulo.className = "nombre-ramo";
  titulo.textContent = nombreDeCurso(curso);
  tarjeta.title = curso.titulo || curso.carpeta;
  tarjeta.dataset.buscar = `${titulo.textContent} ${tarjeta.title}`;
  const codigo = tarjeta.title.match(/\b[a-z]{3,5}\d{4}\b/i)?.[0]?.toUpperCase();
  const portada = document.createElement("span");
  portada.className = "portada-ramo";
  const clave = codigo || tarjeta.title;
  tarjeta.dataset.portada = Array.from(clave).reduce((valor, letra) => (valor * 31 + letra.codePointAt(0)) % 6, 0);
  if (codigo) {
    const etiqueta = document.createElement("span");
    etiqueta.className = "codigo-ramo";
    etiqueta.textContent = codigo;
    portada.append(etiqueta);
  }
  tarjeta.append(portada, titulo);
  const periodo = periodoDelCurso(tarjeta.title);
  if (periodo) {
    const semestre = document.createElement("small");
    semestre.textContent = periodo;
    tarjeta.append(semestre);
  }
  if (curso.course_id) {
    tarjeta.type = "button";
    tarjeta.dataset.ramo = curso.course_id;
    tarjeta.addEventListener("click", () => {
      void verArchivos(curso.course_id, titulo.textContent);
      $("#titulo-archivos").focus();
    });
  }
  return tarjeta;
}

function claveDeBusqueda(valor) {
  return valor.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("es-CL").trim();
}

function mostrarRamos(cursos) {
  const recientes = $("#cursos-recientes");
  const historicos = $("#grupos-historicos");
  const selector = $("#anio-ramos");
  const previo = selector.value;
  const anioActual = new Date().getFullYear();
  const grupos = new Map();

  recientes.replaceChildren();
  historicos.replaceChildren();
  for (const curso of cursos) {
    const anio = /\b20\d{2}\b/.exec(curso.semestre || "")?.[0]
      || /\b(20\d{2})[\s-]+[12]\b/.exec(curso.titulo || curso.carpeta)?.[1]
      || "sin-anio";
    if (!grupos.has(anio)) grupos.set(anio, []);
    grupos.get(anio).push(curso);
  }

  const anios = [...grupos.keys()].sort((a, b) => (Number(b) || 0) - (Number(a) || 0));
  selector.replaceChildren(new Option("Todos los años", ""));
  for (const anio of anios) {
    const etiqueta = anio === "sin-anio" ? "Sin año" : anio;
    selector.add(new Option(etiqueta, anio));
    const grupo = document.createElement("section");
    grupo.className = "grupo-ramos";
    grupo.dataset.anio = anio;
    const titulo = document.createElement("h3");
    titulo.textContent = etiqueta;
    const lista = document.createElement("div");
    lista.className = "lista-ramos";
    lista.append(...grupos.get(anio).map(tarjetaDeCurso));
    grupo.append(titulo, lista);
    (Number(anio) >= anioActual ? recientes : historicos).append(grupo);
  }
  if (grupos.has(previo)) selector.value = previo;
  selector.disabled = !anios.length;
  filtrarRamos();
}

function filtrarRamos() {
  const consulta = claveDeBusqueda($("#buscar-ramo").value);
  const anio = $("#anio-ramos").value;
  const ramos = [...$("#cursos").querySelectorAll("[data-buscar]")];
  for (const grupo of $("#cursos").querySelectorAll(".grupo-ramos")) {
    let tieneCoincidencias = false;
    for (const ramo of grupo.querySelectorAll("[data-buscar]")) {
      ramo.hidden = Boolean(anio && grupo.dataset.anio !== anio)
        || !claveDeBusqueda(ramo.dataset.buscar).includes(consulta);
      tieneCoincidencias ||= !ramo.hidden;
    }
    grupo.hidden = !tieneCoincidencias;
  }
  const historicos = $("#cursos-historicos");
  historicos.hidden = !historicos.querySelector(".grupo-ramos:not([hidden])");
  if (!historicos.hidden && (anio || consulta)) historicos.open = true;
  $("#sin-coincidencias-ramos").hidden = !ramos.length || ramos.some(ramo => !ramo.hidden);
}

function filtrarMaterial() {
  const consulta = claveDeBusqueda($("#buscar-material").value);
  const tipo = $("#tipo-material").value;
  const grupos = [...$("#listado-ramo").children];
  for (const grupo of grupos) {
    const filas = [...grupo.querySelectorAll(".nota-item")];
    for (const fila of filas) fila.hidden = !claveDeBusqueda(fila.dataset.buscar).includes(consulta);
    grupo.hidden = Boolean(tipo && grupo.dataset.tipo !== tipo) || filas.every(fila => fila.hidden);
  }
  $("#sin-coincidencias-material").hidden = !grupos.length || grupos.some(grupo => !grupo.hidden);
}

function mostrarTablero() {
  estado.ramoAbierto = null;
  $("#cursos").querySelector("[aria-current]")?.removeAttribute("aria-current");
  $("#panel-material").dataset.vista = "cursos";
  $("#vista-ramo").hidden = true;
}

async function cargarMaterial() {
  const boton = $("#recargar");
  boton.disabled = true;
  $("#ruta-vault").textContent = "Leyendo el vault...";

  try {
    const datos = await pedir("/api/material");
    // El separador sale de la propia ruta: con «\\» fijo, en el contenedor
    // —que es Linux— la ruta salia como /app/vaults/alguien\\Canvas.
    const barra = datos.vault.includes("\\") ? "\\" : "/";
    $("#ruta-vault").textContent = `${datos.vault}${barra}${datos.subdir}`;
    pintarSesionCanvas(datos.sesion.viva);
    pintarChipDeSesion(datos.sesion.viva);

    // Las tareas pendientes avisan aqui, y sin esperarlas: preguntarle a Canvas
    // tarda, y el material ya esta en el disco. Que el aviso aparezca un segundo
    // despues es mejor que tener la pantalla en blanco mientras tanto.
    void avisarPendientes(datos.sesion.viva);

    // El material se muestra aunque la sesion este caida: esta en disco y no
    // depende de Canvas. El aviso explica que es lo que no se pudo actualizar.
    if (datos.sesion.viva) {
      ocultar($("#aviso-material"));
    } else if (datos.sesion.vencida) {
      nota(
        $("#aviso-material"),
        "La sesion de Canvas esta vencida",
        " Esto que ves sigue siendo tu material sincronizado, no se perdio nada. Para traer novedades, pega una cookie nueva en Cookie de Canvas.",
      );
    } else {
      nota($("#aviso-material"), "Sin conexion con Canvas", ` ${datos.sesion.mensaje || ""}`);
    }

    if (datos.cursos_en_vault.length === 0) {
      mostrarRamos([]);
      const vacio = document.createElement("p");
      vacio.className = "vacio";
      vacio.textContent = datos.sesion.viva
        ? "Tu vault está vacío. Usa «Sincronizar» para traer tus ramos."
        : "Tu vault está vacío. Guarda tu cookie en «Canvas» y luego sincroniza tus ramos.";
      $("#cursos-recientes").append(vacio);
      llenarRamosDelChat([]);
      pintarChipDeRamo();
      mostrarTablero();
      return;
    }

    // Los del semestre en curso primero, y dentro de cada grupo el course_id
    // mas alto arriba, que es el mas reciente. Antes ordenaba por `semestral`,
    // que era verdadero para TODOS los que tuvieran carpeta de semestre y por
    // tanto no ordenaba nada.
    const orden = [...datos.cursos_en_vault].sort(
      (a, b) => Number(b.actual) - Number(a.actual) || (b.course_id || 0) - (a.course_id || 0),
    );
    mostrarRamos(orden);
    llenarRamosDelChat(orden);
    pintarChipDeRamo();
    if (!$("#panel-material").hidden && estado.ramoAbierto !== null) {
      const curso = orden.find(c => c.course_id === estado.ramoAbierto);
      if (curso) void verArchivos(curso.course_id, nombreDeCurso(curso));
      else mostrarTablero();
    }
  } catch (error) {
    $("#ruta-vault").textContent = "";
    avisoDeError($("#aviso-material"), "No se pudo leer el material", error);
  } finally {
    boton.disabled = false;
  }
}

/**
 * Trae los ramos de Canvas al vault.
 *
 * Lanza el trabajo y pregunta por el avance cada tres segundos. No deja la
 * peticion esperando: por un tunel de Cloudflare, una peticion de mas de 100
 * segundos se corta con un 524, y con adjuntos esto dura minutos.
 */
const espera = ms => new Promise(listo => setTimeout(listo, ms));

function textoDeAvance(avance) {
  if (!avance) return "Empezando...";
  const { hechos = 0, total, paso } = avance;
  const cuenta = total ? `${hechos} de ${total}` : `${hechos}`;
  return paso ? `${cuenta} — ${paso}` : cuenta;
}

async function sincronizar() {
  const boton = $("#sincronizar");
  const conArchivos = $("#descargar-archivos").checked;

  boton.disabled = true;
  boton.textContent = "Sincronizando...";
  nota($("#aviso-sync"), "Trayendo tus ramos desde Canvas.", " Empezando...");

  try {
    const { trabajo } = await enviar("/api/sincronizar", { descargar_archivos: conArchivos });

    let estadoTrabajo;
    for (;;) {
      await espera(3000);
      estadoTrabajo = await pedir(`/api/trabajo?id=${encodeURIComponent(trabajo)}`);
      if (estadoTrabajo.estado !== "corriendo") break;
      nota(
        $("#aviso-sync"),
        "Trayendo tus ramos desde Canvas.",
        ` ${textoDeAvance(estadoTrabajo.avance)}`,
      );
    }

    if (estadoTrabajo.estado === "fallido") {
      nota($("#aviso-sync"), "No se pudo sincronizar", ` ${estadoTrabajo.error}`, "mala");
      return;
    }

    const r = estadoTrabajo.resultado || {};
    const ok = r.cursos?.length ?? 0;
    const fallidos = r.fallidos || [];
    const descargas = (r.cursos || []).reduce((suma, c) => suma + (c.descargas || 0), 0);

    const detalle = [
      `${ok} de ${r.total} ${ok === 1 ? "ramo" : "ramos"}`,
      descargas ? `${descargas} archivos descargados` : null,
    ].filter(Boolean).join(", ");

    if (fallidos.length) {
      // Los que fallaron se nombran. Una sincronizacion a medias que dice
      // cuales faltan sirve; una que calla, no.
      nota(
        $("#aviso-sync"),
        `Sincronizados ${detalle}.`,
        ` Quedaron fuera: ${fallidos.map(f => f.name).join(", ")}. Suele ser que Canvas se demoro; vuelve a darle y normalmente entran.`,
      );
    } else {
      nota($("#aviso-sync"), "Listo.", ` ${detalle}.`, "buena");
    }
    await cargarMaterial();
  } catch (error) {
    avisoDeError($("#aviso-sync"), "No se pudo sincronizar", error);
  } finally {
    boton.disabled = false;
    boton.textContent = "Sincronizar ahora";
  }
}

/* ───────── Resumen de tareas del tablero ───────── */

function pintarResumenPendientes(tareas) {
  const cantidad = $("#pendientes-cuantas");
  cantidad.textContent = tareas.length;
  cantidad.hidden = false;
  $("#estado-resumen-pendientes").textContent = tareas.length ? "" : "Canvas no reporta tareas pendientes.";
  const porFecha = [...tareas].sort((a, b) => (a.due_at || "9999").localeCompare(b.due_at || "9999"));
  const filas = porFecha.slice(0, 5).map(tarea => {
    const fila = document.createElement("li");
    const nombre = document.createElement("strong");
    nombre.textContent = tarea.name || `Tarea ${tarea.id}`;
    const detalle = document.createElement("span");
    detalle.textContent = [tarea.course, tarea.due_at ? fechaLegible(tarea.due_at) : "Sin fecha de entrega"]
      .filter(Boolean).join(" · ");
    fila.append(nombre, detalle);
    return fila;
  });
  $("#resumen-lista-tareas").replaceChildren(...filas);
  $("#abrir-entregas").hidden = !tareas.length;
}

async function avisarPendientes(sesionViva) {
  const consulta = ++consultaPendientes;
  const usuario = estado.yo;
  const mensaje = $("#estado-resumen-pendientes");
  $("#resumen-lista-tareas").replaceChildren();
  $("#pendientes-cuantas").hidden = true;
  $("#abrir-entregas").hidden = true;
  mensaje.textContent = sesionViva ? "Consultando tareas…" : "Conecta tu sesión de Canvas para ver tus pendientes.";
  if (!sesionViva) return;

  try {
    const tareas = listaDeTareas(await pedir("/api/pendientes"));
    if (consulta === consultaPendientes && usuario === estado.yo) pintarResumenPendientes(tareas);
  } catch {
    if (consulta === consultaPendientes && usuario === estado.yo) {
      mensaje.textContent = "No se pudieron consultar las tareas de Canvas.";
    }
  }
}

/* ───────── Cookie de Canvas ───────── */

async function guardarCookie() {
  const campo = $("#cookie");
  const boton = $("#guardar-cookie");
  if (!campo.value.trim()) {
    nota($("#aviso-cookie"), "Falta la cookie", " Pega el valor del header Cookie antes de guardar.", "mala");
    return;
  }

  boton.disabled = true;
  try {
    const resultado = await enviar("/api/cookie", { cookie: campo.value });
    // El campo se limpia apenas se manda: la cookie no se queda dando vueltas
    // en pantalla ni en el historial del formulario.
    campo.value = "";
    $("#ruta-cookie").textContent = resultado.ruta;
    pintarSesionCanvas(resultado.sesion.viva);

    if (resultado.sesion.viva) {
      nota($("#aviso-cookie"), "Cookie guardada y la sesion responde.",
        " Ahora ve al Tablero y pulsa Sincronizar.", "buena");
    } else {
      nota(
        $("#aviso-cookie"),
        "Cookie guardada, pero Canvas la rechaza.",
        ` ${resultado.sesion.mensaje || resultado.aviso || ""}`,
        "mala",
      );
    }
    await cargarMaterial();
  } catch (error) {
    avisoDeError($("#aviso-cookie"), "No se pudo guardar", error);
  } finally {
    boton.disabled = false;
  }
}

async function probarCookie() {
  const boton = $("#probar-cookie");
  boton.disabled = true;
  try {
    const resultado = await pedir("/api/cookie");
    $("#ruta-cookie").textContent = resultado.ruta;
    pintarSesionCanvas(resultado.sesion.viva);
    if (resultado.sesion.viva) nota($("#aviso-cookie"), "La sesion responde.", "", "buena");
    else nota($("#aviso-cookie"), "La sesion no responde.", ` ${resultado.sesion.mensaje || ""}`, "mala");
  } catch (error) {
    avisoDeError($("#aviso-cookie"), "No se pudo probar", error);
  } finally {
    boton.disabled = false;
  }
}

/* ───────── Archivos del ramo ───────── */

const NOMBRE_TIPO = {
  anuncio: "Anuncios", archivo: "Archivos", discusion: "Discusiones",
  modulo: "Módulos", pagina: "Páginas", tarea: "Tareas",
};

function filaDeNota(item) {
  const fila = document.createElement("div");
  fila.className = "nota-item";

  const id = document.createElement("span");
  id.className = "id";
  id.textContent = item.id ?? "—";

  const nombre = document.createElement("span");
  nombre.className = "nombre";
  nombre.textContent = item.titulo;
  nombre.title = item.nota;

  fila.append(id, nombre);

  // Solo los adjuntos pueden tener (o no) texto extraido. Marcar los que no lo
  // tienen es el dato mas util de esta pantalla: son los que el ayudante no
  // puede leer, y hasta ahora eso solo se notaba cuando una respuesta salia pobre.
  if (item.tipo === "archivo") {
    const marca = document.createElement("span");
    marca.className = `marca-chica ${item.tiene_texto ? "ok" : "falta"}`;
    marca.textContent = item.tiene_texto ? "legible" : "sin texto";
    marca.title = item.tiene_texto
      ? "Tiene el texto extraido: el ayudante puede leerlo."
      : "Es una imagen o un PDF escaneado sin texto extraido.";
    fila.append(marca);

    // Solo se puede abrir lo que esta descargado. Un adjunto sin descargar
    // existe como nota, pero el archivo no esta en el disco.
    if (item.descargado) {
      const abrir = document.createElement("a");
      abrir.className = "abrir";
      abrir.href = `/api/archivo?course_id=${estado.ramoAbierto}&file_id=${item.id}`;
      abrir.target = "_blank";
      abrir.rel = "noopener";
      abrir.textContent = "Abrir";
      abrir.setAttribute("aria-label", `Abrir ${item.titulo}`);
      fila.append(abrir);
    } else {
      const pendiente = document.createElement("span");
      pendiente.className = "marca-chica falta";
      pendiente.textContent = "sin descargar";
      pendiente.title = "Sincroniza marcando «descargar tambien los adjuntos».";
      fila.append(pendiente);
    }
  }
  return fila;
}

/**
 * Abre los archivos de un ramo, bajo los cursos.
 *
 * Recibe el ramo por argumento. Antes lo leia de un `<select>` que vivia en una
 * tarjeta aparte, con su propio boton "Ver": dos caminos para lo mismo, porque
 * la tarjeta del curso tambien llevaba a los archivos. Se quedo el camino que
 * ya existia —pulsar el ramo— y se fue el formulario.
 */
async function verArchivos(courseId, titulo = "") {
  const id = Number.parseInt(courseId, 10);
  if (!Number.isInteger(id)) return;

  ocultar($("#aviso-archivos"));
  estado.ramoAbierto = id;
  $("#cursos").querySelector("[aria-current]")?.removeAttribute("aria-current");
  $("#cursos").querySelector(`[data-ramo="${id}"]`)?.setAttribute("aria-current", "true");

  $("#panel-material").dataset.vista = "ramo";
  $("#vista-ramo").hidden = false;
  $("#titulo-archivos").textContent = titulo || `Ramo ${id}`;
  $("#resumen-ramo").textContent = "Leyendo el vault...";
  $("#listado-ramo").replaceChildren();
  $("#buscar-material").value = "";
  $("#tipo-material").replaceChildren(new Option("Todos los tipos", ""));
  $("#sin-coincidencias-material").hidden = true;

  try {
    const r = await pedir(`/api/ramo?course_id=${id}`);

    // Si mientras se pedia esto se abrio otro ramo, esta respuesta llego tarde
    // y hay que soltarla. Sin esto, `filaDeNota` arma cada enlace de descarga
    // leyendo `estado.ramoAbierto` al PINTAR, no al pedir: pulsar un ramo y
    // enseguida otro dejaba las filas del primero con el course_id del segundo,
    // o sea descargas que apuntan a donde no es.
    //
    // La biblioteca publica ya resuelve esto en biblioteca.js:216, con un
    // AbortController y un contador de version. Aqui basta la comparacion:
    // la peticion que sobra se queda sin efecto y no hay estado que mantener.
    if (estado.ramoAbierto !== id) return;

    // Una linea, no cuatro cifras en fila: aqui el dato es contexto del titulo,
    // y las cifras grandes competian con el nombre del ramo.
    const partes = [`${r.resumen.notas} notas`];
    if (r.resumen.descargados) partes.push(`${r.resumen.descargados} descargados`);
    if (r.resumen.textos_extraidos) partes.push(`${r.resumen.textos_extraidos} con texto`);
    if (r.resumen.adjuntos_sin_texto) partes.push(`${r.resumen.adjuntos_sin_texto} sin texto`);
    $("#resumen-ramo").textContent = partes.join(" · ");

    const bloques = r.grupos.map(grupo => {
      const card = document.createElement("div");
      card.className = "card grupo-archivos";
      card.dataset.tipo = grupo.tipo;

      const h = document.createElement("h3");
      h.textContent = NOMBRE_TIPO[grupo.tipo] || grupo.carpeta;
      const cuenta = document.createElement("span");
      cuenta.className = "cuenta";
      cuenta.textContent = `${grupo.total} ${grupo.total === 1 ? "nota" : "notas"}`;
      h.append(cuenta);

      const lista = document.createElement("div");
      lista.className = "lista-notas";
      lista.append(...grupo.items.map(item => {
        const fila = filaDeNota(item);
        fila.dataset.buscar = `${item.titulo || ""} ${item.id || ""}`;
        return fila;
      }));

      card.append(h, lista);
      return card;
    });

    $("#tipo-material").append(...r.grupos.map(grupo =>
      new Option(NOMBRE_TIPO[grupo.tipo] || grupo.carpeta, grupo.tipo)));
    $("#listado-ramo").replaceChildren(...bloques);
    filtrarMaterial();
    if (!bloques.length) {
      nota($("#aviso-archivos"), "Este ramo no tiene nada en tu vault.", " Sincronízalo desde el Tablero.");
    }
  } catch (error) {
    if (estado.ramoAbierto !== id) return;
    $("#listado-ramo").replaceChildren();
    avisoDeError($("#aviso-archivos"), "No se pudo leer el ramo", error);
  }
}

/* ───────── Guias de estudio ───────── */

/** El enlace a un archivo de una guia, o un aviso de que no esta. */
function enlaceDeGuia(guia, formato, texto, { descargar = false } = {}) {
  if (formato !== "md" && !guia[formato]) {
    const falta = document.createElement("span");
    falta.className = "marca-chica falta";
    falta.textContent = `sin ${formato}`;
    falta.title = formato === "pdf"
      ? "LaTeX no estaba disponible cuando se armo. La guia existe igual."
      : "Esta guia se armo antes de que se guardara el .tex.";
    return falta;
  }

  const enlace = document.createElement("a");
  enlace.className = "abrir";
  enlace.href = `/api/guia/archivo?course_id=${guia.course_id}` +
    `&base=${encodeURIComponent(guia.base)}&formato=${formato}` + (descargar ? "&descargar=1" : "");
  if (descargar) {
    enlace.download = `${guia.base}.${formato}`;
  } else {
    enlace.target = "_blank";
    enlace.rel = "noopener";
  }
  enlace.textContent = texto;
  return enlace;
}

function mostrarArchivoDeGuia(resultado) {
  const caja = $("#resultado-guia");
  const guia = { ...resultado, pdf: resultado.latex?.ok };
  const tarjeta = document.createElement("article");
  tarjeta.className = "guia-archivo";

  const icono = document.createElement("span");
  icono.className = "guia-archivo-icono";
  icono.textContent = guia.pdf ? "PDF" : "TEX";
  icono.setAttribute("aria-hidden", "true");

  const info = document.createElement("div");
  info.className = "guia-archivo-info";
  const titulo = document.createElement("h2");
  titulo.textContent = etiquetaDeGuia(guia.titulo).texto;
  const ramo = document.createElement("p");
  ramo.textContent = guia.curso?.name || guia.tema;
  info.append(titulo, ramo);

  const acciones = document.createElement("div");
  acciones.className = "guia-archivo-acciones";
  if (guia.pdf) {
    const abrir = enlaceDeGuia(guia, "pdf", "Ver PDF");
    const descargar = enlaceDeGuia(guia, "pdf", "Descargar PDF", { descargar: true });
    descargar.classList.add("guia-descarga");
    acciones.append(abrir, descargar);
  }
  acciones.append(enlaceDeGuia(guia, "tex", "LaTeX", { descargar: true }));
  acciones.append(enlaceDeGuia(guia, "md", "Nota"));
  tarjeta.append(icono, info, acciones);
  caja.replaceChildren(tarjeta);
  caja.hidden = false;
}

function etiquetaDeGuia(titulo) {
  const generado = /^gu[ií]a\s+-\s+(.+?)\s+-\s+(\d{4})-(\d{2})-(\d{2})$/i.exec(titulo);
  if (!generado) return { texto: titulo, fecha: null };

  const [, tema, anio, mes, dia] = generado;
  const limpio = tema.replace(/^(?:(?:haz(?:me)?|dame|arma(?:me)?|genera|prepara(?:me)?|crea|quiero|necesito)\s+)(?:una\s+)?gu[ií]a(?:\s+de\s+estudio)?(?:\s+(?:para(?:\s+(?:la|el|los|las))?|de(?:\s+(?:la|el|los|las))?|del|sobre|solo\s+de))?\s+/i, "");
  return { texto: limpio.replace(/^./u, letra => letra.toLocaleUpperCase("es-CL")), fecha: `${dia}-${mes}-${anio}` };
}

function filaDeGuia(guia) {
  const fila = document.createElement("div");
  fila.className = "nota-item fila-guia";

  const info = document.createElement("div");
  info.className = "fila-guia-info";
  const etiqueta = etiquetaDeGuia(guia.titulo);
  const nombre = document.createElement("span");
  nombre.className = "nombre";
  nombre.textContent = etiqueta.texto;

  const detalle = document.createElement("span");
  detalle.className = "fila-guia-meta";
  const cantidad = guia.citas.length;
  detalle.textContent = [
    `${cantidad} ${cantidad === 1 ? "cita" : "citas"}`,
    etiqueta.fecha || new Date(guia.modificado).toLocaleDateString("es-CL"),
  ].join(" · ");
  info.append(nombre, detalle);

  const acciones = document.createElement("div");
  acciones.className = "fila-guia-acciones";
  acciones.append(
    enlaceDeGuia(guia, "pdf", "PDF"),
    enlaceDeGuia(guia, "tex", "TEX"),
    enlaceDeGuia(guia, "md", "Nota"),
  );
  fila.append(info, acciones);
  return fila;
}

async function cargarGuias() {
  const listado = $("#listado-guias");
  listado.textContent = "Leyendo el vault...";

  try {
    const { guias } = await pedir("/api/guias");
    if (!guias.length) {
      listado.replaceChildren();
      const vacio = document.createElement("p");
      vacio.className = "vacio";
      vacio.textContent =
        "Todavía no armas ninguna. Elige un ramo y escribe un tema en la barra de abajo.";
      listado.append(vacio);
      return;
    }
    listado.replaceChildren(...guias.map(filaDeGuia));
  } catch (error) {
    listado.replaceChildren();
    avisoDeError($("#aviso-composer"), "No se pudo leer tus guias", error);
  }
}

/** Lo que quedo fuera, agrupado por motivo: una lista de cuarenta no la lee nadie. */
function pintarExcluidas(excluidas) {
  const caja = $("#excluidas-guia");
  const porMotivo = new Map();
  for (const item of excluidas || []) {
    const motivo = (item.motivo || "sin motivo").trim();
    porMotivo.set(motivo, (porMotivo.get(motivo) || 0) + 1);
  }

  if (!porMotivo.size) {
    caja.hidden = true;
    return;
  }

  caja.replaceChildren();
  const rotulo = document.createElement("span");
  rotulo.className = "rotulo";
  rotulo.textContent = "Quedo fuera:";
  caja.append(rotulo);

  for (const [motivo, cuantas] of porMotivo) {
    const etiqueta = document.createElement("span");
    etiqueta.className = "cita";
    etiqueta.textContent = `${cuantas} ${cuantas === 1 ? "fuente" : "fuentes"} ${motivo}`;
    caja.append(etiqueta);
  }
  caja.hidden = false;
}

async function armarGuia() {
  const courseId = Number.parseInt($("#ramo-activo").value, 10);
  const tema = $("#composer-texto").value.trim();

  if (!Number.isInteger(courseId)) {
    abrirMenuComposer(true);
    nota($("#aviso-composer"), "Elige un ramo", " La guía se arma con el material del ramo que selecciones.");
    return;
  }
  if (!tema) {
    nota($("#aviso-composer"), "Falta el tema", " Es lo que decide qué material entra en la guía.", "mala");
    $("#composer-texto").focus();
    return;
  }

  const boton = $("#composer-enviar");
  boton.disabled = true;
  boton.textContent = "Armando...";
  ocultar($("#excluidas-guia"));
  nota($("#aviso-composer"), "Armando la guía.", " Buscando material...");

  try {
    const { trabajo } = await enviar("/api/guia", {
      course_id: courseId,
      tema,
      titulo: $("#guia-titulo").value.trim() || undefined,
      fecha_prueba: $("#guia-fecha").value || undefined,
      hora: $("#guia-hora").value.trim() || undefined,
      sala: $("#guia-sala").value.trim() || undefined,
      sin_modelo: $("#guia-sin-modelo").checked,
    });

    // El mismo bucle que la sincronizacion, y por el mismo motivo: seis
    // llamadas al modelo mas LaTeX son minutos, y ninguna peticion puede durar
    // eso.
    let estadoTrabajo;
    for (;;) {
      await espera(3000);
      estadoTrabajo = await pedir(`/api/trabajo?id=${encodeURIComponent(trabajo)}`);
      if (estadoTrabajo.estado !== "corriendo") break;
      nota($("#aviso-composer"), "Armando la guía.", ` ${textoDeAvance(estadoTrabajo.avance)}`);
    }

    if (estadoTrabajo.estado === "fallido") {
      nota($("#aviso-composer"), "No se pudo armar la guia", ` ${estadoTrabajo.error}`, "mala");
      return;
    }

    const r = estadoTrabajo.resultado || {};
    const extractos = (r.secciones || []).filter(s => s.origen === "extracto").length;

    const detalle = [
      `${(r.secciones || []).length} secciones`,
      `${(r.citas || []).length} citas`,
      extractos ? `${extractos} como extracto literal` : null,
    ].filter(Boolean).join(", ");

    const aviso = $("#aviso-composer");
    if (r.base) mostrarArchivoDeGuia(r);
    if (r.latex?.ok) {
      nota(aviso, "Guía lista", ` ${detalle}.`, "buena");
    } else {
      // La guia SI se armo: lo que falto es el PDF. Eso no es un error rojo.
      nota(
        aviso,
        "La guia quedo en Markdown y en .tex.",
        ` ${detalle}. El PDF no se compilo: ${r.latex?.mensaje || "motivo desconocido"}.`,
      );
    }

    for (const texto of r.avisos || []) {
      aviso.append(document.createElement("br"), document.createTextNode(texto));
    }
    pintarExcluidas(r.excluidas);
    if (r.base && modoEstudiar === "guia") {
      $("#resultado-guia").scrollIntoView({ block: "nearest" });
    }
    await cargarGuias();
  } catch (error) {
    avisoDeError($("#aviso-composer"), "No se pudo armar la guia", error);
  } finally {
    boton.disabled = false;
    boton.textContent = boton.title;
  }
}

/* ───────── Chat con el modelo local ───────── */

/**
 * Lo que el ayudante fue a buscar antes de responder, en una linea.
 *
 * Se muestra porque el ayudante dejo de hacer una sola busqueda fija: ahora el
 * modelo decide si le falta algo y va por mas. Eso es justo lo que no se puede
 * comprobar leyendo la respuesta, y sin mostrarlo la unica forma de saber si
 * busco bien seria confiar. Los pasos del codigo no se listan: lo que importa
 * aca es lo que decidio el modelo.
 */
function pintarRastro(bloque, pasos) {
  const busquedas = (pasos || []).filter(p => p.paso === "busqueda" && p.tema);
  if (!busquedas.length) return;

  const pie = document.createElement("div");
  pie.className = "rastro";

  const rotulo = document.createElement("span");
  rotulo.className = "rotulo";
  rotulo.textContent = "Fue a buscar:";
  pie.append(rotulo);

  for (const paso of busquedas.slice(0, 6)) {
    const etiqueta = document.createElement("span");
    etiqueta.className = "busqueda";
    etiqueta.textContent = paso.tema;
    etiqueta.title = paso.nota
      ? paso.nota
      : `${paso.fuentes || 0} ${paso.fuentes === 1 ? "fuente" : "fuentes"} nuevas`;
    if (paso.nota || !paso.fuentes) etiqueta.classList.add("vacia");
    pie.append(etiqueta);
  }

  bloque.append(pie);
  pintarTrabajo(bloque, pasos);
}

/**
 * Lo otro que hizo: leer los documentos de a uno y revisar lo que escribio.
 *
 * Va en una linea aparte y en pasado, porque no son busquedas: son los dos pasos
 * que existen porque el modelo es chico. Saberlo cambia como se lee una
 * respuesta — si dice que leyo cuatro documentos y aun asi algo no esta, es que
 * no esta.
 */
function pintarTrabajo(bloque, pasos) {
  const revisiones = (pasos || []).filter(p => p.paso === "revision");
  const critica = (pasos || []).find(p => p.paso === "critica" && typeof p.falta === "number");
  if (!revisiones.length && !critica) return;

  const partes = [];
  if (revisiones.length) {
    const conAlgo = revisiones.filter(p => p.frases > 0).length;
    partes.push(
      `leyó ${revisiones.length} ${revisiones.length === 1 ? "documento" : "documentos"} de a uno`
      + (conAlgo ? `, ${conAlgo} con algo que servía` : ", ninguno tenía lo que buscaba"),
    );
  }
  if (critica) {
    partes.push(critica.falta
      ? `se revisó y completó ${critica.falta} ${critica.falta === 1 ? "dato que faltaba" : "datos que faltaban"}`
      : "se revisó y no faltaba nada");
  }

  const linea = document.createElement("p");
  linea.className = "trabajo";
  linea.textContent = partes.join(" · ");
  bloque.append(linea);
}

function turno(quien, texto, { clase = "", citas = [], pasos = [], formato = false } = {}) {
  const bloque = document.createElement("article");
  bloque.className = `turno ${clase}`.trim();

  const titulo = document.createElement("p");
  titulo.className = "quien";
  titulo.textContent = quien;

  const cuerpo = document.createElement(formato ? "div" : "p");
  cuerpo.className = formato ? "texto formato-chat" : "texto";
  if (formato) cuerpo.append(formatearRespuesta(texto));
  else cuerpo.textContent = texto;

  bloque.append(titulo, cuerpo);

  // Las citas se muestran siempre que las haya: es la forma de comprobar que la
  // respuesta salio del material y no de la memoria del modelo.
  if (citas.length) {
    const pie = document.createElement("div");
    pie.className = "citas";
    const rotulo = document.createElement("span");
    rotulo.className = "rotulo";
    rotulo.textContent = "De tu material:";
    pie.append(rotulo);
    for (const c of citas.slice(0, 8)) {
      const etiqueta = document.createElement("span");
      etiqueta.className = "cita";
      etiqueta.textContent = c.cita;
      etiqueta.title = c.titulo || "";
      pie.append(etiqueta);
    }
    bloque.append(pie);
  }

  pintarRastro(bloque, pasos);

  $("#conversacion").append(bloque);
  // El vacio explica que hace esto, y deja de hacer falta en cuanto hay un
  // turno: a partir de ahi solo estorba al contenido real.
  $("#chat-vacio").hidden = true;
  const lienzo = $("#estudiar-lienzo");
  lienzo.scrollTop = lienzo.scrollHeight;
  return bloque;
}

async function comprobarModelo() {
  // Una sola insignia desde que el chat y las guias comparten pantalla.
  const insignias = [$("#estado-modelo")];

  const pintar = (listo, texto) => {
    for (const insignia of insignias) {
      insignia.className = `insignia ${listo ? "viva" : "muerta"}`;
      insignia.textContent = texto;
    }
  };

  try {
    const estadoModelo = await pedir("/api/modelo");
    const listo = estadoModelo.vivo && estadoModelo.disponible;
    pintar(listo, listo ? estadoModelo.modelo : "modelo no disponible");
    $("#pie-composer").textContent = listo
      ? `${estadoModelo.modelo}, corriendo en tu maquina`
      : estadoModelo.mensaje || "";

    // Sin modelo la guia se puede armar igual, con extractos literales. Decirlo
    // aca evita que alguien pulse el boton y espere a que falle.
    $("#pie-composer").textContent = listo
      ? ""
      : `${(estadoModelo.mensaje || "El modelo no responde").replace(/\.$/, "")}. Puedes armarla igual marcando «solo extractos literales».`;
  } catch {
    pintar(false, "modelo no disponible");
    $("#pie-composer").textContent =
      "No se pudo comprobar el modelo. Puedes armar la guía igual marcando «solo extractos literales».";
  }
}

/** Los selectores de ramo se llenan con lo que hay en el vault. */
function llenarRamosDelChat(cursos) {
  const select = $("#ramo-activo");
  const previo = select.value;
  const opciones = cursos.filter(c => c.course_id).map(curso => {
    const nombre = nombreDeCurso(curso);
    const periodo = periodoDelCurso(curso.titulo || curso.carpeta);
    return new Option([nombre, periodo].filter(Boolean).join(" · "), curso.course_id);
  });
  select.replaceChildren(new Option("Elige un ramo", ""), ...opciones);
  if (opciones.some(opcion => opcion.value === previo)) select.value = previo;
  mostrarConversacion();
}

function mostrarConversacion() {
  const chat = estado.chats.get($("#ramo-activo").value);
  $("#conversacion").replaceChildren();
  $("#chat-vacio").hidden = false;
  for (const mensaje of chat?.mensajes || []) {
    turno(mensaje.role === "user" ? "Tú" : "Ayudante", mensaje.content, {
      ...mensaje.visual, formato: mensaje.role === "assistant",
    });
  }
  if (chat?.pendiente) turno("Ayudante", "Buscando en tu material…", { clase: "pensando" });
}

function limpiarChats() {
  estado.chats.clear();
  $("#composer-enviar").disabled = false;
  $("#ramo-activo").value = "";
  $("#composer-texto").value = "";
  ocultar($("#aviso-composer"));
  mostrarConversacion();
}

async function preguntar() {
  const campo = $("#composer-texto");
  const pregunta = campo.value.trim();
  const ramo = $("#ramo-activo").value;
  const courseId = Number.parseInt(ramo, 10);

  if (!pregunta) return;
  if (!Number.isInteger(courseId)) {
    abrirMenuComposer(true);
    nota($("#aviso-composer"), "Elige un ramo", " El chat responde con el material del ramo que selecciones.");
    return;
  }

  const boton = $("#composer-enviar");
  boton.disabled = true;
  ocultar($("#aviso-composer"));

  const chat = estado.chats.get(ramo) || { mensajes: [], pendiente: false };
  estado.chats.set(ramo, chat);
  const historial = chat.mensajes.map(({ role, content }) => ({ role, content }));
  const visible = () => estado.chats.get(ramo) === chat && $("#ramo-activo").value === ramo;
  chat.mensajes.push({ role: "user", content: pregunta, visual: { clase: "mio" } });
  chat.pendiente = true;
  campo.value = "";
  ajustarAlto(campo);
  mostrarConversacion();

  try {
    const { trabajo } = await enviar("/api/chat", {
      course_id: courseId,
      pregunta,
      historial,
      segundo_plano: true,
    });
    let consulta;
    do {
      await espera(1500);
      consulta = await pedir(`/api/trabajo?id=${encodeURIComponent(trabajo)}`);
    } while (consulta.estado === "corriendo");
    if (consulta.estado === "fallido") throw new Error(consulta.error);
    const r = consulta.resultado;

    chat.mensajes.push({ role: "assistant", content: r.respuesta, visual: { citas: r.citas || [], pasos: r.pasos || [] } });

    // Si quedo material sin leer por falta de extractor, conviene saberlo: la
    // respuesta pudo salir incompleta por eso y no por el modelo.
    const sinTexto = (r.excluidas || []).filter(e => /sin texto/i.test(e.motivo || "")).length;
    if (sinTexto && visible()) {
      nota(
        $("#aviso-composer"),
        `${sinTexto} ${sinTexto === 1 ? "archivo quedo" : "archivos quedaron"} fuera por no tener texto extraido.`,
        " Son imagenes o PDF escaneados: el ayudante no pudo leerlos.",
      );
    }
  } catch (error) {
    if (visible()) avisoDeError($("#aviso-composer"), "No se pudo responder", error);
  } finally {
    chat.pendiente = false;
    if (estado.chats.get(ramo) === chat) boton.disabled = false;
    if (visible()) mostrarConversacion();
    if (visible() && !$("#panel-estudiar").hidden && $("#menu-composer").hidden) campo.focus();
  }
}

/* ───────── Usuarios (administradores) ───────── */

function filaDeUsuario(usuario) {
  const fila = document.createElement("tr");

  const quien = document.createElement("td");
  const nombre = document.createElement("strong");
  nombre.textContent = usuario.nombre;
  const correo = document.createElement("div");
  correo.className = "mono";
  correo.textContent = usuario.correo;
  quien.append(nombre, correo);

  const rol = document.createElement("td");
  rol.textContent = usuario.rol;

  const vault = document.createElement("td");
  vault.className = "mono";
  vault.textContent = usuario.vault || "—";

  const cookie = document.createElement("td");
  if (usuario.cookie.existe) {
    cookie.textContent = `guardada ${new Date(usuario.cookie.modificado).toLocaleDateString("es-CL")}`;
  } else {
    cookie.innerHTML = '<span class="vacio">sin cookie</span>';
  }

  const acciones = document.createElement("td");
  if (usuario.id !== estado.yo?.id) {
    const borrar = document.createElement("button");
    borrar.className = "boton peligro";
    borrar.type = "button";
    borrar.textContent = "Quitar";
    borrar.addEventListener("click", () => quitarUsuario(usuario));
    acciones.append(borrar);
  }

  fila.append(quien, rol, vault, cookie, acciones);
  return fila;
}

async function cargarUsuarios() {
  if (estado.yo?.rol !== "admin") return;
  const { usuarios } = await pedir("/api/usuarios");
  $("#tabla-usuarios").replaceChildren(...usuarios.map(filaDeUsuario));
}

async function quitarUsuario(usuario) {
  // Quita la entrada de la configuracion; el vault y la cookie quedan en disco.
  // Por eso no se pide una confirmacion dramatica: no se pierde material.
  try {
    const resultado = await enviar("/api/usuarios/eliminar", { usuario: usuario.id });
    await cargarUsuarios();
    nota(
      $("#aviso-usuario"),
      `Se quito "${usuario.id}".`,
      ` Su vault sigue en disco: ${resultado.vault_conservado}`,
      "buena",
    );
  } catch (error) {
    avisoDeError($("#aviso-usuario"), "No se pudo quitar", error);
  }
}

async function crearUsuario() {
  const boton = $("#crear-usuario");
  boton.disabled = true;
  try {
    const { creado } = await enviar("/api/usuarios", {
      nombre: $("#nuevo-nombre").value,
      correo: $("#nuevo-correo").value,
      contrasena: $("#nueva-clave").value,
      rol: $("#nuevo-rol").value,
    });
    for (const campo of ["#nuevo-nombre", "#nuevo-correo", "#nueva-clave"]) {
      $(campo).value = "";
    }
    await cargarUsuarios();
    nota(
      $("#aviso-usuario"),
      `Usuario "${creado.id}" creado.`,
      ` Su vault es ${creado.vault}. Tiene que entrar con su correo y pegar su propia cookie de Canvas.`,
      "buena",
    );
  } catch (error) {
    avisoDeError($("#aviso-usuario"), "No se pudo crear", error);
  } finally {
    boton.disabled = false;
  }
}

/* ───────── Adopcion (administradores) ───────── */

function tarjetaDeMetrica(cifra, rotulo, detalle) {
  const caja = document.createElement("div");
  caja.className = "metrica";
  const n = document.createElement("div");
  n.className = "cifra";
  n.textContent = cifra;
  const r = document.createElement("div");
  r.className = "rotulo";
  r.textContent = rotulo;
  caja.append(n, r);
  if (detalle) {
    const d = document.createElement("div");
    d.className = "detalle";
    d.textContent = detalle;
    caja.append(d);
  }
  return caja;
}

/** Si o no, con la palabra escrita: el color solo no sirve para quien no lo ve. */
function pastilla(bueno) {
  const span = document.createElement("span");
  span.className = `pill ${bueno ? "si" : "no"}`;
  span.textContent = bueno ? "si" : "no";
  return span;
}

function filaDeAdopcion(fila) {
  const tr = document.createElement("tr");

  const quien = document.createElement("td");
  const nombre = document.createElement("strong");
  nombre.textContent = fila.nombre;
  const correo = document.createElement("div");
  correo.className = "nota-inline";
  correo.textContent = fila.correo;
  quien.append(nombre, correo);

  const termino = document.createElement("td");
  termino.append(pastilla(fila.termino));

  // Los tres pasos, abreviados. El title dice cual es cual sin gastar ancho.
  const pasos = document.createElement("td");
  const caja = document.createElement("div");
  caja.className = "pasos";
  for (const [clave, letra, largo] of [
    ["cookie", "C", "Cookie de Canvas pegada"],
    ["sincronizacion", "S", "Sincronizo un ramo"],
    ["guia", "G", "Genero una guia"],
  ]) {
    const span = document.createElement("span");
    span.textContent = letra;
    span.title = `${largo}: ${fila.pasos[clave] ? "si" : "no"}`;
    if (fila.pasos[clave]) span.classList.add("hecho");
    caja.append(span);
  }
  pasos.append(caja);

  const uso = document.createElement("td");
  uso.textContent = `${fila.uso.guias} guias · ${fila.uso.sincronizaciones} sinc · ${fila.uso.mensajes_chat} chat`;

  const dias = document.createElement("td");
  dias.append(document.createTextNode(String(fila.actividad.dias_activos)));
  if (fila.actividad.vuelve) {
    const vuelve = document.createElement("span");
    vuelve.className = "pill si";
    vuelve.style.marginLeft = "6px";
    vuelve.textContent = "vuelve";
    dias.append(vuelve);
  }

  const ultima = document.createElement("td");
  if (fila.actividad.ultima === null) {
    ultima.textContent = "nunca";
  } else {
    const d = fila.actividad.dias_desde_ultima;
    ultima.textContent = d === 0 ? "hoy" : d === 1 ? "ayer" : `hace ${d} dias`;
    ultima.title = new Date(fila.actividad.ultima).toLocaleString("es-CL");
  }

  tr.append(quien, termino, pasos, uso, dias, ultima);
  return tr;
}

async function cargarAdopcion() {
  const cuerpo = $("#tabla-adopcion");
  cuerpo.textContent = "";
  try {
    const datos = await pedir("/api/metricas");
    const t = datos.totales;

    const totales = $("#adopcion-totales");
    totales.textContent = "";
    totales.append(
      tarjetaDeMetrica(`${t.terminaron}/${datos.usuarios}`, "Terminaron el recorrido", `${t.terminaron_pct} %`),
      tarjetaDeMetrica(`${t.vuelven}/${datos.usuarios}`, "Volvieron otro dia", `${t.vuelven_pct} %`),
      tarjetaDeMetrica(String(t.activos_ultimos_7_dias), "Activos los ultimos 7 dias", `${t.activos_pct} %`),
      // La cuarta tarjeta era "respondieron la encuesta". La encuesta se quito,
      // y esto mide lo mismo con un dato que la plataforma ya tiene: una guia
      // generada es alguien que llego hasta el final del recorrido.
      tarjetaDeMetrica(
        String(t.guias_generadas),
        "Guias generadas",
        `${t.eventos_registrados} eventos`,
      ),
    );

    for (const fila of datos.filas) cuerpo.append(filaDeAdopcion(fila));

  } catch (error) {
    if (error.manejado) return;
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 7;
    td.textContent = `No se pudo cargar: ${error.message}`;
    tr.append(td);
    cuerpo.append(tr);
  }
}

/* ───────── Tareas pendientes y entrega ───────── */

/*
 * La entrega es lo unico irreversible de la plataforma, y el riesgo de verdad no
 * es tecnico: es que alguien revise la tarea 3, cambie el selector a la tarea 4
 * y confirme creyendo que confirma lo que vio.
 *
 * Por eso lo revisado se guarda entero y se compara antes de confirmar. Cualquier
 * cambio en la tarea, el archivo o el comentario invalida la confirmacion y
 * obliga a revisar de nuevo. Es la clase de error que no se puede reparar
 * despues, asi que se previene antes.
 */
let entregaRevisada = null;

function peticionDeEntrega() {
  const opcion = $("#entrega-tarea").selectedOptions[0];
  if (!opcion?.value) return null;
  const [course_id, assignment_id] = opcion.value.split(":").map(Number);
  const archivo = $("#listado-subidos").querySelector("input[name=archivo]:checked")?.value || "";
  return {
    course_id,
    assignment_id,
    archivo,
    comentario: $("#entrega-comentario").value.trim(),
    tarea: opcion.textContent,
  };
}

function olvidarRevision() {
  entregaRevisada = null;
  ocultar($("#plan-entrega"));
  $("#fila-confirmar").hidden = true;
}

const mismaEntrega = (a, b) =>
  a && b &&
  a.course_id === b.course_id &&
  a.assignment_id === b.assignment_id &&
  a.archivo === b.archivo &&
  a.comentario === b.comentario;

/*
 * Los nombres de campo salen del MCP, no de lo que suene razonable en espanol.
 *
 * La primera version de esto adivinaba —`titulo`, `ramo`, `entregado`,
 * `puntos`— y no coincidia ni uno: el MCP devuelve `name`, `course`, `due_at`,
 * `points_possible` y `submitted_at` (`assignmentSummary` en su tools.mjs).
 * Cada tarjeta salia diciendo "Tarea undefined". Con la cookie vencida no se
 * podia ver, y por eso conviene que quede escrito de donde salen.
 */
function filaDePendiente(tarea) {
  const bloque = document.createElement("article");
  bloque.className = "card";

  const titulo = document.createElement("h3");
  titulo.textContent = tarea.name || `Tarea ${tarea.id}`;
  bloque.append(titulo);

  const detalle = document.createElement("p");
  detalle.className = "ayuda";
  const partes = [];
  if (tarea.course) partes.push(tarea.course);
  partes.push(tarea.due_at ? `vence ${fechaLegible(tarea.due_at)}` : "sin fecha declarada");
  if (tarea.submitted_at) partes.push(`ya entregada el ${fechaLegible(tarea.submitted_at)}`);
  if (tarea.points_possible != null) partes.push(`${tarea.points_possible} puntos`);
  detalle.textContent = partes.join(" · ");
  bloque.append(detalle);

  return bloque;
}

/** Canvas manda la fecha en ISO; en pantalla eso no lo lee nadie. */
function fechaLegible(iso) {
  const fecha = new Date(iso);
  if (Number.isNaN(fecha.getTime())) return iso;
  return fecha.toLocaleString("es-CL", {
    day: "numeric", month: "long", hour: "2-digit", minute: "2-digit",
  });
}

/** La clave es `tasks`, y es la que devuelve `canvas_list_active_tasks`. */
const listaDeTareas = datos => datos.tasks || [];

async function verPendientes() {
  const consulta = ++consultaPendientes;
  const usuario = estado.yo;
  const listado = $("#listado-pendientes");
  const estadoTexto = $("#estado-pendientes");
  ocultar($("#aviso-tareas"));
  listado.textContent = "Preguntándole a Canvas...";
  estadoTexto.textContent = "";

  try {
    const datos = await pedir("/api/pendientes");
    const tareas = listaDeTareas(datos);

    if (consulta === consultaPendientes && usuario === estado.yo) pintarResumenPendientes(tareas);
    pintarSubidos(datos.subidos || []);

    if (!tareas.length) {
      listado.replaceChildren();
      const vacio = document.createElement("p");
      vacio.className = "vacio";
      vacio.textContent = "Canvas no reporta tareas pendientes.";
      listado.append(vacio);
      $("#card-entrega").hidden = true;
      return;
    }

    listado.replaceChildren(...tareas.map(filaDePendiente));
    estadoTexto.textContent = `${tareas.length} pendiente${tareas.length === 1 ? "" : "s"}`;

    const selector = $("#entrega-tarea");
    selector.replaceChildren();
    for (const tarea of tareas) {
      if (!tarea.id || !tarea.course_id) continue;
      const opcion = document.createElement("option");
      opcion.value = `${tarea.course_id}:${tarea.id}`;
      // El ramo va en la etiqueta: hay tareas que se llaman "Tarea 1" en tres
      // ramos distintos, y el selector no muestra de cual es cada una.
      opcion.textContent = tarea.course
        ? `${tarea.name || `Tarea ${tarea.id}`} — ${tarea.course}`
        : tarea.name || `Tarea ${tarea.id}`;
      selector.append(opcion);
    }
    $("#card-entrega").hidden = selector.options.length === 0;
    olvidarRevision();
  } catch (error) {
    listado.replaceChildren();
    $("#card-entrega").hidden = true;
    // La cookie vencida es el caso comun y tiene remedio propio: decirlo asi
    // evita que alguien crea que no tiene tareas cuando lo que falta es entrar.
    if (error.estado === 401) {
      nota(
        $("#aviso-tareas"),
        "Tu sesion de Canvas vencio.",
        " Renuevala en «Cookie de Canvas» y vuelve a preguntar. Esto se lee de Canvas, no del vault.",
        "mala",
      );
      return;
    }
    avisoDeError($("#aviso-tareas"), "No se pudo leer tus pendientes", error);
  }
}

function pintarSubidos(subidos) {
  const caja = $("#listado-subidos");
  caja.replaceChildren();

  if (!subidos.length) {
    const vacio = document.createElement("p");
    vacio.className = "ayuda";
    vacio.textContent = "Todavia no subiste ningun archivo.";
    caja.append(vacio);
    return;
  }

  for (const [indice, archivo] of subidos.entries()) {
    /*
     * El boton va FUERA de la etiqueta, no dentro.
     *
     * Un boton anidado en un <label> hereda su comportamiento: pulsar "Quitar"
     * marcaba tambien el radio, y un lector de pantalla lee el texto del boton
     * como parte del nombre de la casilla.
     */
    const grupo = document.createElement("div");
    grupo.className = "fila";

    const etiqueta = document.createElement("label");
    etiqueta.className = "campo-inline";

    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "archivo";
    radio.value = archivo.archivo;
    if (indice === 0) radio.checked = true;
    radio.addEventListener("change", olvidarRevision);

    const texto = document.createElement("span");
    texto.textContent = `${archivo.archivo} (${Math.round(archivo.bytes / 1024)} KB)`;

    const quitar = document.createElement("button");
    quitar.type = "button";
    quitar.className = "boton suave";
    quitar.textContent = "Quitar";
    // Sin esto, con lector de pantalla los botones de la lista suenan todos
    // igual: "Quitar", "Quitar", "Quitar".
    quitar.setAttribute("aria-label", `Quitar ${archivo.archivo}`);
    quitar.addEventListener("click", async () => {
      try {
        await enviar("/api/entrega/olvidar", { archivo: archivo.archivo });
        const { subidos: quedan } = await pedir("/api/entrega/archivos");
        pintarSubidos(quedan);
        olvidarRevision();
      } catch (error) {
        avisoDeError($("#aviso-tareas"), "No se pudo quitar el archivo", error);
      }
    });

    etiqueta.append(radio, texto);
    grupo.append(etiqueta, quitar);
    caja.append(grupo);
  }
}

/** El archivo va en base64 dentro del JSON: ver el por que en entregas.mjs. */
const comoBase64 = archivo => new Promise((listo, falla) => {
  const lector = new FileReader();
  lector.onload = () => listo(String(lector.result).split(",")[1] || "");
  lector.onerror = () => falla(new Error("No se pudo leer el archivo."));
  lector.readAsDataURL(archivo);
});

async function subirArchivo() {
  const entrada = $("#entrega-archivo");
  const archivo = entrada.files?.[0];
  const boton = $("#subir-archivo");

  if (!archivo) {
    nota($("#aviso-tareas"), "Elige un archivo primero.", "", "mala");
    return;
  }

  boton.disabled = true;
  ocultar($("#aviso-tareas"));
  try {
    const contenido_base64 = await comoBase64(archivo);
    await enviar("/api/entrega/archivo", { nombre: archivo.name, contenido_base64 });
    const { subidos } = await pedir("/api/entrega/archivos");
    pintarSubidos(subidos);
    olvidarRevision();
    entrada.value = "";
    nota($("#aviso-tareas"), "Archivo subido.", " Todavia no se entrego nada: revisa y confirma abajo.");
  } catch (error) {
    avisoDeError($("#aviso-tareas"), "No se pudo subir el archivo", error);
  } finally {
    boton.disabled = false;
  }
}

/** Paso 1. Pregunta a Canvas y pinta lo que Canvas contesto, no lo que creemos. */
async function revisarEntrega() {
  const peticion = peticionDeEntrega();
  if (!peticion) {
    nota($("#aviso-tareas"), "Elige una tarea.", "", "mala");
    return;
  }
  if (!peticion.archivo) {
    nota($("#aviso-tareas"), "Sube un archivo y seleccionalo.", "", "mala");
    return;
  }

  const boton = $("#revisar-entrega");
  boton.disabled = true;
  $("#estado-entrega").textContent = "revisando contra Canvas...";
  olvidarRevision();

  try {
    const { plan } = await enviar("/api/entrega/revisar", peticion);
    entregaRevisada = peticion;

    const lineas = [
      `Tarea: ${plan?.tarea || plan?.assignment?.name || peticion.tarea}`,
      `Vence: ${plan?.vence || plan?.due_at || "sin fecha declarada"}`,
      `Envio previo: ${plan?.envio_previo || plan?.previous_submission || "ninguno"}`,
      `Archivo: ${peticion.archivo}`,
    ];
    if (peticion.comentario) lineas.push(`Comentario: ${peticion.comentario}`);

    nota(
      $("#plan-entrega"),
      "Esto es lo que se va a entregar:",
      ` ${lineas.join(" · ")}. Si algo no cuadra, cancela.`,
    );
    $("#fila-confirmar").hidden = false;
    $("#estado-entrega").textContent = "revisado, falta confirmar";
  } catch (error) {
    $("#estado-entrega").textContent = "";
    if (error.estado === 401) {
      nota($("#aviso-tareas"), "Tu sesion de Canvas vencio.", " Renuevala y vuelve a intentar.", "mala");
      return;
    }
    avisoDeError($("#aviso-tareas"), "No se pudo revisar la entrega", error);
  } finally {
    boton.disabled = false;
  }
}

/** Paso 2. Lo unico de esta plataforma que no se deshace. */
async function confirmarEntrega() {
  const ahora = peticionDeEntrega();

  if (!mismaEntrega(entregaRevisada, ahora)) {
    olvidarRevision();
    nota(
      $("#aviso-tareas"),
      "Cambio algo desde que revisaste.",
      " No se entrego nada. Revisa de nuevo para ver contra que tarea y con que archivo.",
      "mala",
    );
    return;
  }

  const boton = $("#confirmar-entrega");
  boton.disabled = true;
  $("#estado-entrega").textContent = "entregando en Canvas...";

  try {
    await enviar("/api/entrega", { ...ahora, confirmar: true });
    olvidarRevision();
    $("#estado-entrega").textContent = "";
    nota(
      $("#aviso-tareas"),
      "Entregado en Canvas.",
      " Revisalo en Canvas para verlo con tus propios ojos: desde aca no se puede deshacer.",
    );
    verPendientes();
  } catch (error) {
    $("#estado-entrega").textContent = "";
    avisoDeError($("#aviso-tareas"), "No se pudo entregar", error);
  } finally {
    boton.disabled = false;
  }
}

/* ───────── El composer de Estudiar ─────────
 *
 * Una sola barra para los dos modos. Lo que cambia entre "Preguntar" y "Armar
 * guia" no es la barra: es a que funcion llama el boton de enviar. Las dos leen
 * el mismo ramo y el mismo texto, porque las dos le preguntan al mismo material.
 *
 * El modelo NO se elige aqui. Cual corre lo decide PLATAFORMA_MODELO en el
 * servidor, asi que ponerlo en un desplegable seria ofrecer algo que la pantalla
 * no puede cumplir: se informa en la insignia y se acabo.
 */

/** En cual de los dos modos esta. */
let modoEstudiar = "preguntar";

/** El ramo elegido, para el chip, sin tener que abrir el menu. */
function pintarChipDeRamo() {
  const seleccion = $("#ramo-activo").selectedOptions[0];
  $("#titulo-ramo-estudio").textContent = seleccion?.value ? seleccion.textContent : "Elige un ramo en +";
}

/**
 * El chip de la sesion de Canvas.
 *
 * Sin sesion se puede seguir preguntando —el material esta en el disco— pero no
 * sincronizar, asi que no es un error: es un aviso con una salida. Por eso el
 * chip es un boton y lleva a la pantalla donde se pega la cookie.
 */
function pintarChipDeSesion(viva) {
  const chip = $("#chip-sesion");
  chip.hidden = Boolean(viva);
  if (!viva) chip.textContent = "sin sesion de Canvas · pegar cookie";
}

function abrirMenuComposer(abierto) {
  const menu = $("#menu-composer");
  menu.hidden = !abierto;
  $("#composer-mas").setAttribute("aria-expanded", String(abierto));
  if (abierto) $("#ramo-activo").focus({ preventScroll: true });
}

/** Cambia de modo. Lo unico que cambia es el verbo, no la barra. */
function ponerModoEstudiar(modo) {
  modoEstudiar = modo;
  for (const boton of document.querySelectorAll("[data-modo-estudiar]")) {
    const activo = boton.dataset.modoEstudiar === modo;
    boton.classList.toggle("activo", activo);
    boton.setAttribute("aria-selected", String(activo));
  }
  $("#vista-preguntar").hidden = modo !== "preguntar";
  $("#vista-guia").hidden = modo !== "guia";
  // Los campos de la portada solo tienen sentido para una guia.
  $("#opciones-de-guia").hidden = modo !== "guia";

  const campo = $("#composer-texto");
  campo.placeholder = modo === "guia"
    ? "Ej. Prepara una guía para la prueba 2"
    : "¿Qué quieres repasar?";
  const enviarComposer = $("#composer-enviar");
  enviarComposer.title = modo === "guia" ? "Armar guía" : "Enviar";
  enviarComposer.textContent = enviarComposer.title;
  ocultar($("#aviso-composer"));

  if (modo === "guia") cargarGuias();
  comprobarModelo();
}

/** Crece con el texto hasta el tope que fija el CSS, y no mas. */
function ajustarAlto(campo) {
  campo.style.height = "auto";
  campo.style.height = `${Math.min(campo.scrollHeight, 160)}px`;
}

function activarComposer() {
  $("#composer").addEventListener("submit", evento => {
    evento.preventDefault();
    if ($("#composer-enviar").disabled) return;
    if (modoEstudiar === "guia") armarGuia();
    else preguntar();
  });

  for (const boton of document.querySelectorAll("[data-modo-estudiar]")) {
    boton.addEventListener("click", () => ponerModoEstudiar(boton.dataset.modoEstudiar));
  }

  $("#composer-mas").addEventListener("click", () => abrirMenuComposer($("#menu-composer").hidden));
  $("#cerrar-menu-composer").addEventListener("click", () => {
    abrirMenuComposer(false);
    $("#composer-texto").focus();
  });

  $("#chip-sesion").addEventListener("click", () => irAPanel("cuenta"));

  $("#ramo-activo").addEventListener("change", () => {
    pintarChipDeRamo();
    mostrarConversacion();
    if (modoEstudiar === "preguntar") {
      ocultar($("#aviso-composer"));
      abrirMenuComposer(false);
      $("#composer-texto").focus();
    }
  });

  const campo = $("#composer-texto");
  campo.addEventListener("input", () => ajustarAlto(campo));
  campo.addEventListener("keydown", evento => {
    // Enter envia y Shift+Enter hace un salto de linea, que es lo que espera
    // cualquiera que haya usado un chat. El formulario se encarga del resto.
    if (evento.key === "Enter" && !evento.shiftKey && !evento.isComposing) {
      evento.preventDefault();
      $("#composer").requestSubmit();
    }
  });

  // Escape cierra el menu, no la pantalla.
  document.addEventListener("keydown", evento => {
    if (evento.key === "Escape" && !$("#menu-composer").hidden) {
      abrirMenuComposer(false);
      $("#composer-mas").focus();
    }
  });

  // Un clic fuera tambien lo cierra: un menu que solo se cierra por su propio
  // boton es un menu que se queda abierto.
  document.addEventListener("click", evento => {
    const menu = $("#menu-composer");
    if (menu.hidden) return;
    if (menu.contains(evento.target)) return;
    if ($("#composer-mas").contains(evento.target)) return;
    abrirMenuComposer(false);
  });
}

/* ───────── Armazon ───────── */

/** Cambia de panel como si se hubiera pulsado su boton en la barra lateral. */
function irAPanel(nombre) {
  const boton = document.querySelector(`.menu .nav-item[data-panel="${nombre}"]`);
  if (boton) boton.click();
}

function activarNavegacion() {
  for (const boton of document.querySelectorAll(".menu .nav-item[data-panel]")) {
    boton.addEventListener("click", () => {
      for (const otro of document.querySelectorAll(".menu .nav-item[data-panel]")) {
        otro.classList.remove("activa");
        // La clase pinta; aria-current es lo que se dice. Sin esto, con lector
        // de pantalla los nueve items suenan exactamente igual.
        otro.removeAttribute("aria-current");
      }
      for (const panel of document.querySelectorAll(".panel")) panel.hidden = true;
      boton.classList.add("activa");
      boton.setAttribute("aria-current", "page");
      $(`#panel-${boton.dataset.panel}`).hidden = false;
      if (boton.dataset.panel === "material") mostrarTablero();
      if (boton.dataset.panel === "usuarios") cargarUsuarios();
      if (boton.dataset.panel === "adopcion") cargarAdopcion();
      if (boton.dataset.panel === "estudiar") {
        comprobarModelo();
        pintarChipDeRamo();
        if (modoEstudiar === "guia") cargarGuias();
        // El campo recibe el foco al entrar: a esta pantalla se viene a
        // escribir, y hacer que ademas haya que pulsar el campo es un clic que
        // no aporta nada.
        $("#composer-texto").focus({ preventScroll: true });
      }
      if (boton.dataset.panel === "tareas") verPendientes();
    });
  }

  for (const boton of document.querySelectorAll("#modos button")) {
    boton.addEventListener("click", () => {
      estado.modo = boton.dataset.modo;
      ocultar($("#aviso-acceso"));
      pintarModoDeAcceso();
    });
  }
}

/**
 * El pliegue de la lateral.
 *
 * Se recuerda, porque quien la pliega es porque quiere el ancho para el chat o
 * el material, y volverla a abrir en cada carga seria deshacerle la decision.
 *
 * Plegada no deja iconos a proposito: este proyecto no tiene, y media palabra
 * cortada se lee peor que nada. Queda la tira con el boton.
 */
function activarPliegue() {
  const app = $("#app");
  const boton = $("#plegar");
  const guardado = localStorage.getItem("lateral");
  app.classList.toggle("plegada", guardado === "plegada");

  const pintar = () => {
    const abierta = !app.classList.contains("plegada");
    // La clase pinta; aria-expanded es lo que se dice. Sin esto, con lector de
    // pantalla el boton suena igual plegada que abierta.
    boton.setAttribute("aria-expanded", String(abierta));
  };
  pintar();

  boton.addEventListener("click", () => {
    const plegada = app.classList.toggle("plegada");
    localStorage.setItem("lateral", plegada ? "plegada" : "abierta");
    pintar();
  });
}

function activarTema() {
  const boton = $("#tema");
  const guardado = localStorage.getItem("tema");
  if (guardado) document.documentElement.dataset.theme = guardado;

  const pintar = () => {
    boton.textContent = document.documentElement.dataset.theme === "dark" ? "Modo claro" : "Modo oscuro";
  };
  pintar();

  boton.addEventListener("click", () => {
    const oscuro = document.documentElement.dataset.theme === "dark";
    document.documentElement.dataset.theme = oscuro ? "light" : "dark";
    localStorage.setItem("tema", oscuro ? "light" : "dark");
    pintar();
  });
}

/** Decide que pantalla se ve: la de acceso o la aplicacion. */
async function arrancar() {
  const estadoServidor = await pedir("/api/estado");
  estado.primerUsuario = !estadoServidor.hay_usuarios;

  if (!estadoServidor.autenticado) {
    estado.yo = null;
    $("#app").hidden = true;
    $("#acceso").hidden = false;
    pintarModoDeAcceso();
    return;
  }

  estado.yo = estadoServidor.usuario;
  $("#acceso").hidden = true;
  $("#app").hidden = false;

  $("#yo-nombre").textContent = estado.yo.nombre;
  $("#yo-correo").textContent = estado.yo.correo;
  $("#yo-rol").textContent = estado.yo.rol;
  $("#nav-usuarios").hidden = estado.yo.rol !== "admin";
  $("#nav-adopcion").hidden = estado.yo.rol !== "admin";

  const yo = await pedir("/api/yo");
  $("#ruta-cookie").textContent = yo.cookie.ruta;

  comprobarModelo();

  await cargarMaterial();
}

function inicio() {
  activarNavegacion();
  activarTema();
  activarPliegue();

  $("#form-acceso").addEventListener("submit", enviarAcceso);
  $("#salir").addEventListener("click", salir);
  $("#recargar").addEventListener("click", cargarMaterial);
  $("#buscar-ramo").addEventListener("input", filtrarRamos);
  $("#anio-ramos").addEventListener("change", filtrarRamos);
  $("#volver-al-tablero").addEventListener("click", () => {
    const seleccionado = $("#cursos").querySelector('[aria-current="true"]:not([hidden])');
    mostrarTablero();
    (seleccionado || $("#buscar-ramo")).focus();
  });
  $("#estudiar-este-ramo").addEventListener("click", () => {
    $("#ramo-activo").value = String(estado.ramoAbierto);
    ponerModoEstudiar("preguntar");
    mostrarConversacion();
    irAPanel("estudiar");
  });
  $("#buscar-material").addEventListener("input", filtrarMaterial);
  $("#tipo-material").addEventListener("change", filtrarMaterial);
  $("#sincronizar").addEventListener("click", sincronizar);
  $("#abrir-entregas").addEventListener("click", () => irAPanel("tareas"));
  activarComposer();
  $("#limpiar-chat").addEventListener("click", () => {
    const ramo = $("#ramo-activo").value;
    if (estado.chats.get(ramo)?.pendiente) return;
    estado.chats.delete(ramo);
    mostrarConversacion();
    ocultar($("#aviso-composer"));
    abrirMenuComposer(false);
  });
  $("#recargar-guias").addEventListener("click", cargarGuias);
  $("#guardar-cookie").addEventListener("click", guardarCookie);
  $("#probar-cookie").addEventListener("click", probarCookie);
  $("#crear-usuario").addEventListener("click", crearUsuario);

  $("#ver-pendientes").addEventListener("click", verPendientes);
  $("#subir-archivo").addEventListener("click", subirArchivo);
  $("#revisar-entrega").addEventListener("click", revisarEntrega);
  $("#confirmar-entrega").addEventListener("click", confirmarEntrega);
  $("#cancelar-entrega").addEventListener("click", () => {
    olvidarRevision();
    $("#estado-entrega").textContent = "";
    nota($("#aviso-tareas"), "Cancelado.", " No se entrego nada.");
  });
  // Cambiar la tarea o el comentario despues de revisar invalida la revision:
  // lo que se confirma tiene que ser exactamente lo que se vio.
  $("#entrega-tarea").addEventListener("change", olvidarRevision);
  $("#entrega-comentario").addEventListener("input", olvidarRevision);

  arrancar().catch(error => {
    $("#acceso").hidden = false;
    nota($("#aviso-acceso"), "No se pudo contactar al servidor", ` ${error.message}`, "mala");
  });
}

inicio();
