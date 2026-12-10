"use strict";

const form = document.querySelector("#solicitud-privacidad");
const status = document.querySelector("#estado-privacidad");
if (["localhost", "127.0.0.1"].includes(location.hostname) && location.port === "8080") {
  form.hidden = true;
  const link = document.createElement("a");
  link.href = "http://127.0.0.1:8788/biblioteca/privacidad.html#solicitud-privacidad";
  link.textContent = "Abrir formulario de privacidad";
  status.append(link);
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  event.submitter.disabled = true;
  try {
    const response = await fetch("/biblioteca/aportes/privacidad", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        correo: document.querySelector("#priv-correo").value,
        tipo: document.querySelector("#priv-tipo").value,
        detalle: document.querySelector("#priv-detalle").value,
      }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "No se pudo enviar la solicitud.");
    form.reset();
    status.textContent = `Solicitud recibida. Tu folio es ${result.folio}.`;
  } catch (error) {
    status.textContent = error.message || "No se pudo enviar la solicitud.";
  } finally {
    event.submitter.disabled = false;
  }
});
