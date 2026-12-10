/**
 * Lleva biblioteca.sqlite a Postgres, una vez.
 *
 *   docker compose exec biblioteca-aportes node migrar-cuentas.mjs --dry-run
 *   docker compose exec biblioteca-aportes node migrar-cuentas.mjs
 *
 * Corre DENTRO del contenedor de aportes porque es el unico que monta
 * `/cuentas`, donde vive el SQLite. Lee con el `node:sqlite` de Node 24 —que no
 * cuesta dependencia— y escribe por HTTP al servicio de datos.
 *
 * No borra el SQLite ni lo vacia. Queda como respaldo; el volumen `cuentas-biblioteca`
 * se sigue montando a proposito.
 *
 * Las contrasenas pasan tal cual: lo que se mueve es el `salt` y el `hash` en
 * hexadecimal, igual que estaban. Nadie tiene que cambiar su clave.
 *
 * Es idempotente: `registrar` solo crea si ese correo no existe, asi que
 * correrlo dos veces deja lo mismo que correrlo una.
 */
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import path from "node:path";

const seco = process.argv.includes("--dry-run");
const directorio = process.env.BIBLIOTECA_CUENTAS || "/cuentas";
const URL_DATOS = (process.env.BIBLIOTECA_DATOS_URL || "http://datos:8093").replace(/\/+$/, "");

function token() {
  const ruta = process.env.BIBLIOTECA_DATOS_TOKEN_ARCHIVO;
  if (ruta) return readFileSync(ruta, "utf8").trim();
  return (process.env.BIBLIOTECA_DATOS_TOKEN || "").trim();
}

async function pedir(ruta, { metodo = "GET", cuerpo } = {}) {
  const respuesta = await fetch(`${URL_DATOS}${ruta}`, {
    method: metodo,
    headers: {
      authorization: `Bearer ${token()}`,
      ...(cuerpo ? { "content-type": "application/json" } : {}),
    },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  if (!respuesta.ok) throw new Error(`${ruta} respondio ${respuesta.status}`);
  return respuesta.json();
}

const salud = await fetch(`${URL_DATOS}/salud`, { signal: AbortSignal.timeout(5000) })
  .then(r => r.json())
  .catch(() => null);
if (!salud?.ok) {
  console.error("El servicio de datos no responde. Revisa: docker compose ps datos postgres");
  process.exit(1);
}
console.log(`servicio de datos vivo, esquema v${salud.migracion}`);

const archivo = path.join(directorio, "biblioteca.sqlite");
let db;
try {
  db = new DatabaseSync(archivo, { readOnly: true });
} catch (error) {
  console.error(`No se pudo abrir ${archivo}: ${error.message}`);
  process.exit(1);
}

const cuentas = db.prepare("SELECT * FROM cuentas ORDER BY alta").all();
const autorizaciones = db.prepare("SELECT * FROM autorizaciones ORDER BY fecha").all();
const solicitudes = db.prepare("SELECT * FROM solicitudes ORDER BY fecha").all();

console.log(`\nEn ${path.basename(archivo)}:`);
console.log(`  cuentas:        ${cuentas.length}`);
console.log(`  autorizaciones: ${autorizaciones.length}`);
console.log(`  solicitudes:    ${solicitudes.length}`);

for (const c of cuentas) {
  // El correo y nada mas. Ni el salt ni el hash: esto se pega en informes.
  console.log(
    `  - ${c.correo} · alta ${new Date(c.alta).toISOString().slice(0, 10)}` +
    `${c.canvas_verificado ? " · verificada en Canvas" : ""}`,
  );
}

if (seco) {
  console.log("\n--dry-run: no se escribio nada.");
  process.exit(0);
}

let creadas = 0;
for (const c of cuentas) {
  const { creada } = await pedir("/biblioteca/cuentas", {
    metodo: "POST",
    cuerpo: {
      usuario: c.usuario,
      correo: c.correo,
      salt: c.salt,
      hash: c.hash,
      alta: c.alta,
      politica: c.politica,
      terminos: c.terminos ?? null,
    },
  });
  if (creada) creadas += 1;
  // La verificacion de Canvas va en una llamada aparte: `registrar` no la toma,
  // igual que el INSERT original tampoco la ponia.
  if (c.canvas_verificado) {
    await pedir("/biblioteca/cuentas/verificacion", {
      metodo: "POST",
      cuerpo: { usuario: c.usuario, cuando: c.canvas_verificado },
    });
  }
}

let anotadas = 0;
for (const a of autorizaciones) {
  try {
    await pedir("/biblioteca/cuentas/aporte", {
      metodo: "POST",
      cuerpo: { usuario: a.usuario, cuando: a.fecha, version: a.version, ramos: a.ramos },
    });
    anotadas += 1;
  } catch (error) {
    // La tabla tiene clave foranea a cuentas: una autorizacion de alguien que ya
    // no esta se salta y se dice, en vez de tumbar la migracion entera.
    console.error(`  autorizacion de ${a.usuario} no se pudo anotar: ${error.message}`);
  }
}

let folios = 0;
for (const s of solicitudes) {
  try {
    await pedir("/biblioteca/solicitudes", {
      metodo: "POST",
      cuerpo: { folio: s.folio, correo: s.correo, tipo: s.tipo, detalle: s.detalle, cuando: s.fecha },
    });
    folios += 1;
  } catch (error) {
    console.error(`  folio ${s.folio} no se pudo anotar: ${error.message}`);
  }
}

console.log(`\nListo: ${creadas} cuenta(s) nueva(s), ${anotadas} autorizacion(es), ${folios} solicitud(es).`);
console.log(`${path.basename(archivo)} se conserva: es el respaldo.`);
