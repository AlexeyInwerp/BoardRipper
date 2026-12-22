<!-- i18n: translated from instructions.md @74071e32c20c; machine translation, not yet vetted -->

# Primeros pasos

DTIT Repair AI muestra un boardview y su esquemático en PDF uno al lado del otro.
Haga clic en una sección para abrirla. Pulse **?** para ver los atajos de
teclado.

<!-- docker-only -->
## Ejecutarlo en Docker (recomendado)

DTIT Repair AI está pensado para ejecutarse en un contenedor Docker en un NAS o una
estación de trabajo. Escanea las carpetas de placas montadas y crea una
biblioteca con todas las placas y PDF que encuentra. No hay que importar nada a
mano.

- **`/library`** — monte aquí sus carpetas de placas; basta con solo lectura.
  Cada subcarpeta se convierte en un grupo de la Biblioteca. Se pueden montar
  varias carpetas, por ejemplo `/path/MacBooks:/library/MacBooks:ro`.
- **`/data`** — con escritura. Los archivos que se sueltan en la aplicación se
  guardan aquí y se conservan tras un reinicio.
- Abra el puerto del host en un navegador. La primera visita pregunta si debe
  indexar la biblioteca; después, marque **Reindexar en cada inicio** ahí o en
  Ajustes ▸ Biblioteca, o pulse **Escanear ahora** cuando haya añadido
  archivos.
- La Biblioteca también puede replicar una carpeta remota WebDAV o CopyParty
  de forma programada (Ajustes ▸ Biblioteca), y el contenedor se actualiza
  solo a partir de una versión firmada.

También se puede ejecutar desde el código fuente, pero la biblioteca escaneada
es la razón para usar el contenedor.

<!-- /docker-only -->

## Abrir un archivo

- Suelte un archivo de placa en cualquier parte de esta ventana. Formatos
  admitidos: `.bvr` / `.bv`, `.brd` (OpenBoardView, Cadence Allegro o EAGLE),
  `.bdv` / `.asc`, `.fz`, `.cae`, `.cad` (GenCAD o Mentor Neutral), `.pcb`
  (XZZ), `.tvw`, `.pcbdoc` (Altium) y `.kicad_pcb`.
- Suelte también un esquemático en PDF. Se abre en un panel lateral y queda
  vinculado a la placa.
- ¿Sin arrastrar y soltar (tableta, teléfono)? Use el botón **Abrir** de la
  barra de herramientas. Seleccione una placa y su PDF a la vez y se abren
  ambos.
- **⌘O** / **⌘P** abren el mismo selector.
<!-- docker-only -->
- En Docker, abra la pestaña **Biblioteca** y haga clic en cualquier placa.
<!-- /docker-only -->

<!-- docker-only -->
## La Biblioteca

La pestaña **Biblioteca** de la barra lateral es donde la instalación con Docker
vale la pena.

- Dos índices, en este orden. El **índice de archivos** recorre las carpetas
  montadas y crea la lista de placas y PDF — unos 200 archivos por segundo, y
  todo lo demás depende de él. Después, el **índice de texto de PDF** extrae el
  texto de cada esquemático para la búsqueda de texto completo; es lento, se
  ejecuta en segundo plano, arranca solo cuando termina el índice de archivos y
  se puede dejar funcionando sin problema.
- **Vincular** empareja cada placa con su esquemático por nombre, número de
  placa, similitud o "el único PDF de la carpeta". Las reglas se editan en
  Ajustes ▸ Biblioteca, con una vista previa antes de escribir nada.
- **N.º placa** agrupa todo por número de placa y modelo. Las copias idénticas
  byte a byte en distintas carpetas se muestran una sola vez.
- **PDF** busca en el texto completo de cada esquemático indexado. Escriba un
  componente o un valor y salte a la página. Marque PDF como **donantes** para
  tener un conjunto de referencia.
- **Carpetas** explora la base de datos indexada o el sistema de archivos en
  vivo.

<!-- /docker-only -->

## Vincular placa y PDF

- Haga clic en el botón **∞** de una pestaña de placa o de PDF para
  vincularlos. Una vez vinculados, al hacer clic en un componente de la placa
  el esquemático salta a él. **⇶ Seguir PDF** en la placa lo activa y
  desactiva.
- Dos PDF se pueden vincular de la misma forma para saltar entre hojas por
  designador.

## Dentro de una pestaña de placa

Los pequeños botones superpuestos actúan sobre la placa activa:

- **☰** abre el panel de la pestaña: **Info**, **Capas**, **Buscar**,
  **Revisiones** y **Lista de trabajo**. Las placas de una capa empiezan en
  Info; las de varias capas, en Capas.
- **⇶** seguir PDF, intercambiar desplazar/zoom, ajustar la placa, información
  al pasar el cursor, **◐** atenuar el resto, líneas de red, fantasmas de la
  cara oculta.
- Clic derecho en un componente: ocultar, enviar al fondo, copiar, buscar en el
  PDF, añadir a la lista de trabajo. Las mediciones en modo diodo y de voltaje
  de **OpenBoardData** aparecen aquí cuando existen.
- **Mayús+clic** en un componente lo añade a la **Lista de trabajo**. La lista
  de trabajo guarda marcas y notas de una reparación y se puede exportar.

## Navegación

- **Arrastrar** y **desplazar** mueven y hacen zoom. Cambie las asignaciones en
  *Ajustes rápidos* más abajo, o haga clic en **Configurar con un gesto** y
  muestre el gesto que quiere.
- **Pellizcar** siempre hace zoom. **Desplazar con dos dedos** hace lo mismo
  que la rueda del ratón.
- **Espacio** voltea entre cara superior e inferior. Haga clic en un pin o un
  componente para resaltar su red.
- En un **PDF**, los botones a la derecha de las flechas de página giran la
  página, la reflejan y cambian entre una sola página y desplazamiento
  continuo. Con el PDF enfocado, **Q / E** giran y **⌘↑** refleja.

### Teclas de videojuego

- **W / A / S / D** desplazan, **Q / E** giran 90°, **Shift+W / Shift+S**
  hacen zoom, **`~`** (la tecla a la izquierda de `1`) muestra u oculta la
  Biblioteca en la barra lateral.
- **?** abre la lista completa de atajos.

**AZERTY:** los atajos siguen la posición de la tecla, no la letra. Desplazar
con Z/Q/S/D, girar con A/E.

## Consejos

- Abra varias placas. Cada una tiene su propia pestaña. Arrastre las pestañas
  para dividir la vista.
- Las placas se comparan con la base de datos de referencia incorporada (marca,
  familia, modelo) y se guardan en caché en IndexedDB, así que volver a abrirlas
  es instantáneo.
- Las marcas de agua de talleres en los PDF de esquemáticos se pueden filtrar
  (Ajustes ▸ PDF).

## Comentarios

¿Ha encontrado un problema de lectura de archivos o un fallo de renderizado?
Abra un issue en [GitHub](https://github.com/alexeyinwerp/boardripper/issues).
Los archivos de ejemplo ayudan mucho.
