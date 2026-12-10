/**
 * Autenticacion, al modo del proyecto ODS: correo y contrasena, sesion de
 * servidor y roles.
 *
 * Dos diferencias con ODS, y las dos son a proposito:
 *
 *   - ODS usa bcrypt por passlib. Aca el proyecto no tiene dependencias, asi
 *     que la contrasena se deriva con **scrypt**, que viene en el nucleo de
 *     Node y es una funcion de derivacion dura en memoria, igual de defendible
 *     que bcrypt para esto. Lo que NO se hace es inventar un hash propio ni
 *     usar sha256 pelado.
 *   - La sesion es un token opaco al azar guardado en memoria del servidor, no
 *     una cookie firmada con el usuario adentro. Asi cerrar sesion la invalida
 *     de verdad, que es como se comporta la sesion de servidor de ODS.
 *
 * La contrasena nunca se guarda en claro, nunca se devuelve por la API y nunca
 * se escribe en el log.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { escribirSesiones, hayBase, leerSesiones } from "./datos.mjs";

const SCRYPT = { N: 16_384, r: 8, p: 1, bytes: 64 };
const DURACION_SESION_MS = 12 * 60 * 60 * 1000; // 12 horas
const NOMBRE_COOKIE = "sesion";

export const ROL_ADMIN = "admin";
export const ROL_ESTUDIANTE = "estudiante";
export const ROLES = new Set([ROL_ADMIN, ROL_ESTUDIANTE]);

// Pimienta opcional: si se declara, se mezcla con la contrasena antes de
// derivar. No se inventa una ni se guarda en el repositorio; sin ella el
// esquema sigue siendo correcto, solo pierde esa capa extra.
const PIMIENTA = process.env.PLATAFORMA_SECRETO || "";

/**
 * Las sesiones se guardan en disco, fuera del repositorio.
 *
 * Al principio vivian solo en memoria, y la primera vez que reinicie el
 * servidor pasó lo previsible: la pagina seguia mostrando al usuario adentro,
 * pero la siguiente peticion respondia "Inicia sesion" sin explicacion. Un
 * reinicio no deberia echar a nadie.
 *
 * El archivo ya no guarda tokens sino sus huellas —ver mas abajo—, pero sigue
 * junto a las cookies de Canvas y con los mismos permisos: nunca en el
 * repositorio.
 */
const ARCHIVO_SESIONES = process.env.PLATAFORMA_SESIONES || path.join(
  process.env.LOCALAPPDATA ||
    path.join(process.env.USERPROFILE || process.env.HOME || process.cwd(), "AppData", "Local"),
  "plataforma-estudio",
  "sesiones.json",
);

/*
 * Las sesiones, indexadas por el SHA-256 del token y no por el token.
 *
 * El token son 32 bytes al azar que viajan en la cookie del navegador. Antes se
 * guardaban en claro, y para un archivo con mode 0600 eso era defendible; con
 * una base de datos de por medio deja de serlo, porque un respaldo pasa a ser un
 * juego de cookies vivas con las que entrar como otra persona.
 *
 * Guardar la huella en vez del token no cuesta nada aqui: no hay que adivinar
 * nada por diccionario en 32 bytes aleatorios, solo hay que no tenerlos
 * escritos. Por eso basta un sha256 y no hace falta un hash lento.
 *
 * Esto INVALIDA las sesiones que existieran antes del cambio: las claves del
 * archivo viejo son tokens y las nuevas son huellas, asi que no se reconocen.
 * Todos entran de nuevo una vez. Esta a la vista en el README.
 */
const sesiones = new Map();

const huella = token => crypto.createHash("sha256").update(String(token)).digest("hex");

/*
 * El formato del archivo de sesiones, declarado.
 *
 * Hace falta por una razon que costo ver: el archivo de la version 1 guardaba
 * TOKENS como claves y este guarda sus HUELLAS, y las dos cosas son 64
 * caracteres hexadecimales. No hay forma de distinguirlas mirandolas.
 *
 * Sin esta marca, leer un archivo viejo metia tokens en claro en una columna
 * llamada `token_sha`, que es exactamente lo que el cambio venia a evitar. Con
 * la marca, un archivo sin version se descarta entero.
 *
 * El costo es que al actualizar todos entran una vez mas. Es lo correcto: esas
 * sesiones estaban guardadas en claro.
 */
