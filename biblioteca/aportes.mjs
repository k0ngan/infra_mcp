import http from "node:http";
import { randomBytes } from "node:crypto";
import { createHandler } from "./mcp/src/server.mjs";
import { loadConfig } from "./mcp/src/config.mjs";
import { acceptTerms, authenticate, privacyRequest, recordContribution, recordVerification,
  registerAccount, TERMS_VERSION, text } from "./cuentas.mjs";
import { avisarSolicitud } from "./avisos.mjs";

const sessions = new Map();
const attempts = new Map();
const ACCOUNT_AGE = 8 * 60 * 60 * 1000;
const CANVAS_AGE = 45 * 60 * 1000;
const VALID_EMAIL = /^[a-z0-9.!#$%&'*+/=?^_\x60{|}~-]+@utem\.cl$/;
const PRIVACY_TYPES = new Set(["acceso", "correccion", "eliminacion", "retiro", "otro"]);
const ALLOWED = new Set(["canvas_test_connection", "canvas_list_courses", "canvas_sync_course"]);
const ROOT = "/biblioteca/aportes";
let activeWriter = false;
let connecting = 0;
let hashing = 0;

function respond(res, status, data, cookie) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...(cookie ? { "set-cookie": cookie } : {}),
  });
  res.end(JSON.stringify(data));
}

function problem(status, message) {
  return Object.assign(new Error(message), { status });
}

async function body(req) {
  if (!req.headers["content-type"]?.startsWith("application/json")) throw problem(415, "Formato inválido.");
  const data = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > 20000) throw problem(413, "La solicitud es demasiado grande.");
    data.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(data).toString("utf8"));
  } catch {
    throw problem(400, "Solicitud inválida.");
  }
}

function checkOrigin(req) {
  const raw = req.headers.origin;
  let origin;
  try { origin = new URL(raw); } catch { throw problem(403, "Origen inválido."); }
  const loopback = ["localhost", "127.0.0.1"].includes(origin.hostname);
  if (origin.host !== req.headers.host || req.headers["sec-fetch-site"] === "cross-site"
      || (origin.protocol !== "https:" && !(loopback && origin.protocol === "http:"))) {
    throw problem(403, "Usa la biblioteca desde su dirección HTTPS.");
  }
  return origin.protocol === "https:";
}

function sessionCookie(id, secure) {
  return `utem_aporte=${id}; Path=${ROOT}; HttpOnly; SameSite=Strict; Max-Age=${id ? ACCOUNT_AGE / 1000 : 0}${secure ? "; Secure" : ""}`;
}

function cookieId(req) {
  return req.headers.cookie?.match(/(?:^|;\s*)utem_aporte=([a-f0-9]{64})(?:;|$)/)?.[1];
}

