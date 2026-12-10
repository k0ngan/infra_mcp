/**
 * Cuentas de colaboradores de la biblioteca.
 *
 * ───────── Que cambio y que no ─────────
 *
 * Esto era `biblioteca.sqlite`, con el `node:sqlite` que viene en Node 24. Ahora
 * las filas viven en Postgres y se llegan por HTTP al servicio `datos`.
 *
 * Lo que NO cambio, y es lo que importa: **el scrypt se queda aqui**. Los
 * parametros son los de esta puerta y no los de la plataforma —N=32768 contra
 * N=16384— y tenerlos en dos lenguajes es la forma de que se desincronicen sin
 * que nadie se entere. La contrasena en claro no sale de este proceso: lo que
 * viaja es el `salt` y el `hash`, y la comparacion se hace aca, en tiempo
 * constante, igual que antes.
 *
 * Por HTTP y no con un cliente de Postgres por la misma razon que el resto del
 * proyecto: este contenedor tampoco agrega dependencias de npm. El `fetch` que
 * trae Node alcanza.
 *
 * El `authenticate` de aqui PRUEBA VARIAS FILAS del mismo correo, en orden. Eso
 * no es un descuido heredado: dos cuentas con el mismo correo son un estado
 * posible y hay que poder entrar con la que corresponda. Por eso el indice de
 * `correo` en la base no es unico; el UNIQUE "obvio" romperia esto.
 */
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";

const derive = promisify(scrypt);
const dummySalt = randomBytes(16);
const dummyHash = Buffer.alloc(64);
export const POLICY_VERSION = "2026-11-24";
export const TERMS_VERSION = "2026-11-24-1";

process.umask(0o077);

const URL_DATOS = (process.env.BIBLIOTECA_DATOS_URL || "http://datos:8093").replace(/\/+$/, "");

/** El token, de archivo y no de variable: una variable queda en `docker inspect`. */
function token() {
  const ruta = process.env.BIBLIOTECA_DATOS_TOKEN_ARCHIVO;
  if (ruta) {
    try {
      return readFileSync(ruta, "utf8").trim();
    } catch {
      return "";
    }
  }
  return (process.env.BIBLIOTECA_DATOS_TOKEN || "").trim();
}

/**
 * Una llamada al servicio de datos.
 *
 * Esta SI lanza, a diferencia del cliente de la plataforma, y la diferencia es a
 * proposito: alla un fallo significa "usa el camino de archivo", porque lo hay.
 * Aqui no hay camino alternativo. Si la base no contesta, registrar una cuenta
 * tiene que fallar fuerte y no devolver "listo" sin haber guardado nada.
 */
async function pedir(ruta, { metodo = "GET", cuerpo } = {}) {
  const clave = token();
  if (!clave) throw new Error("Falta el token del servicio de datos");

  const respuesta = await fetch(`${URL_DATOS}${ruta}`, {
    method: metodo,
    headers: {
      authorization: `Bearer ${clave}`,
      ...(cuerpo ? { "content-type": "application/json" } : {}),
    },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    signal: AbortSignal.timeout(10000),
  });
  if (!respuesta.ok) {
    throw new Error(`El servicio de datos respondio ${respuesta.status} en ${ruta}`);
  }
  return respuesta.json();
}

export function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

async function hashPassword(password, salt) {
  return derive(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

export async function registerAccount(correo, password) {
  const salt = randomBytes(16);
  const hash = await hashPassword(password, salt);
  const { creada } = await pedir("/biblioteca/cuentas", {
    metodo: "POST",
    cuerpo: {
      usuario: randomBytes(16).toString("hex"),
      correo,
      salt: salt.toString("hex"),
      hash: hash.toString("hex"),
      alta: Date.now(),
      politica: POLICY_VERSION,
      terminos: TERMS_VERSION,
    },
  });
  return creada === true;
}

export async function authenticate(correo, password) {
  const { cuentas } = await pedir(`/biblioteca/cuentas?correo=${encodeURIComponent(correo)}`);

  if (!cuentas.length) {
    // Se gasta el tiempo de una derivacion igual: si no, el que prueba distingue
    // "ese correo no existe" de "la clave esta mala" midiendo cuanto demora.
    timingSafeEqual(await hashPassword(password, dummySalt), dummyHash);
    return null;
  }

  for (const cuenta of cuentas) {
    const actual = await hashPassword(password, Buffer.from(cuenta.salt, "hex"));
    const esperado = Buffer.from(cuenta.hash, "hex");
    if (actual.length === esperado.length && timingSafeEqual(actual, esperado)) {
      return { usuario: cuenta.usuario, correo: cuenta.correo, terminos: cuenta.terminos };
    }
  }
  return null;
}

export async function acceptTerms(usuario) {
  await pedir("/biblioteca/cuentas/terminos", {
    metodo: "POST",
    cuerpo: { usuario, version: TERMS_VERSION },
  });
  return TERMS_VERSION;
}

export async function recordVerification(usuario) {
  await pedir("/biblioteca/cuentas/verificacion", {
    metodo: "POST",
    cuerpo: { usuario, cuando: Date.now() },
  });
}

export async function recordContribution(usuario, courses) {
  await pedir("/biblioteca/cuentas/aporte", {
    metodo: "POST",
    cuerpo: { usuario, cuando: Date.now(), version: TERMS_VERSION, ramos: courses },
  });
}

export async function privacyRequest(correo, tipo, detalle) {
  const folio = randomBytes(8).toString("hex");
  await pedir("/biblioteca/solicitudes", {
    metodo: "POST",
    cuerpo: { folio, correo, tipo, detalle, cuando: Date.now() },
  });
  return folio;
}

/* El comando de siempre, que no cambia de nombre:
 *   docker compose exec biblioteca-aportes node cuentas.mjs solicitudes
 */
if (
  process.argv[1]
  && process.argv[1].endsWith("cuentas.mjs")
  && process.argv[2] === "solicitudes"
) {
  const { solicitudes } = await pedir("/biblioteca/solicitudes");
  for (const fila of solicitudes) process.stdout.write(`${JSON.stringify(fila)}\n`);
}
