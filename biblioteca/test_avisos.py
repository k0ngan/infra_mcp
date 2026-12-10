"""Lo que hay que impedir en el mensaje del aviso.

No prueba que el correo llegue —eso necesita un servidor de verdad y se verifico
a mano—, prueba `armar()`, que es donde esta el riesgo: tres de los cuatro campos
del mensaje vienen de un formulario PUBLICO, abierto por el tunel de Cloudflare.

El fallo que se vigila es la inyeccion de cabeceras: un salto de linea dentro del
folio o del correo partiria el mensaje y dejaria agregar un `Bcc:` o cambiar el
`To:`. O sea, usar el formulario de privacidad de la biblioteca para mandar
correo a terceros firmado con la cuenta del proyecto.

El `detalle` es el caso interesante, porque ahi los saltos de linea son
LEGITIMOS —alguien escribe su solicitud en parrafos— y por eso no se pueden
rechazar: tienen que quedar en el cuerpo y no convertirse en cabeceras.

Se corre con:  python -m unittest discover -s biblioteca -p "test_*.py"
"""
import os
import unittest

# Antes de importar: avisos.py lee la configuracion al cargarse, igual que
# datos/servidor.py. Son valores de mentira, pero tienen que estar los tres o
# `configurado()` da False y `armar()` dejaria el From vacio.
os.environ.setdefault("AVISOS_SMTP_USUARIO", "remitente@ejemplo.cl")
os.environ.setdefault("AVISOS_DESTINO", "administracion@ejemplo.cl")
os.environ.setdefault("AVISOS_SMTP_CLAVE", "clave-de-mentira")

import avisos


def solicitud(**cambios):
    base = {
        "folio": "a1b2c3d4e5f60718",
        "correo": "alguien@utem.cl",
        "tipo": "eliminacion",
        "detalle": "Quiero que borren mi cuenta y los aportes que subi.",
    }
    base.update(cambios)
    return base


class AvisosTest(unittest.TestCase):
    def test_el_mensaje_normal_lleva_los_cuatro_campos(self):
        mensaje = avisos.armar(solicitud())
        self.assertEqual(mensaje["To"], "administracion@ejemplo.cl")
        self.assertEqual(mensaje["Reply-To"], "alguien@utem.cl")
        self.assertIn("a1b2c3d4e5f60718", mensaje["Subject"])
        cuerpo = mensaje.get_content()
        self.assertIn("eliminacion", cuerpo)
        self.assertIn("borren mi cuenta", cuerpo)

    def test_el_destinatario_no_se_puede_pedir_desde_la_peticion(self):
        """Lo que convertiria esto en un relay abierto.

        Aunque el cuerpo traiga `To`, `destino` o `bcc`, el destinatario sigue
        siendo el de la configuracion. Si alguien manana le pasa el cuerpo
        completo a EmailMessage, esta prueba se cae.
        """
        mensaje = avisos.armar(solicitud(To="victima@otrositio.com",
                                         destino="victima@otrositio.com",
                                         bcc="victima@otrositio.com"))
        self.assertEqual(mensaje["To"], "administracion@ejemplo.cl")
        self.assertIsNone(mensaje["Bcc"])
        self.assertEqual(len(mensaje.get_all("To")), 1)

    def test_un_salto_de_linea_en_el_folio_o_el_correo_se_rechaza(self):
        """Comprueba el RESULTADO, y a los saltos los paran dos cosas.

        Se midio desarmando las expresiones de avisos.py a proposito: los tres
        casos con `\\n` o `\\r\\n` los corta igual la libreria `email`, que no
        acepta un salto de linea dentro de una cabecera. O sea que la validacion
        de avisos.py es la segunda capa, no la unica, y conviene no creer que es
        ella la que salva.

        El caso del folio con un espacio es el que SI depende de la expresion:
        un espacio en el Asunto es legal y sin la validacion pasa derecho.
        """
        for campo, valor in [
            ("folio", "a1b2\nBcc: victima@otrositio.com"),
            ("folio", "a1b2 c3d4"),
            ("correo", "alguien@utem.cl\nBcc: victima@otrositio.com"),
            ("correo", "alguien@utem.cl\r\nSubject: otro asunto"),
        ]:
            with self.subTest(campo=campo, valor=valor):
                with self.assertRaises(ValueError):
                    avisos.armar(solicitud(**{campo: valor}))

    def test_los_saltos_de_linea_del_detalle_quedan_en_el_cuerpo(self):
        """El detalle SI puede traer saltos: es texto que alguien escribio.

        Lo que no puede es salirse del cuerpo. Se mete algo con forma de
        cabecera y se comprueba que siga siendo texto.
        """
        detalle = "Primer parrafo.\n\nBcc: victima@otrositio.com\n\nSegundo parrafo."
        mensaje = avisos.armar(solicitud(detalle=detalle))
        self.assertIsNone(mensaje["Bcc"])
        self.assertEqual(mensaje["To"], "administracion@ejemplo.cl")
        self.assertIn("Bcc: victima@otrositio.com", mensaje.get_content())

    def test_el_tipo_tiene_que_ser_uno_de_los_del_formulario(self):
        # Los cinco de PRIVACY_TYPES en aportes.mjs:13. Si alla cambian y aca
        # no, esta prueba es la que avisa.
        for tipo in ["acceso", "correccion", "eliminacion", "retiro", "otro"]:
            with self.subTest(tipo=tipo):
                self.assertIn(tipo, avisos.armar(solicitud(tipo=tipo))["Subject"])
        with self.assertRaises(ValueError):
            avisos.armar(solicitud(tipo="borrar-la-base"))

    def test_el_detalle_fuera_de_rango_se_rechaza(self):
        # Los mismos limites que valida aportes.mjs antes de guardar: 10 a 2000.
        for detalle in ["corto", "x" * 2001, ""]:
            with self.subTest(largo=len(detalle)):
                with self.assertRaises(ValueError):
                    avisos.armar(solicitud(detalle=detalle))

    def test_un_cuerpo_sin_los_campos_no_revienta(self):
        # Llega por HTTP, asi que puede llegar cualquier cosa. Lo que no puede
        # es que sea un error 500 en vez de un 400.
        for pedido in [{}, {"folio": None}, {"folio": 7, "correo": []}]:
            with self.subTest(pedido=pedido):
                with self.assertRaises(ValueError):
                    avisos.armar(pedido)


if __name__ == "__main__":
    unittest.main()
