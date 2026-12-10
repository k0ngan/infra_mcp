/**
 * El cliente del servicio de datos. Lo unico de Node que habla con Postgres,
 * y lo hace sin hablar SQL.
 *
 * ───────── Por que existe ─────────
 *
 * `package.json` declara UNA sola dependencia de npm y el README defiende esa
 * promesa como media nota del ramo. Un cliente de Postgres en Node la rompe.
 * Asi que el SQL vive en el servicio `datos`, en Python, y esto le habla por
 * HTTP con el `fetch` que Node ya trae. Cero dependencias nuevas.
 *
 * Es el mismo reparto que ya existia: biblioteca/busqueda.py tiene el SQLite y
 * la pagina le pide JSON.
 *
 * ───────── El interruptor, que es lo que importa ─────────
 *
 * Si `PLATAFORMA_DATOS_URL` no esta declarada, cada funcion devuelve `null`
 * ANTES de tocar la red. Eso no es un detalle de comodidad: las 191 pruebas
 * corren sin red y sin servicios externos, y `.github/workflows/test.yml` las
 * pasa en dos versiones de Node donde no hay ningun Postgres. Si este modulo
 * intentara un `fetch` a un puerto cerrado, cada prueba que lo toque esperaria
 * el timeout.
 *
 * `null` significa siempre lo mismo: «la base no contesto, usa el camino de
 * archivo». Nunca significa «no hay datos». Quien llama decide, y por eso el
 * camino viejo se queda en el codigo mientras exista este.
 */
import fs from "node:fs";

/** Sin esto, este modulo no hace nada. Es el interruptor. */
const URL_BASE = (process.env.PLATAFORMA_DATOS_URL || "").replace(/\/+$/, "");

/**
 * El token, de archivo y no de variable, por lo mismo que la clave de Postgres:
 * una variable con el secreto adentro queda a la vista en `docker inspect`.
 */
function token() {
  const ruta = process.env.PLATAFORMA_DATOS_TOKEN_ARCHIVO;
  if (ruta) {
    try {
      return fs.readFileSync(ruta, "utf8").trim();
    } catch {
      return "";
    }
  }
  return (process.env.PLATAFORMA_DATOS_TOKEN || "").trim();
}

/** Si hay a quien preguntarle. Util para decidir sin provocar una peticion. */
export function hayBase() {
  return Boolean(URL_BASE);
}

/**
 * Una peticion al servicio. Devuelve el JSON, o `null` si no se pudo.
 *
 * Nunca lanza. El criterio es el de `registrar()` en metricas.mjs: que la base
 * no conteste no justifica tumbar la peticion de alguien que esta estudiando.
 * Quien llama recibe `null` y se va por el camino de archivo.
 */
async function pedir(ruta, { metodo = "GET", cuerpo, espera = 5000 } = {}) {
  if (!URL_BASE) return null;

  const clave = token();
  if (!clave) return null;

  try {
    const respuesta = await fetch(`${URL_BASE}${ruta}`, {
      method: metodo,
      headers: {
        authorization: `Bearer ${clave}`,
        ...(cuerpo ? { "content-type": "application/json" } : {}),
      },
      body: cuerpo ? JSON.stringify(cuerpo) : undefined,
      // Con tope siempre. Sin esto, un servicio colgado cuelga la pantalla.
      signal: AbortSignal.timeout(espera),
    });
    if (!respuesta.ok) {
      console.error(`datos: ${metodo} ${ruta} respondio ${respuesta.status}`);
      return null;
    }
    return await respuesta.json();
  } catch (error) {
    console.error(`datos: ${metodo} ${ruta} fallo: ${error.message}`);
    return null;
  }
}

/** Si el servicio y su base estan vivos. */
export async function salud() {
  return pedir("/salud", { espera: 3000 });
}

/**
 * El cuadro de adopcion, agregado en SQL.
 *
 * Los usuarios van en la peticion porque las metricas no conocen la
 * configuracion: quien se registro y nunca hizo nada tiene que salir con todo
 * en cero, y si se recorrieran solo los eventos desapareceria del informe.
 *
 * Devuelve `null` si la base no contesto, y ahi `servidor.mjs` usa el resumen
 * en memoria. Las dos salidas tienen que ser identicas; lo comprueba
 * `scripts/paridad-metricas.mjs`.
 */
export async function resumenDeAdopcion(usuarios, ahora = Date.now(), prueba = null) {
  const minimos = usuarios.map(u => ({
    id: u.id,
    nombre: u.nombre,
    correo: u.correo,
    rol: u.rol,
  }));
  // `prueba` solo lo usa scripts/paridad-metricas.mjs: manda eventos sinteticos
  // y el servicio los agrega en tablas temporales, sin tocar la medicion real.
  // En el camino normal va en null y no viaja nada de esto.
  const cuerpo = { usuarios: minimos, ahora };
  if (prueba) {
    cuerpo.eventos = prueba.eventos;
    cuerpo.encuestas = prueba.encuestas || {};
  }
  // Mas espera que el resto: agrega sobre todo el registro y lo consulta un
  // administrador que puede aguantar un segundo.
  return pedir("/plataforma/resumen", { metodo: "POST", cuerpo, espera: 15000 });
}

/* ───────── Usuarios y sesiones ─────────
 *
 * Estas cuatro funciones leen y escriben el CONJUNTO COMPLETO, no una fila.
 * No es desprolijidad: es la semantica que tenian `usuarios.json` y
 * `sesiones.json`, que se reescribian enteros en cada cambio, y la validacion
 * de `usuarios.mjs` esta escrita sobre el objeto completo —correos repetidos,
 * vaults compartidos—. Conservarla es lo que deja esa logica intacta.
 *
 * Con dos o cuatro usuarios no hay nada que optimizar, y tener una sola
 * semantica vale mas que ahorrar bytes en una peticion que ocurre cuando
 * alguien crea una cuenta.
 */

/** El mapa de usuarios, o `null` si la base no contesto. */
export async function leerUsuarios() {
  const datos = await pedir("/plataforma/usuarios");
  return datos?.usuarios ?? null;
}

/** Deja el conjunto de usuarios. Devuelve `false` si no se pudo. */
export async function escribirUsuarios(usuarios) {
  const datos = await pedir("/plataforma/usuarios", {
    metodo: "PUT",
    cuerpo: { usuarios },
    espera: 10000,
  });
  return datos !== null;
}

/** Las sesiones vivas, con el sha256 del token por clave. */
export async function leerSesiones() {
  const datos = await pedir("/plataforma/sesiones");
  return datos?.sesiones ?? null;
}

/** Deja el conjunto de sesiones. Devuelve `false` si no se pudo. */
export async function escribirSesiones(sesiones) {
  const datos = await pedir("/plataforma/sesiones", {
    metodo: "PUT",
    cuerpo: { sesiones },
    espera: 10000,
  });
  return datos !== null;
}