function readOnlyHandler(cookie) {
  const expiration = AbortSignal.timeout(CANVAS_AGE);
  const config = loadConfig({
    CANVAS_BASE_URL: process.env.CANVAS_BASE_URL,
    CANVAS_COOKIE_HEADER: cookie,
    CANVAS_VAULT_DIR: "/aportes",
    CANVAS_TERM_FOLDER: "false",
  });
  const handler = createHandler(config, (url, options) => {
    if ((options?.method || "GET") !== "GET") throw new Error("Canvas es de solo lectura.");
    const signal = options?.signal ? AbortSignal.any([options.signal, expiration]) : expiration;
    return fetch(url, { ...options, signal });
  });
  return async (name, args = {}) => {
    if (!ALLOWED.has(name)) throw new Error("Herramienta no permitida.");
    const response = await handler({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    if (response.result?.isError) {
      const detail = response.result.content?.[0]?.text || "";
      const expired = /\b(?:401|403)\b/.test(detail);
      throw problem(expired ? 401 : 502, expired ? "Canvas rechazó la sesión. Revisa la cookie." : "Canvas no pudo completar la consulta.");
    }
    return response.result.structuredContent;
  };
}

function snapshot(session) {
  if (session.call && session.canvasExpires <= Date.now() && !busy(session)) clearCanvas(session);
  return { correo: session.account.correo, acepta_terminos: session.account.terminos === TERMS_VERSION, cursos: session.courses,
    etapa: session.stage, avance: session.progress,
    plan: session.plan, resultado: session.result, puede_aportar: Boolean(session.call) };
}

function busy(session) {
  return session?.connecting || ["revisando", "importando"].includes(session?.stage);
}

function clearCanvas(session) {
  Object.assign(session, { courses: [], stage: "cuenta", call: null, canvasExpires: 0,
    progress: null, plan: null, result: null });
}

function rateLimit(req, section, maximum, duration) {
  // La IP del cliente, y de una fuente en la que se pueda confiar.
  //
  // Antes era `cf-connecting-ip` a secas, y nginx reenvia esa cabecera TAL CUAL
  // la manda quien llama. Por el tunel esta bien —Cloudflare la sobrescribe—,
  // pero pegandole directo al puerto cualquiera la inventaba y estrenaba cupo en
  // cada intento, o sea que el limite no limitaba nada.
  //
  // Ahora nginx manda tambien X-Origen-Real con $remote_addr, que el cliente no
  // puede falsear. La de Cloudflare se acepta solo si el origen es el tunel; si
  // no, manda la de verdad.
  const origen = req.headers["x-origen-real"] || req.socket.remoteAddress;
  const porElTunel = Boolean(req.headers["cf-connecting-ip"]) && origen !== req.socket.remoteAddress;
  const ip = porElTunel ? req.headers["cf-connecting-ip"] : origen;
  const key = `${section}:${ip}`;
  const now = Date.now();
  const previous = attempts.get(key);
  const item = previous?.until > now ? previous : { count: 0, until: now + duration };
  if (item.count >= maximum || (!previous && attempts.size >= 5000)) {
    throw problem(429, "Hubo demasiados intentos. Vuelve a intentarlo más tarde.");
  }
  item.count++;
  attempts.set(key, item);
}

setInterval(() => {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (session.expires < now && !busy(session)) sessions.delete(id);
    else if (session.call && session.canvasExpires < now && !busy(session)) clearCanvas(session);
  }
  for (const [address, attempt] of attempts) {
    if (attempt.until < now) attempts.delete(address);
  }
}, 60_000).unref();

async function accountAccess(req, res, secure, register) {
  rateLimit(req, register ? "registro" : "acceso", register ? 4 : 12, 10 * 60_000);
  const input = await body(req);
  const password = typeof input?.clave === "string" ? input.clave : "";
  const email = text(input?.correo).toLowerCase();
  const length = Buffer.byteLength(password);
  if (!VALID_EMAIL.test(email) || email.length > 180 || [...password].length < 12 || length > 256) {
    throw problem(register ? 400 : 401, register
      ? "Usa tu correo @utem.cl y una clave de al menos 12 caracteres."
      : "Correo o clave incorrectos.");
  }
  if (register) {
    if (input?.confirmacion !== password) throw problem(400, "Las claves no coinciden.");
    if (input?.acepta_terminos !== true) throw problem(400, "Acepta los términos y condiciones para aportar.");
  }
  if (hashing >= 4) throw problem(429, "Hay varios accesos en curso. Intenta de nuevo.");
  hashing++;
  try {
    if (register) {
      if (!await registerAccount(email, password)) throw problem(409, "Este correo ya tiene una cuenta. Usa Ingresar.");
      return respond(res, 201, { registro: true });
    }
    const account = await authenticate(email, password);
    if (!account) throw problem(401, "Correo o clave incorrectos.");
    const old = cookieId(req);
    if (busy(sessions.get(old))) throw problem(409, "Espera a que termine el aporte en curso.");
    if (!sessions.has(old) && sessions.size >= 500) throw problem(429, "Hay varias sesiones activas. Intenta más tarde.");
    const id = randomBytes(32).toString("hex");
    const session = { account, expires: Date.now() + ACCOUNT_AGE };
    clearCanvas(session);
    sessions.delete(old);
    sessions.set(id, session);
    return respond(res, 200, snapshot(session), sessionCookie(id, secure));
  } finally {
    hashing--;
  }
}

async function connectCanvas(req, res, session) {
  rateLimit(req, "canvas", 6, 120_000);
  const input = await body(req);
  const cookie = text(input?.cookie);
  if (sessions.get(cookieId(req)) !== session || session.expires <= Date.now()) {
    throw problem(401, "Inicia sesión en la biblioteca.");
  }
  if (!cookie || /[\r\n]/.test(cookie) || Buffer.byteLength(cookie) > 16384) {
    throw problem(400, "Pega el valor de la cookie de Canvas en una sola línea.");
  }
  if (connecting >= 4) throw problem(429, "Hay varias conexiones a Canvas. Intenta más tarde.");
  if (busy(session)) throw problem(409, "Hay un aporte en curso.");
  session.connecting = true;
  connecting++;
  try {
    const call = readOnlyHandler(cookie);
    const user = await call("canvas_test_connection", { include_email: true });
    if (text(user.email).toLowerCase() !== session.account.correo) {
      throw problem(403, "Canvas debe confirmar ese mismo correo institucional en tu perfil.");
    }
    const index = await call("canvas_list_courses", { dry_run: true });
    const courses = index.cursos.filter(course => Number.isSafeInteger(course.id))
      .map(course => ({ id: course.id, nombre: course.name, codigo: course.code }));
    await recordVerification(session.account.usuario);
    clearCanvas(session);
    Object.assign(session, { courses, call, canvasExpires: Date.now() + CANVAS_AGE, stage: "cursos" });
    return respond(res, 200, snapshot(session));
  } finally {
    session.connecting = false;
    connecting--;
  }
}

async function receivePrivacyRequest(req, res) {
  rateLimit(req, "privacidad", 3, 30 * 60_000);
  const input = await body(req);
  const correo = text(input?.correo);
  const tipo = text(input?.tipo);
  const detalle = text(input?.detalle);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo) || correo.length > 180
      || !PRIVACY_TYPES.has(tipo) || detalle.length < 10 || detalle.length > 2000) {
    throw problem(400, "Indica un correo de contacto, el tipo de solicitud y un detalle de 10 a 2000 caracteres.");
  }
  // Primero la base, despues el aviso, y en ese orden. `privacyRequest` lanza
  // si la fila no quedo guardada, asi que si se llega a la linea siguiente la
  // solicitud ya existe y el folio que se devuelve sirve para buscarla.
  const folio = await privacyRequest(correo, tipo, detalle);
  // Sin `await`: el correo tarda, y la pantalla no tiene por que esperarlo. Si
  // falla, queda en el log y la solicitud sigue en la base. Ver avisos.mjs.
  avisarSolicitud({ folio, correo, tipo, detalle });
  return respond(res, 201, { folio });
}