const FORMATO_SESIONES = 2;

function cargarSesiones() {
  try {
    if (!fs.existsSync(ARCHIVO_SESIONES)) return;
    const leido = JSON.parse(fs.readFileSync(ARCHIVO_SESIONES, "utf8"));
    if (leido?.formato !== FORMATO_SESIONES) {
      // Un archivo de antes del cambio. Se descarta sin leerlo: ver arriba.
      return;
    }
    const ahora = Date.now();
    for (const [sha, sesion] of Object.entries(leido.sesiones || {})) {
      if (sesion?.expira > ahora) sesiones.set(sha, sesion);
    }
  } catch {
    // Un archivo corrupto no puede impedir que la plataforma arranque: se
    // ignora y todos vuelven a entrar.
  }
}

/**
 * Trae las sesiones de la base al Map.
 *
 * `servidor.mjs` la espera ANTES de escuchar, y eso no es cosmetico: si se
 * cargaran en segundo plano, una peticion que llegara en los primeros
 * milisegundos veria el Map a medias y echaria a alguien que si tenia sesion.
 *
 * Si la base no contesta se queda lo que vino del archivo. Degrada, no rompe.
 */
export async function cargarSesionesDeLaBase() {
  const guardadas = await leerSesiones();
  if (!guardadas) return 0;
  const ahora = Date.now();
  let traidas = 0;
  for (const [sha, sesion] of Object.entries(guardadas)) {
    if (sesion?.expira > ahora && !sesiones.has(sha)) {
      sesiones.set(sha, sesion);
      traidas += 1;
    }
  }
  return traidas;
}

function guardarSesiones() {
  try {
    fs.mkdirSync(path.dirname(ARCHIVO_SESIONES), { recursive: true });
    fs.writeFileSync(
      ARCHIVO_SESIONES,
      JSON.stringify({ formato: FORMATO_SESIONES, sesiones: Object.fromEntries(sesiones) }),
      { encoding: "utf8", mode: 0o600 },
    );
  } catch {
    // Si no se pudo escribir, la sesion sigue valiendo en memoria. Se pierde al
    // reiniciar, que es como se comportaba antes: degrada, no rompe.
  }
}

/**
 * Guarda en los dos lados.
 *
 * El archivo primero y sincrono, como siempre. La base despues y SIN esperarla:
 * estas funciones las llaman rutas sincronas —abrirSesion, leerSesion,
 * cerrarSesion—, y volverlas asincronas obligaria a tocar cada sitio que las
 * usa para ganar nada. La sesion ya es valida en memoria y ya esta en el disco
 * cuando la base recibe su copia.
 *
 * El `catch` vacio es el mismo criterio que el del archivo: la sesion sirve
 * igual, y en el peor caso se pierde al reiniciar.
 */
/*
 * La cola de escrituras a la base. Una sola, encadenada.
 *
 * Hace falta porque lo que se manda es el conjunto COMPLETO de sesiones y el
 * servicio hace DELETE mas INSERT. Sin cola, dos ingresos casi a la vez mandan
 * dos fotos sin esperarse: si la vieja llega ultima, borra la sesion que la
 * nueva acababa de guardar. En memoria sigue valiendo, asi que no se nota hasta
 * el siguiente reinicio, que es cuando alguien tiene que volver a entrar sin
 * motivo visible.
 *
 * Encadenar es mas barato que mandar solo la sesion que cambio: con eso habria
 * que distinguir alta de baja y mantener dos caminos.
 */
let colaDeSesiones = Promise.resolve();

function persistirSesiones() {
  guardarSesiones();
  if (!hayBase()) return;

  // La foto se toma AHORA, no cuando le toque el turno: si se tomara despues,
  // dos llamadas seguidas mandarian la misma y la primera no serviria de nada.
  const foto = Object.fromEntries(sesiones);
  colaDeSesiones = colaDeSesiones
    .then(() => escribirSesiones(foto))
    .catch(() => {});
}

