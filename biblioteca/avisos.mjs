/**
 * El lado de aca del servicio de avisos (biblioteca/avisos.py).
 *
 * ───────── Por que este cliente NO lanza ─────────
 *
 * Es al contrario que `cuentas.mjs`, y la diferencia es deliberada. Alla, si la
 * base no contesta, registrar una cuenta tiene que fallar fuerte: devolver
 * «listo» sin haber guardado nada seria mentir.
 *
 * Aca ya se guardo. Cuando esto corre, la fila de `biblioteca.solicitudes` esta
 * confirmada en Postgres y la persona ya tiene su folio. Si el correo no sale
 * —Gmail caido, la clave vencida, sin red—, la solicitud NO se perdio: sigue en
 * la base y `node cuentas.mjs solicitudes` la muestra. Tumbar la peticion por
 * eso convertiria un aviso que no llego en una solicitud que no se registro, y
 * eso si seria perder datos de alguien que ejerce un derecho.
 *
 * Es el mismo criterio que defiende `registrar()` en web/src/metricas.mjs:114:
 * perder una medicion no justifica tumbar la peticion de alguien. Aqui, perder
 * un aviso no justifica tumbar su solicitud.
 *
 * Lo que si hace es dejarlo escrito en el log con el folio, para que quede
 * rastro de que ese aviso en particular no salio.
 */
import { readFileSync } from "node:fs";

const URL_AVISOS = (process.env.BIBLIOTECA_AVISOS_URL || "").replace(/\/+$/, "");

/** El token, de archivo y no de variable: una variable queda en `docker inspect`. */
function token() {
  const ruta = process.env.BIBLIOTECA_AVISOS_TOKEN_ARCHIVO;
  if (ruta) {
    try {
      return readFileSync(ruta, "utf8").trim();
    } catch {
      return "";
    }
  }
  return (process.env.BIBLIOTECA_AVISOS_TOKEN || "").trim();
}

/**
 * Avisa de una solicitud de privacidad. No espera, no lanza, no devuelve nada.
 *
 * Sin `await` en quien llama a proposito: el envio por SMTP contra Gmail son
 * cientos de milisegundos en el mejor caso y hasta 20 segundos en el peor, y
 * nada de eso tiene que notarlo quien acaba de mandar el formulario. El 201 con
 * el folio sale igual de rapido que antes.
 *
 * Si `BIBLIOTECA_AVISOS_URL` no esta definida esto no hace ni una llamada: es el
 * mismo interruptor que usa web/src/datos.mjs para que las pruebas corran sin
 * red, y lo que permite levantar la biblioteca sin el servicio de correo.
 */
export function avisarSolicitud({ folio, correo, tipo, detalle }) {
  if (!URL_AVISOS) return;
  const llave = token();
  if (!llave) {
    console.error(`aviso no enviado (falta el token): folio=${folio}`);
    return;
  }
  fetch(`${URL_AVISOS}/aviso`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${llave}` },
    body: JSON.stringify({ folio, correo, tipo, detalle }),
    // 25 s, un poco mas que los 20 del timeout de SMTP alla: asi el error que
    // se lee en el log es el de SMTP, que dice algo, y no un abort que no.
    signal: AbortSignal.timeout(25_000),
  })
    .then(async respuesta => {
      if (respuesta.ok) return;
      const detalle = await respuesta.text().catch(() => "");
      console.error(
        `aviso no enviado (${respuesta.status}): folio=${folio} ${detalle.slice(0, 200)}`,
      );
    })
    .catch(error => {
      console.error(`aviso no enviado: folio=${folio} ${error.message}`);
    });
}
