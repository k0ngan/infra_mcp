/**
 * Deja el disco listo para `docker compose up`.
 *
 * Nacio por un detalle feo de Docker: un bind mount cuyo origen no existe se
 * crea como CARPETA. Si `usuarios.json` no esta, `docker compose up` deja una
 * carpeta con ese nombre y el servidor muere con un EISDIR que no le dice nada
 * a nadie. Eso sigue siendo cierto y sigue siendo la mitad de lo que hace esto.
 *
 * La otra mitad llego con Postgres: genera los dos secretos que la plataforma
 * necesita y que NO pueden estar en el repositorio —la clave de la base y el
 * token del servicio de datos—. Se generan al azar la primera vez y no se
 * vuelven a tocar, porque cambiar la clave de la base con datos adentro la deja
 * inaccesible.
 *
 *   node scripts/preparar.mjs     (o: npm run preparar)
 *
 * Conserva las claves generadas y regenera el archivo derivado de pgAdmin.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const PLANTILLA = {
  _nota: "Lo escribe la plataforma sola cuando creas el primer administrador en la pantalla de acceso. Las rutas relativas se entienden desde la raiz del proyecto, asi que sirven igual en Windows y dentro del contenedor.",
  canvas_base_url: "https://utem.instructure.com",
  usuarios: {},
};

const hecho = [];

for (const carpeta of ["vaults", "secretos", "metricas", "entregas"]) {
  const destino = path.join(RAIZ, carpeta);
  if (!fs.existsSync(destino)) {
    fs.mkdirSync(destino, { recursive: true });
    hecho.push(`carpeta ${carpeta}/`);
  }
}

const usuarios = path.join(RAIZ, "usuarios.json");
if (!fs.existsSync(usuarios)) {
  fs.writeFileSync(usuarios, `${JSON.stringify(PLANTILLA, null, 2)}\n`, "utf8");
  hecho.push("usuarios.json vacio (el primer administrador se crea en la pantalla de acceso)");
} else if (fs.statSync(usuarios).isDirectory()) {
  console.error(
    "usuarios.json es una CARPETA. La dejo ahi por si tiene algo adentro, pero hay que borrarla:\n" +
    "  docker compose down\n" +
    `  rmdir "${usuarios}"\n` +
    "  npm run preparar",
  );
  process.exit(1);
}

/**
 * Un secreto al azar en secretos/, si no existe ya.
 *
 * Sin salto de linea al final a proposito: estos archivos los lee Postgres por
 * POSTGRES_PASSWORD_FILE y el servicio de datos por DATOS_CLAVE_ARCHIVO, y un
 * `\n` de mas en una contrasena es de esas cosas que cuestan una tarde.
 */
function secreto(nombre, bytes, para) {
  const destino = path.join(RAIZ, "secretos", nombre);
  if (fs.existsSync(destino)) return;
  fs.writeFileSync(destino, crypto.randomBytes(bytes).toString("base64url"), {
    encoding: "utf8",
    mode: 0o600,
  });
  hecho.push(`secretos/${nombre} (${para})`);
}

secreto("postgres.pass", 32, "la clave de la base");
secreto("pgadmin.pass", 32, "la clave local de pgAdmin");
const clavePostgres = fs.readFileSync(path.join(RAIZ, "secretos", "postgres.pass"), "utf8")
  .trimEnd().replace(/[\\:]/g, "\\$&");
fs.writeFileSync(path.join(RAIZ, "secretos", "pgadmin.pgpass"),
  `postgres:5432:*:plataforma:${clavePostgres}\n`, { encoding: "utf8", mode: 0o600 });
secreto("datos-token", 32, "el token del servicio de datos");
// Aparte del de `datos`, y no el mismo reusado: son dos servicios con alcances
// distintos. `datos` ve hashes de contrasena; `avisos` tiene salida a Internet y
// la clave del correo. Compartir el token haria que colarse en uno sirva para el
// otro, que es justo lo que separarlos evita.
secreto("avisos-token", 32, "el token del servicio de avisos");

console.log(hecho.length ? `Listo: ${hecho.join(", ")}.` : "Ya estaba todo listo.");