function run(session, selected, dryRun) {
  session.stage = dryRun ? "revisando" : "importando";
  session.progress = { total: selected.length, hechos: 0 };
  session.result = null;
  const call = session.call;
  return (async () => {
    const processed = [];
    try {
      for (const course of selected) {
        if (Math.min(session.expires, session.canvasExpires) < Date.now()) break;
        session.progress.actual = course.nombre;
        try {
          const result = await call("canvas_sync_course", {
            course_id: course.id, download_files: true, dry_run: dryRun, library_material_only: true,
          });
          const plan = result.vault?.rutas || [];
          if (result.indice_biblioteca) plan.push(result.indice_biblioteca, "Canvas/.biblioteca-objetos/");
          processed.push({
            curso: course, carpeta: result.carpeta, rutas: dryRun ? plan : undefined,
            descargas: result.descargas || 0,
            incidencias: (result.vault?.avisos?.length || 0) + (result.errores?.length || 0),
          });
        } catch (error) {
          processed.push({ curso: course, error: error.status ? error.message : "No se pudo leer el ramo." });
          if (error.status === 401) break;
        } finally {
          session.progress.hechos++;
        }
      }
    } finally {
      if (dryRun) {
        session.plan = processed;
        session.stage = "plan";
      } else {
        session.result = processed;
        session.call = null;
        session.stage = "terminado";
        session.canvasExpires = 0;
        activeWriter = false;
      }
    }
  })();
}

