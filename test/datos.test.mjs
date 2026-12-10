/**
 * El cliente del servicio de datos.
 *
 * Lo que se prueba aqui es el limite, no el camino feliz: que la plataforma
 * siga funcionando cuando la base no esta. `datos.mjs` devuelve `null` en vez
 * de lanzar, y quien llama se va por el camino de archivo; si eso se rompe, el
 * cuadro de adopcion deja de cargar en vez de cargar mas lento.
 *
 * Y una que importa mas de lo que parece: que SIN la variable de entorno no se
 * toque la red. Las 191 pruebas corren sin red y `.github/workflows/test.yml`
 * las pasa en dos versiones de Node donde no hay ningun Postgres. Si este
 * modulo intentara un fetch a un puerto cerrado, cada prueba que lo tocara
 * esperaria el timeout.
 *
 * Contra un servidor node:http de verdad en un puerto al azar, no contra un
 * fetch parcheado: asi se ejercita el fetch real y los codigos de estado
 * reales. Es el mismo criterio que usan las pruebas del modelo.
 */
import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

const USUARIOS = [{ id: "ana", nombre: "Ana", correo: "ana@utem.cl", rol: "estudiante" }];

/** Levanta un servicio de mentira y devuelve su URL y lo que recibio. */
async function conServicio(responder, cuerpo) {
  const recibido = [];
  const servidor = http.createServer((req, res) => {
    let crudo = "";
    req.on("data", trozo => {
      crudo += trozo;
    });
    req.on("end", () => {
      recibido.push({
        metodo: req.method,
        ruta: req.url,
        autorizacion: req.headers.authorization,
        cuerpo: crudo ? JSON.parse(crudo) : null,
      });
      responder(req, res);
    });
  });
  await new Promise(listo => servidor.listen(0, "127.0.0.1", listo));
  const url = `http://127.0.0.1:${servidor.address().port}`;
  try {
    return await cuerpo(url, recibido);
  } finally {
    servidor.close();
  }
}

/** Corre con las variables puestas y las deja como estaban. */
async function conEntorno(variables, cuerpo) {
  const previas = {};
  for (const [clave, valor] of Object.entries(variables)) {
    previas[clave] = process.env[clave];
    if (valor === undefined) delete process.env[clave];
    else process.env[clave] = valor;
  }
  try {
    return await cuerpo();
  } finally {
    for (const [clave, valor] of Object.entries(previas)) {
      if (valor === undefined) delete process.env[clave];
      else process.env[clave] = valor;
    }
  }
}

/* El modulo lee PLATAFORMA_DATOS_URL al importarse, asi que cada prueba lo
 * importa de nuevo con una query distinta para forzar un modulo nuevo. Sin eso,
 * la primera prueba fijaria la URL para todas. */
let contador = 0;
function importarFresco() {
  contador += 1;
  return import(`../web/src/datos.mjs?n=${contador}`);
}

test("sin la variable de entorno no se toca la red", async () => {
  await conEntorno(
    { PLATAFORMA_DATOS_URL: undefined, PLATAFORMA_DATOS_TOKEN: "da-igual" },
    async () => {
      const datos = await importarFresco();
      assert.equal(datos.hayBase(), false);
      // Lo que importa no es solo que devuelva null: es que vuelva de
      // inmediato. Si intentara conectarse, esto tardaria el timeout.
      const antes = Date.now();
      assert.equal(await datos.resumenDeAdopcion(USUARIOS), null);
      assert.equal(await datos.salud(), null);
      assert.ok(Date.now() - antes < 500, "devolvio null pero despues de intentar la red");
    },
  );
});

test("sin token no pregunta, aunque haya URL", async () => {
  await conServicio(
    (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
    },
    async (url, recibido) => {
      await conEntorno(
        {
          PLATAFORMA_DATOS_URL: url,
          PLATAFORMA_DATOS_TOKEN: "",
          PLATAFORMA_DATOS_TOKEN_ARCHIVO: undefined,
        },
        async () => {
          const datos = await importarFresco();
          assert.equal(await datos.salud(), null);
          assert.equal(recibido.length, 0, "pregunto sin tener token");
        },
      );
    },
  );
});

