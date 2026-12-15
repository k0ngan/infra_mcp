"use strict";

const $ = selector => document.querySelector(selector);
const formulario = $("#busqueda");
const consulta = $("#consulta");
const filtros = { ramo: $("#ramo"), semestre: $("#semestre"), tipo: $("#tipo"), tema: $("#tema") };
const nombres = { ramo: "Ramos", semestre: "Semestres", tipo: "Tipos", tema: "Temas" };
const estado = $("#estado");
const lista = $("#recursos");
const tituloResultados = $("#resultados");
const anterior = $("#anterior");
const siguiente = $("#siguiente");
const volver = $("#volver-ramos");
const recargar = $("#recargar-cursos");
const LIMITES = { ramos: 9, archivos: 10 };
const ICONOS_POR_CODIGO = {
  FISC0001: ["speed", "fisica"],
  FISC8040: ["electric_bolt", "fisica"],
  INFB6063: ["graphic_eq", "computacion"],
  INFB6065: ["database", "computacion"],
  INFB6074: ["dns", "computacion"],
  INFB6075: ["bar_chart", "computacion"],
  MATC0006: ["view_in_ar", "matematica"],
  MATC8010: ["square_foot", "matematica"],
  MATC8030: ["functions", "matematica"],
  MATC8041: ["show_chart", "matematica"],
  MATC8050: ["calculate", "matematica"],
  MECB6040: ["settings", "fisica"],
};
const visor = $("#visor");
const pasarela = ["localhost", "127.0.0.1"].includes(location.hostname) && location.port === "8080"
  ? "http://127.0.0.1:8788" : "";
let peticion;
let demora;
let vistaActual = 0;

function elemento(etiqueta, texto, clase) {
  const nodo = document.createElement(etiqueta);
  nodo.textContent = texto;
  if (clase) nodo.className = clase;
  return nodo;
}

function tabla(sheets) {
  const panel = elemento("div", "", "hojas");
  const menu = elemento("label", "Hoja");
  const selector = document.createElement("select");
  const scroll = elemento("div", "", "tabla-scroll");
  menu.append(selector);
  panel.append(menu, scroll);
  selector.append(...sheets.map((sheet, i) => new Option(sheet.nombre, i)));
  const render = () => {
    const sheet = sheets[Number(selector.value)];
    const table = document.createElement("table");
    const rows = document.createElement("tbody");
    for (const row of sheet?.filas || []) {
      const tr = document.createElement("tr");
      tr.append(...row.map(cell => elemento("td", cell)));
      rows.append(tr);
    }
    table.append(rows);
    scroll.replaceChildren(table);
  };
  selector.addEventListener("change", render);
  render();
  return panel;
}

async function abrir(recurso) {
  const version = ++vistaActual;
  const contenido = $("#contenido-visor");
  $("#titulo-visor").textContent = recurso.titulo;
  $("#ramo-visor").textContent = recurso.asignatura;
  contenido.replaceChildren(elemento("p", "Cargando vista previa…", "visor-mensaje"));
  if (!visor.open) visor.showModal();
  try {
    if (recurso.visor === "imagen" || recurso.visor === "video") {
      const media = document.createElement(recurso.visor === "imagen" ? "img" : "video");
      media.src = recurso.url;
      if (recurso.visor === "imagen") media.alt = recurso.titulo;
      else media.controls = true;
      contenido.replaceChildren(media);
    } else if (recurso.visor === "pdf" || (recurso.url && !recurso.visor)) {
      const iframe = document.createElement("iframe");
      iframe.title = recurso.titulo;
      iframe.src = recurso.url;
      contenido.replaceChildren(iframe);
    } else if (recurso.texto) {
      contenido.replaceChildren(elemento("pre", recurso.texto, "texto"));
    } else {
      const respuesta = await fetch(recurso.url);
      if (!respuesta.ok) throw new Error("Vista previa no disponible");
      const vista = recurso.visor === "tabla" ? tabla(await respuesta.json())
        : elemento("pre", await respuesta.text(), "texto");
      if (version === vistaActual) contenido.replaceChildren(vista);
    }
  } catch {
    if (version === vistaActual) {
      contenido.replaceChildren(elemento("p", "No se pudo abrir el material. Inténtalo de nuevo.", "visor-mensaje"));
    }
  }
}

