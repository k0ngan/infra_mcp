// Solo se crean elementos conocidos. El HTML que llegue en la respuesta se muestra como texto.
const inline = /(`+)([^`\n]+)\1|\*\*(?=\S)([^\n]+?)(?<=\S)\*\*|(?<![\w*])\*(?![\s*])([^*\n]+?)(?<=\S)\*(?!\*)/g;
const item = /^(\s*)(?:([-+*])|(\d+)[.)])\s+(.+)$/;
const titulo = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const subtitulo = /^\*\*(\S(?:.*\S)?)\*\*$/;

function escribirLinea(elemento, texto, permitirNegrita = true) {
  let anterior = 0;
  for (const marca of texto.matchAll(inline)) {
    const [, delimitador, codigo, negrita, cursiva] = marca;
    if (negrita && !permitirNegrita) continue;
    elemento.append(texto.slice(anterior, marca.index));
    const estilo = document.createElement(delimitador ? "code" : negrita ? "strong" : "em");
    if (negrita) escribirLinea(estilo, negrita, false);
    else estilo.textContent = codigo ?? cursiva;
    elemento.append(estilo);
    anterior = marca.index + marca[0].length;
  }
  elemento.append(texto.slice(anterior));
}

export function formatearRespuesta(texto) {
  const resultado = document.createDocumentFragment();
  const listas = [];
  let parrafo = null;
  let codigo = null;

  for (const linea of texto.replace(/\r\n?/g, "\n").split("\n")) {
    const limpia = linea.trim();
    if (codigo) {
      if (/^`{3,}$/.test(limpia)) codigo = null;
      else codigo.append(linea + "\n");
      continue;
    }
    if (!limpia) {
      parrafo = null;
      continue;
    }

    const entrada = item.exec(linea);
    if (entrada) {
      parrafo = null;
      const [, margen, , numero, contenido] = entrada;
      const nivel = margen.replace(/\t/g, "    ").length;
      const tipo = numero ? "ol" : "ul";
      while (listas.length && listas.at(-1).nivel > nivel) listas.pop();
      if (listas.at(-1)?.nivel === nivel && listas.at(-1).tipo !== tipo) listas.pop();
      if (listas.at(-1)?.nivel !== nivel) {
        const lista = document.createElement(tipo);
        if (numero) lista.setAttribute("start", numero);
        (listas.at(-1)?.ultimo || resultado).append(lista);
        listas.push({ nivel, tipo, lista, ultimo: null });
      }
      const actual = listas.at(-1);
      actual.ultimo = document.createElement("li");
      escribirLinea(actual.ultimo, contenido);
      actual.lista.append(actual.ultimo);
      continue;
    }

    listas.length = 0;
    const encabezado = titulo.exec(limpia);
    const negritaSola = subtitulo.exec(limpia);
    if (/^`{3,}[\w+-]*$/.test(limpia)) {
      parrafo = null;
      const bloque = document.createElement("pre");
      codigo = document.createElement("code");
      bloque.append(codigo);
      resultado.append(bloque);
    } else if (encabezado || (negritaSola && !negritaSola[1].includes("**"))) {
      parrafo = null;
      const nivel = encabezado ? Math.min(6, 3 + encabezado[1].length - 1) : 4;
      const nombre = document.createElement(`h${nivel}`);
      escribirLinea(nombre, encabezado?.[2] ?? negritaSola[1]);
      resultado.append(nombre);
    } else {
      if (!parrafo) {
        parrafo = document.createElement("p");
        resultado.append(parrafo);
      } else {
        parrafo.append("\n");
      }
      escribirLinea(parrafo, linea.trimEnd());
    }
  }
  return resultado;
}