test("el token viaja como Bearer y el resumen manda los usuarios", async () => {
  await conServicio(
    (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"usuarios":1,"filas":[],"totales":{}}');
    },
    async (url, recibido) => {
      await conEntorno(
        { PLATAFORMA_DATOS_URL: url, PLATAFORMA_DATOS_TOKEN: "secreto-de-prueba" },
        async () => {
          const datos = await importarFresco();
          const salida = await datos.resumenDeAdopcion(USUARIOS, 1_700_000_000_000);
          assert.deepEqual(salida, { usuarios: 1, filas: [], totales: {} });

          assert.equal(recibido.length, 1);
          const [peticion] = recibido;
          assert.equal(peticion.metodo, "POST");
          assert.equal(peticion.ruta, "/plataforma/resumen");
          assert.equal(peticion.autorizacion, "Bearer secreto-de-prueba");
          assert.equal(peticion.cuerpo.ahora, 1_700_000_000_000);
          assert.deepEqual(peticion.cuerpo.usuarios, USUARIOS);
          // En el camino normal no viajan eventos: eso es solo del script de
          // paridad, y mandarlos siempre seria mover el registro por la red.
          assert.equal(peticion.cuerpo.eventos, undefined);
        },
      );
    },
  );
});

test("no manda el hash de la contrasena aunque venga en el usuario", async () => {
  await conServicio(
    (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    },
    async (url, recibido) => {
      await conEntorno(
        { PLATAFORMA_DATOS_URL: url, PLATAFORMA_DATOS_TOKEN: "t" },
        async () => {
          const datos = await importarFresco();
          await datos.resumenDeAdopcion([
            { ...USUARIOS[0], contrasena: "scrypt$17$8$1$sal$clave", cookie: "una-cookie" },
          ]);
          const enviado = JSON.stringify(recibido[0].cuerpo);
          assert.ok(!enviado.includes("scrypt"), "el hash salio en la peticion");
          assert.ok(!enviado.includes("una-cookie"), "la cookie salio en la peticion");
        },
      );
    },
  );
});

test("un error del servicio devuelve null, no lanza", async () => {
  await conServicio(
    (_req, res) => {
      res.writeHead(503, { "content-type": "application/json" });
      res.end('{"error":"la base no responde"}');
    },
    async url => {
      await conEntorno(
        { PLATAFORMA_DATOS_URL: url, PLATAFORMA_DATOS_TOKEN: "t" },
        async () => {
          const datos = await importarFresco();
          assert.equal(await datos.resumenDeAdopcion(USUARIOS), null);
        },
      );
    },
  );
});

test("un servicio que no contesta devuelve null y no cuelga", async () => {
  // Acepta la conexion y nunca responde: es el caso peor, peor que caido.
  await conServicio(
    () => {},
    async url => {
      await conEntorno(
        { PLATAFORMA_DATOS_URL: url, PLATAFORMA_DATOS_TOKEN: "t" },
        async () => {
          const datos = await importarFresco();
          const antes = Date.now();
          assert.equal(await datos.salud(), null);
          // salud() lleva 3 s de tope. Con margen, pero muy por debajo de
          // quedarse esperando para siempre.
          assert.ok(Date.now() - antes < 10_000, "no respeto su propio tope de espera");
        },
      );
    },
  );
});

test("una respuesta que no es JSON devuelve null", async () => {
  await conServicio(
    (_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html>esto no es la base</html>");
    },
    async url => {
      await conEntorno(
        { PLATAFORMA_DATOS_URL: url, PLATAFORMA_DATOS_TOKEN: "t" },
        async () => {
          const datos = await importarFresco();
          assert.equal(await datos.salud(), null);
        },
      );
    },
  );
});