function filaArchivo(recurso, mostrarRamo) {
  const fila = elemento("li", "", "ficha archivo");
  const metadatos = [recurso.tipo, recurso.extension, ...(recurso.semestres || [recurso.semestre])].filter(Boolean);
  const detalle = elemento("div", "", "archivo-detalle");
  detalle.append(elemento("h3", recurso.titulo));
  if (mostrarRamo) metadatos.unshift(recurso.asignatura);
  detalle.append(elemento("p", metadatos.join(" · "), "metadatos"));
  const abrirBtn = elemento("button", "Abrir", "enlace-boton");
  abrirBtn.type = "button";
  abrirBtn.setAttribute("aria-label", `Abrir ${recurso.titulo}`);
  abrirBtn.addEventListener("click", () => abrir(recurso));
  fila.append(detalle, abrirBtn);
  return fila;
}

function urlPara(parametros) {
  const url = new URL(location.href);
  url.search = parametros.toString();
  url.hash = "";
  return url;
}

function vincular(enlace, parametros) {
  enlace.href = urlPara(parametros);
  enlace.addEventListener("click", evento => {
    if (evento.button || evento.metaKey || evento.ctrlKey || evento.shiftKey || evento.altKey) return;
    evento.preventDefault();
    navegar(parametros, { historial: true, enfocar: true });
  });
}

function iconoRamo(ramo) {
  const nombre = ramo.nombre.toLowerCase();
  const [simbolo, estilo] = ICONOS_POR_CODIGO[ramo.codigo]
    || (nombre.includes("grafos") ? ["hub", "computacion"] : null)
    || (nombre.startsWith("introducción") ? ["code", "computacion"] : null)
    || ["menu_book", "general"];
  const icono = elemento("span", simbolo, `simbolo icono-ramo icono-${estilo}`);
  icono.setAttribute("aria-hidden", "true");
  return icono;
}

function tarjetaRamo(ramo, parametros) {
  const ficha = elemento("li", "", "ficha");
  const enlace = elemento("a", "", "enlace-ramo");
  const encabezado = elemento("div", "", "encabezado-ramo");
  encabezado.append(elemento("h3", ramo.nombre), iconoRamo(ramo));
  enlace.append(encabezado);
  const detalle = [ramo.codigo, ramo.cantidad === 1 ? "1 material" : `${ramo.cantidad} materiales`];
  enlace.append(elemento("p", detalle.filter(Boolean).join(" · "), "metadatos"));
  if (ramo.semestres?.length) {
    const semestre = parametros.get("semestre");
    const periodos = semestre ? [semestre] : ramo.semestres;
    const etiqueta = periodos.length === 1 ? "Semestre" : "Semestres";
    enlace.append(elemento("p", `${etiqueta} ${periodos.join(" · ")}`, "semestre-ramo"));
  }
  if (ramo.descripcion) enlace.append(elemento("p", ramo.descripcion, "descripcion-ramo"));
  const destino = new URLSearchParams(parametros);
  destino.set("ramo", ramo.nombre);
  destino.delete("pagina");
  vincular(enlace, destino);
  ficha.append(enlace);
  return ficha;
}

function renderFiltros(valores, parametros) {
  for (const [key, select] of Object.entries(filtros)) {
    const options = [...valores[key]].sort((a, b) =>
      key === "semestre" ? b.localeCompare(a, "es") : a.localeCompare(b, "es"));
    select.length = 1;
    select.append(...options.map(option => new Option(option, option)));
    select.value = options.includes(parametros.get(key)) ? parametros.get(key) : "";
  }
}

