/**
 * Lleva los usuarios de usuarios.json a Postgres, una vez.
 *
 *   docker compose exec web node scripts/migrar-usuarios.mjs --dry-run
 *   docker compose exec web node scripts/migrar-usuarios.mjs
 *
 * `--dry-run` primero, siempre: muestra a quienes subiria y no escribe nada.
 *
 * ───────── Lo que NO hace ─────────
 *
 * No borra ni vacia `usuarios.json`. Ese archivo queda como espejo vivo —todo
 * lo que escriba la plataforma de aqui en adelante va a los dos lados— y es el
 * camino de `npm start` sin Docker que el README promete. Tambien es el
 * rollback: apagar la base no hace desaparecer a nadie.
 *
 * No toca las contrasenas. El registro de scrypt pasa tal cual, como un texto
 * opaco; no se vuelve a derivar nada y nadie tiene que cambiar su clave.
 *
 * No toca las cookies de Canvas. Siguen en secretos/, una por persona, leidas
 * por ruta. Meterlas en la base obligaria a escribirlas a un temporal antes de
 * cada llamada al MCP: el mismo archivo, mas una copia, mas una fila con la
 * cookie de alguien dentro de un respaldo de base de datos. Peor en privacidad
 * y mas complicado.
 *
 * Es idempotente: correrlo dos veces deja lo mismo que correrlo una.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { escribirUsuarios, hayBase, leerUsuarios, salud } from "../web/src/datos.mjs";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const seco = process.argv.includes("--dry-run");

if (!hayBase()) {
  console.error(
    "Falta PLATAFORMA_DATOS_URL. Esto se corre dentro del contenedor:\n" +
    "  docker compose exec web node scripts/migrar-usuarios.mjs --dry-run",
  );
  process.exit(1);
}

const viva = await salud();
if (!viva?.ok) {
  console.error("El servicio de datos no responde. Revisa: docker compose ps datos postgres");
  process.exit(1);
}

const ruta = path.resolve(process.env.PLATAFORMA_USUARIOS || path.join(RAIZ, "usuarios.json"));
if (!fs.existsSync(ruta)) {
  console.error(`No existe ${ruta}. Nada que migrar.`);
  process.exit(1);
}

let delArchivo;
try {
  delArchivo = JSON.parse(fs.readFileSync(ruta, "utf8"));
} catch (error) {
  console.error(`No se pudo leer ${ruta}: ${error.message}`);
  process.exit(1);
}

const usuariosDelArchivo = delArchivo.usuarios || {};
const enLaBase = (await leerUsuarios()) || {};

const ids = Object.keys(usuariosDelArchivo);
console.log(`En ${path.basename(ruta)}: ${ids.length} usuario(s)`);
console.log(`En la base ahora:      ${Object.keys(enLaBase).length} usuario(s)`);

if (ids.length === 0) {
  console.log("\nNada que subir.");
  process.exit(0);
}

console.log("\nLo que quedaria en la base:");
for (const id of ids) {
  const u = usuariosDelArchivo[id];
  const ya = enLaBase[id];
  const marca = ya ? "actualiza" : "crea    ";
  // Nunca el hash, ni entero ni recortado: esto se pega en informes.
  console.log(
    `  ${marca} ${id.padEnd(22)} ${String(u.correo || "").padEnd(28)} ` +
    `${(u.rol || "estudiante").padEnd(11)} ${u.contrasena ? "con clave" : "SIN CLAVE"}`,
  );
}

const sobran = Object.keys(enLaBase).filter(id => !ids.includes(id));
if (sobran.length) {
  console.log(
    `\nOJO: en la base hay ${sobran.length} usuario(s) que no estan en el archivo y se ` +
    `BORRARIAN, porque se escribe el conjunto completo:\n  ${sobran.join(", ")}`,
  );
}

if (seco) {
  console.log("\n--dry-run: no se escribio nada. Corre sin la bandera para aplicarlo.");
  process.exit(0);
}

const guardado = await escribirUsuarios(usuariosDelArchivo);
if (!guardado) {
  console.error("\nNo se pudo escribir en la base. No se cambio nada.");
  process.exit(1);
}

const despues = (await leerUsuarios()) || {};
const faltan = ids.filter(id => !despues[id]);
if (faltan.length) {
  console.error(`\nSubieron pero no estan: ${faltan.join(", ")}. Revisa los logs de datos.`);
  process.exit(1);
}

console.log(`\nListo: ${Object.keys(despues).length} usuario(s) en la base.`);
console.log(`${path.basename(ruta)} se conserva intacto: es el espejo y el rollback.`);