cargarSesiones();

function derivar(contrasena, sal) {
  return new Promise((resolver, rechazar) => {
    crypto.scrypt(
      `${PIMIENTA}:${contrasena}`,
      sal,
      SCRYPT.bytes,
      { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p },
      (error, clave) => (error ? rechazar(error) : resolver(clave)),
    );
  });
}

/** Devuelve el registro completo a guardar: scrypt$N$r$p$sal$clave */
export async function hashearContrasena(contrasena) {
  if (typeof contrasena !== "string" || contrasena.length < 8) {
    throw Object.assign(new Error("La contrasena necesita al menos 8 caracteres."), { estado: 400 });
  }
  const sal = crypto.randomBytes(16);
  const clave = await derivar(contrasena, sal);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${sal.toString("hex")}$${clave.toString("hex")}`;
}

/** Comparacion en tiempo constante; nunca revela si fallo la sal o la clave. */
export async function verificarContrasena(contrasena, registro) {
  if (typeof contrasena !== "string" || typeof registro !== "string") return false;

  const partes = registro.split("$");
  if (partes.length !== 6 || partes[0] !== "scrypt") return false;

  const [, n, r, p, salHex, claveHex] = partes;
  let candidata;
  try {
    candidata = await new Promise((resolver, rechazar) => {
      crypto.scrypt(
        `${PIMIENTA}:${contrasena}`,
        Buffer.from(salHex, "hex"),
        Buffer.from(claveHex, "hex").length,
        { N: Number(n), r: Number(r), p: Number(p) },
        (error, clave) => (error ? rechazar(error) : resolver(clave)),
      );
    });
  } catch {
    return false;
  }

  const esperada = Buffer.from(claveHex, "hex");
  if (candidata.length !== esperada.length) return false;
  return crypto.timingSafeEqual(candidata, esperada);
}

/* ───────── Sesiones ───────── */

export function abrirSesion(usuarioId) {
  const token = crypto.randomBytes(32).toString("hex");
  // Se guarda la huella; el token se devuelve para la cookie y no queda escrito
  // en ninguna parte.
  sesiones.set(huella(token), { usuarioId, expira: Date.now() + DURACION_SESION_MS });
  persistirSesiones();
  return token;
}

export function leerSesion(token) {
  if (!token) return null;
  const sha = huella(token);
  const sesion = sesiones.get(sha);
  if (!sesion) return null;
  if (sesion.expira < Date.now()) {
    sesiones.delete(sha);
    persistirSesiones();
    return null;
  }
  return sesion;
}

export function cerrarSesion(token) {
  const habia = sesiones.delete(huella(token));
  if (habia) persistirSesiones();
  return habia;
}

/** Cierra todas las sesiones de un usuario; se usa al quitarlo o cambiarle la clave. */
export function cerrarSesionesDe(usuarioId) {
  let alguna = false;
  for (const [sha, sesion] of sesiones) {
    if (sesion.usuarioId === usuarioId) {
      sesiones.delete(sha);
      alguna = true;
    }
  }
  if (alguna) persistirSesiones();
}

/* ───────── Cookie de sesion ───────── */

export function leerCookieDeSesion(cabecera) {
  if (!cabecera) return null;
  for (const trozo of cabecera.split(";")) {
    const [nombre, ...resto] = trozo.trim().split("=");
    if (nombre === NOMBRE_COOKIE) {
      try {
        return decodeURIComponent(resto.join("="));
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * HttpOnly para que el JavaScript de la pagina no pueda leerla, y SameSite=Strict
 * para que no viaje desde otro sitio. Sin `Secure` porque la plataforma corre en
 * http://127.0.0.1. El proxy agrega `Secure` en el acceso público por HTTPS.
 */
export function cabeceraDeCookie(token) {
  const segundos = Math.floor(DURACION_SESION_MS / 1000);
  return `${NOMBRE_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${segundos}`;
}

export function cabeceraDeCookieVacia() {
  return `${NOMBRE_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
}