function renderGrafo(relaciones, parametros) {
  $("#grafo").hidden = !relaciones.length;
  $("#grafo-centro").textContent = parametros.get("q") || parametros.get("ramo") || "Biblioteca UTEM";
  const ramas = $("#grafo-ramas");
  ramas.replaceChildren();
  for (const [key, nombre] of Object.entries(nombres)) {
    const nodos = relaciones.filter(relacion => relacion.filtro === key);
    if (!nodos.length) continue;
    const rama = elemento("section", "", "rama");
    rama.append(elemento("h3", nombre));
    for (const { valor, cantidad } of nodos) {
      const btn = elemento("button", `${valor} · ${cantidad}`, "nodo-grafo");
      const activo = parametros.get(key) === valor;
      btn.type = "button";
      btn.setAttribute("aria-pressed", String(activo));
      btn.addEventListener("click", () => {
        filtros[key].value = activo ? "" : valor;
        buscar();
      });
      rama.append(btn);
    }
    ramas.append(rama);
  }
}

function seleccion() {
  const parametros = new URLSearchParams();
  const q = consulta.value.trim();
  if (q) parametros.set("q", q);
  for (const [key, select] of Object.entries(filtros)) {
    if (select.value) parametros.set(key, select.value);
  }
  return parametros;
}

async function resultados(parametros, enfocar = false) {
  peticion?.abort();
  const actual = new AbortController();
  peticion = actual;
  const request = new URLSearchParams(parametros);
  request.delete("pagina");
  const pagina = numeroPagina(parametros);
  const ramo = parametros.get("ramo");
  const consultaGlobal = Boolean(parametros.get("q"));
  const porRamos = !ramo && !consultaGlobal;
  const vista = porRamos ? "ramos" : "archivos";
  const limite = LIMITES[vista];
  request.set("vista", vista);
  request.set("desde", (pagina - 1) * limite);
  anterior.disabled = true;
  siguiente.disabled = true;
  try {
    const respuesta = await fetch(`${pasarela}/biblioteca/busqueda?${request}`, { signal: actual.signal });
    if (!respuesta.ok) throw new Error("Índice no disponible");
    const data = await respuesta.json();
    if (actual.signal.aborted) return;
    const paginas = Math.max(1, Math.ceil(data.total / limite));
    if (pagina > paginas) {
      parametros.set("pagina", paginas);
      navegar(parametros);
      return;
    }
    renderFiltros(data.opciones, parametros);
    filtros.ramo.closest("label").hidden = !consultaGlobal;
    filtros.tipo.closest("label").hidden = porRamos;
    filtros.tema.closest("label").hidden = !consultaGlobal;
    renderGrafo(consultaGlobal ? data.relaciones : [], parametros);
    tituloResultados.textContent = porRamos ? "Cursos sincronizados" : ramo || "Resultados de búsqueda";
    document.body.classList.toggle("viendo-ramo", Boolean(ramo));
    const areaBusqueda = $(ramo ? "#busqueda-ramo" : "#busqueda-general");
    if (formulario.parentElement !== areaBusqueda) areaBusqueda.append(formulario);
    $("#etiqueta-consulta").textContent = ramo ? `Buscar en ${ramo}` : "Buscar material";
    consulta.placeholder = ramo ? "Ej. guía, práctica o prueba" : "Ej. prueba base de datos";
    volver.hidden = porRamos;
    const destino = new URLSearchParams();
    if (parametros.has("semestre")) destino.set("semestre", parametros.get("semestre"));
    volver.href = urlPara(destino);
    lista.classList.toggle("ramos", porRamos);
    lista.classList.toggle("archivos", !porRamos);
    lista.replaceChildren(...(porRamos
      ? data.ramos.map(item => tarjetaRamo(item, parametros))
      : data.recursos.map(item => filaArchivo(item, !ramo))));
    const unidad = porRamos ? "ramo" : "material";
    const plural = porRamos ? "ramos" : "materiales";
    const mensajeSinResultados = !data.opciones.ramo.length ? "Todavía no hay materiales docentes verificados en la biblioteca."
      : porRamos ? "No hay ramos para este filtro." : "No encontramos material para esta búsqueda.";
    estado.textContent = data.total === 0 ? mensajeSinResultados
      : data.total === 1 ? `1 ${unidad}`
        : `${(pagina - 1) * limite + 1}–${Math.min(pagina * limite, data.total)} de ${data.total} ${plural}`;
    $("#paginacion").hidden = paginas <= 1;
    $("#pagina").textContent = `Página ${pagina} de ${paginas}`;
    anterior.disabled = pagina === 1;
    siguiente.disabled = pagina >= paginas;
    if (enfocar) {
      tituloResultados.focus({ preventScroll: true });
      tituloResultados.scrollIntoView({ block: "start" });
    }
  } catch (error) {
    if (!actual.signal.aborted) estado.textContent = "El índice no está disponible. Intenta nuevamente.";
  }
}

