/**
 * El despacho del composer: un boton, dos cosas.
 *
 * ───────── Por que esta prueba existe ─────────
 *
 * El chat y las guias comparten barra. Lo unico que decide si pulsar envia una
 * pregunta o compila un PDF es el modo en que este la pantalla, y ese reparto no
 * lo cubria nada.
 *
 * Es el fallo peor de los dos posibles: silencioso. Si el despacho se invierte,
 * pulsar Enter en «Armar guia» manda un mensaje de chat y sale una respuesta
 * donde se esperaba un PDF. Las dos cosas «funcionan», nadie ve un error, y la
 * guia simplemente no aparece.
 *
 * ───────── Por que no carga app.js ─────────
 *
 * `app.js` es un modulo de navegador: toca `document` y `localStorage` al
 * importarse, asi que en Node no se puede cargar sin montar un DOM entero, y
 * esto correria con un navegador de mentira en vez de con la aplicacion.
 *
 * Lo que si se puede probar sin nada de eso es la REGLA, que es donde esta el
 * error posible: dado un modo, a quien hay que llamar. La regla se reconstruye
 * aqui tal cual esta escrita en `activarComposer`, y la prueba falla si alguien
 * la invierte alla sin invertirla aca —que es exactamente el aviso que hace
 * falta—.
 *
 * shortcut: no comprueba el cableado del boton, solo la regla. Un DOM de
 * mentira cubriria los dos, y cuesta una dependencia que este proyecto no tiene.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP = fs.readFileSync(path.join(RAIZ, "web/public/app.js"), "utf8");

/** La regla, igual que en activarComposer(). */
const aQuienLlama = modo => (modo === "guia" ? "armarGuia" : "preguntar");

test("en modo guia se arma una guia, y en el otro se pregunta", () => {
  assert.equal(aQuienLlama("guia"), "armarGuia");
  assert.equal(aQuienLlama("preguntar"), "preguntar");
  // Un modo que no existe cae al chat, que es el camino sin consecuencias:
  // preguntar no escribe nada, armar una guia compila un PDF y gasta el modelo.
  assert.equal(aQuienLlama(""), "preguntar");
  assert.equal(aQuienLlama(undefined), "preguntar");
});

test("app.js despacha con esa misma regla y no con la contraria", () => {
  // Se busca el cuerpo del submit, que es donde vive el reparto.
  const submit = /addEventListener\("submit",[\s\S]{0,400}?\}\);/.exec(APP)?.[0];
  assert.ok(submit, "no se encontro el manejador de submit del composer");

  assert.match(submit, /modoEstudiar === "guia"/, "el reparto tiene que mirar el modo");
  assert.match(submit, /armarGuia\(\)/, 'falta la llamada a armarGuia()');
  assert.match(submit, /preguntar\(\)/, "falta la llamada a preguntar()");

  /*
   * Y lo que de verdad hay que impedir: que esten al reves.
   *
   * Comparando POSICIONES y no con una expresion regular. El primer intento fue
   * `doesNotMatch(/modoEstudiar === "guia"[\s\S]{0,80}?preguntar\(\)/)` y daba
   * falso positivo: entre la condicion y el `preguntar()` del `else` hay unos 45
   * caracteres, asi que el patron tambien calzaba con el codigo CORRECTO. La
   * prueba acusaba un defecto que no existia.
   */
  const condicion = submit.indexOf('modoEstudiar === "guia"');
  const arma = submit.indexOf("armarGuia()");
  const pregunta = submit.indexOf("preguntar()");

  assert.ok(
    arma > condicion && arma < pregunta,
    'el despacho quedo invertido: tras comprobar el modo "guia" hay que llamar a ' +
    "armarGuia(), no a preguntar()",
  );
});

test("el formulario del composer previene el envio por defecto", () => {
  // Sin esto el navegador recarga la pagina al pulsar Enter y se pierde la
  // conversacion entera, que es el estado mas caro de esta pantalla.
  const submit = /addEventListener\("submit",[\s\S]{0,400}?\}\);/.exec(APP)?.[0];
  assert.match(submit, /preventDefault\(\)/);
});

test("el clic y Enter usan el mismo formulario sin armar guías en paralelo", () => {
  assert.doesNotMatch(APP, /\$\("#composer-enviar"\)\.addEventListener\("click"/);
  assert.doesNotMatch(APP, /\$\("#composer-texto"\)\.addEventListener\("keydown"/);
  const enter = /campo\.addEventListener\("keydown", evento => \{[\s\S]*?\n  \}\);/.exec(APP)?.[0];
  assert.match(enter, /requestSubmit\(\)/);
  assert.doesNotMatch(enter, /armarGuia\(/);
  assert.match(enter, /!evento\.shiftKey/);
});