http.createServer(async (req, res) => {
  try {
    if (req.url === `${ROOT}/sesion` && req.method === "GET") {
      const session = sessions.get(cookieId(req));
      return respond(res, 200, session && session.expires >= Date.now() ? snapshot(session) : {});
    }
    if (req.method !== "POST") throw problem(404, "Ruta desconocida.");
    const secure = checkOrigin(req);
    if (req.url === `${ROOT}/registrar`) return await accountAccess(req, res, secure, true);
    if (req.url === `${ROOT}/entrar`) return await accountAccess(req, res, secure, false);
    if (req.url === `${ROOT}/privacidad`) return await receivePrivacyRequest(req, res);
    const id = cookieId(req);
    const session = sessions.get(id);
    if (!session || session.expires < Date.now()) throw problem(401, "Inicia sesión en la biblioteca.");
    if (busy(session)) throw problem(409, "Hay un aporte en curso.");
    if (req.url === `${ROOT}/salir`) {
      sessions.delete(id);
      return respond(res, 200, {}, sessionCookie("", secure));
    }
    if (req.url === `${ROOT}/aceptar-terminos`) {
      if ((await body(req))?.acepta_terminos !== true) throw problem(400, "Acepta los términos y condiciones para aportar.");
      if (sessions.get(id) !== session || session.expires <= Date.now()) throw problem(401, "Inicia sesión en la biblioteca.");
      session.account.terminos = await acceptTerms(session.account.usuario);
      return respond(res, 200, snapshot(session));
    }
    if (session.account.terminos !== TERMS_VERSION) throw problem(403, "Acepta los términos y condiciones para aportar.");
    if (req.url === `${ROOT}/canvas`) return await connectCanvas(req, res, session);
    if (req.url === `${ROOT}/desconectar`) {
      clearCanvas(session);
      return respond(res, 200, snapshot(session));
    }
    if (session.call && session.canvasExpires <= Date.now()) clearCanvas(session);
    if (!session.call) throw problem(400, "Conecta tu sesión de Canvas para aportar.");
    if (req.url === `${ROOT}/revisar`) {
      const input = await body(req);
      if (sessions.get(id) !== session || session.expires <= Date.now()) throw problem(401, "Inicia sesión en la biblioteca.");
      if (busy(session)) throw problem(409, "Hay un aporte en curso.");
      if (!session.call || session.canvasExpires <= Date.now()) throw problem(400, "Conecta tu sesión de Canvas para aportar.");
      if (!Array.isArray(input?.cursos)) throw problem(400, "Elige los ramos que vas a aportar.");
      const selected = session.courses.filter(course => input.cursos.includes(course.id));
      if (!selected.length) throw problem(400, "Elige al menos un ramo.");
      session.plan = null;
      void run(session, selected, true);
      return respond(res, 202, snapshot(session));
    }
    if (req.url === `${ROOT}/confirmar` && session.stage === "plan") {
      if ((await body(req))?.autoriza_publicacion !== true) throw problem(400, "Confirma el permiso para publicar el material.");
      if (sessions.get(id) !== session || session.expires <= Date.now()) throw problem(401, "Inicia sesión en la biblioteca.");
      if (busy(session)) throw problem(409, "Hay un aporte en curso.");
      if (session.stage !== "plan" || !session.call || session.canvasExpires <= Date.now()) {
        throw problem(409, "Vuelve a revisar el aporte.");
      }
      const selected = session.plan.filter(item => !item.error).map(item => item.curso);
      if (!selected.length) throw problem(400, "No hay ramos que se puedan importar.");
      if (activeWriter) throw problem(409, "Otro aporte se está guardando. Puedes reintentar en un momento.");
      await recordContribution(session.account.usuario, selected.length);
      activeWriter = true;
      void run(session, selected, false);
      return respond(res, 202, snapshot(session));
    }
    throw problem(404, "Ruta desconocida.");
  } catch (error) {
    respond(res, error.status || 500, { error: error.status ? error.message : "No se pudo completar el aporte." });
  }
}).listen(8091, "0.0.0.0");