function numeroPagina(parametros) {
  const pagina = Number(parametros.get("pagina"));
  return Number.isSafeInteger(pagina) && pagina > 0 ? Math.min(pagina, 100001) : 1;
}

function navegar(parametros, { historial = false, enfocar = false, sincronizarConsulta = true } = {}) {
  history[historial ? "pushState" : "replaceState"](null, "", urlPara(parametros));
  if (sincronizarConsulta) consulta.value = parametros.get("q") || "";
  resultados(parametros, enfocar);
}

function buscar(evento) {
  evento?.preventDefault();
  clearTimeout(demora);
  navegar(seleccion(), { sincronizarConsulta: false });
}

formulario.addEventListener("submit", buscar);
consulta.addEventListener("input", () => {
  clearTimeout(demora);
  demora = setTimeout(buscar, 230);
});
for (const select of Object.values(filtros)) select.addEventListener("change", buscar);
for (const [boton, paso] of [[anterior, -1], [siguiente, 1]]) {
  boton.addEventListener("click", () => {
    const parametros = new URLSearchParams(location.search);
    parametros.set("pagina", numeroPagina(parametros) + paso);
    navegar(parametros, { historial: true, enfocar: true });
  });
}
volver.addEventListener("click", evento => {
  if (evento.button || evento.metaKey || evento.ctrlKey || evento.shiftKey || evento.altKey) return;
  evento.preventDefault();
  navegar(new URL(volver.href).searchParams, { historial: true, enfocar: true });
});
window.addEventListener("popstate", cargarCatalogo);
recargar.addEventListener("click", async () => {
  recargar.disabled = true;
  estado.textContent = "Actualizando catálogo…";
  try {
    await cargarCatalogo();
  } finally {
    recargar.disabled = false;
  }
});
$("#cerrar-visor").addEventListener("click", () => visor.close());
visor.addEventListener("close", () => {
  vistaActual++;
  $("#contenido-visor").replaceChildren();
});

function cargarCatalogo() {
  const parametros = new URLSearchParams(location.search);
  consulta.value = parametros.get("q") || "";
  return resultados(parametros);
}

const aporteStatus = $("#estado-aporte");
const acceso = $("#acceso-aporte");
const ingreso = $("#iniciar-aporte");
const registro = $("#registrar-aporte");
const conectar = $("#conectar-canvas");
const elegir = $("#elegir-ramos");
const confirmar = $("#confirmar-aporte");
let poll;

async function solicitud(accion, datos) {
  const respuesta = await fetch(`/biblioteca/aportes/${accion}`, datos === undefined ? { cache: "no-store" } : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(datos),
  });
  const data = await respuesta.json();
  if (!respuesta.ok) throw new Error(data.error || "No se pudo completar el aporte.");
  return data;
}

function mostrarSesion(sesion) {
  clearTimeout(poll);
  const abierta = Boolean(sesion.correo);
  acceso.hidden = abierta;
  $("#titulo-aportes").textContent = abierta ? "Aporta a la biblioteca" : "Tu cuenta en la biblioteca";
  $("#enlace-aportes").textContent = abierta ? "Aportar material" : "Iniciar sesión";
  $("#flujo-aporte").hidden = !abierta;
  if (!abierta) return;
  $("#cuenta-aporte").textContent = sesion.correo;
  const trabajando = ["revisando", "importando"].includes(sesion.etapa);
  $("#terminos-pendientes").hidden = sesion.acepta_terminos;
  conectar.hidden = !sesion.acepta_terminos || trabajando || sesion.puede_aportar;
  elegir.hidden = !sesion.acepta_terminos || trabajando || !sesion.puede_aportar;
  $("#salir-aporte").disabled = trabajando;
  $("#desconectar-aporte").hidden = trabajando || !sesion.puede_aportar;
  const cursos = $("#cursos-aporte");
  const marcados = new Set([...cursos.querySelectorAll(":checked")].map(input => input.value));
  cursos.replaceChildren(...sesion.cursos.map(curso => {
    const label = elemento("label", "", "casilla");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.name = "curso";
    input.value = curso.id;
    input.checked = marcados.has(input.value);
    label.append(input, document.createTextNode(curso.nombre));
    return label;
  }));
  const plan = $("#plan-aporte");
  plan.hidden = sesion.etapa !== "plan";
  if (!plan.hidden) {
    $("#detalle-aporte").replaceChildren(...sesion.plan.map(item => {
      const detalle = document.createElement("details");
      detalle.append(elemento("summary", item.curso.nombre));
      if (item.error) detalle.append(elemento("p", item.error));
      else {
        detalle.append(elemento("p", `Carpeta ${item.carpeta}`));
        const rutas = elemento("ul", "", "rutas-aporte");
        for (const ruta of item.rutas || []) {
          rutas.append(elemento("li", typeof ruta === "string" ? ruta : ruta.ruta || ruta.path || ""));
        }
        if (rutas.childElementCount) detalle.append(rutas);
        else detalle.append(elemento("p", "Los materiales conocidos ya están en el archivo. La importación revisará los adjuntos nuevos o actualizados."));
      }
      return detalle;
    }));
    $("#autorizar-aporte").disabled = !sesion.plan.some(item => !item.error);
    $("#autorizar-aporte").checked = false;
    confirmar.disabled = true;
    aporteStatus.textContent = "La revisión está lista.";
  }
  if (trabajando) {
    const { hechos, total, actual } = sesion.avance;
    aporteStatus.textContent = `${sesion.etapa === "revisando" ? "Revisando" : "Importando"} ${hechos} de ${total} ramos. ${actual || ""}`;
    poll = setTimeout(() => solicitud("sesion").then(mostrarSesion).catch(errorAporte), 2500);
  } else if (sesion.etapa === "terminado") {
    const correctos = sesion.resultado.filter(item => !item.error);
    const fallos = sesion.avance.total - correctos.length;
    const incidencias = correctos.reduce((total, item) => total + item.incidencias, 0);
    aporteStatus.textContent = correctos.length
      ? `Gracias por aportar. Se revisaron ${correctos.length} ramos y se incorporará el material nuevo. ${fallos ? `${fallos} ramos quedaron pendientes. ` : ""}${incidencias ? `Quedaron ${incidencias} consultas o archivos pendientes.` : ""}`
      : "No se pudo importar el material. Vuelve a conectar Canvas para intentarlo de nuevo.";
    if (correctos.length) cargarCatalogo();
  }
}

function errorAporte(error) {
  aporteStatus.textContent = error.message || "No se pudo completar el aporte.";
}

async function accionAporte(button, tarea) {
  button.disabled = true;
  try {
    const sesion = await tarea();
    if (sesion) mostrarSesion(sesion);
  } catch (error) {
    errorAporte(error);
  } finally {
    if (button !== confirmar) button.disabled = false;
    else actualizarAutorizacion();
  }
}

function formularioCuenta(crear) {
  ingreso.hidden = crear;
  registro.hidden = !crear;
  (crear ? $("#correo-registro") : $("#correo-entrada")).focus();
}

$("#ver-registro").addEventListener("click", () => {
  aporteStatus.textContent = "";
  formularioCuenta(true);
});
$("#ver-ingreso").addEventListener("click", () => {
  aporteStatus.textContent = "";
  formularioCuenta(false);
});

registro.addEventListener("submit", evento => {
  evento.preventDefault();
  const datos = {
    correo: $("#correo-registro").value,
    clave: $("#clave-registro").value,
    confirmacion: $("#clave-confirmacion").value,
    acepta_terminos: true,
  };
  if (datos.clave !== datos.confirmacion) {
    aporteStatus.textContent = "Las claves no coinciden.";
    $("#clave-confirmacion").focus();
    return;
  }
  accionAporte(evento.submitter, async () => {
    await solicitud("registrar", datos);
    registro.reset();
    $("#correo-entrada").value = datos.correo;
    formularioCuenta(false);
    aporteStatus.textContent = "Cuenta registrada. Ingresa con tu correo y clave.";
  });
});

ingreso.addEventListener("submit", evento => {
  evento.preventDefault();
  const datos = { correo: $("#correo-entrada").value, clave: $("#clave-entrada").value };
  accionAporte(evento.submitter, async () => {
    const sesion = await solicitud("entrar", datos);
    $("#clave-entrada").value = "";
    aporteStatus.textContent = sesion.acepta_terminos
      ? "Sesión iniciada. Ya puedes conectar Canvas para aportar."
      : "Sesión iniciada. Acepta los términos para aportar.";
    return sesion;
  });
});

$("#aceptar-terminos").addEventListener("click", evento => {
  accionAporte(evento.currentTarget, async () => {
    const sesion = await solicitud("aceptar-terminos", { acepta_terminos: true });
    aporteStatus.textContent = "Términos aceptados. Ya puedes conectar Canvas.";
    return sesion;
  });
});

conectar.addEventListener("submit", evento => {
  evento.preventDefault();
  const campo = $("#cookie-aporte");
  const datos = { cookie: campo.value };
  campo.value = "";
  aporteStatus.textContent = "Verificando tu sesión de Canvas…";
  accionAporte(evento.submitter, async () => {
    const sesion = await solicitud("canvas", datos);
    aporteStatus.textContent = "Canvas conectado. Elige qué ramos quieres compartir.";
    return sesion;
  });
});
elegir.addEventListener("submit", evento => {
  evento.preventDefault();
  const cursos = new FormData(elegir).getAll("curso").map(Number);
  accionAporte(evento.submitter, () => solicitud("revisar", { cursos }));
});
function actualizarAutorizacion() {
  const permiso = $("#autorizar-aporte");
  confirmar.disabled = permiso.disabled || !permiso.checked;
}

$("#autorizar-aporte").addEventListener("change", actualizarAutorizacion);
confirmar.addEventListener("click", () => accionAporte(confirmar, () => solicitud("confirmar", { autoriza_publicacion: true })));
$("#desconectar-aporte").addEventListener("click", evento => {
  accionAporte(evento.currentTarget, async () => {
    const sesion = await solicitud("desconectar", {});
    aporteStatus.textContent = "Canvas desconectado.";
    return sesion;
  });
});
$("#salir-aporte").addEventListener("click", evento => {
  accionAporte(evento.currentTarget, async () => {
    const sesion = await solicitud("salir", {});
    aporteStatus.textContent = "Sesión cerrada.";
    return sesion;
  });
});

if (["localhost", "127.0.0.1"].includes(location.hostname) && location.port === "8788") {
  const plataforma = new URL("/", location.origin);
  plataforma.port = "8080";
  $("#volver-estudio").href = plataforma.href;
}

if (pasarela) {
  $("#enlace-aportes").href = "http://127.0.0.1:8788/#aportar";
  acceso.hidden = true;
  const enlace = elemento("a", "Ir al ingreso de la biblioteca");
  enlace.href = $("#enlace-aportes").href;
  aporteStatus.replaceChildren(enlace);
} else {
  solicitud("sesion").then(mostrarSesion).catch(errorAporte);
}
cargarCatalogo();
