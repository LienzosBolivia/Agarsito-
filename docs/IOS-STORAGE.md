# Almacenamiento en iPhone y iPad

El editor guarda los modelos y los avances en el dispositivo. Safari y una aplicación instalada en la pantalla de inicio pueden mantener almacenes separados. Hay que cargar los modelos y solicitar protección dentro del mismo entorno que se utilizará para editar.

## Cambios

- Se comprueba `navigator.storage.persisted()` y se solicita `persist()` en la app instalada y con la primera interacción. El panel **Almacenamiento del dispositivo** permite repetir la solicitud y muestra el resultado real y la cuota estimada.
- Se espera a que termine cada escritura de modelos, también cuando LaMa informa del progreso. Se conserva el nombre de las cachés anteriores para reutilizar las descargas existentes.
- Si Cache Storage falla, se intenta guardar el archivo como Blob en IndexedDB. Ambos mecanismos siguen sujetos a las políticas de almacenamiento de iOS; la alternativa no evita un borrado completo del sitio.
- SAM utiliza el mismo adaptador, conservando su caché anterior `transformers-cache`. Los demás modelos mantienen la comprobación SHA-256 antes de usar o guardar un archivo.
- Los fallos de guardado se muestran sin impedir el uso del modelo durante la sesión. Un modelo que no quedó guardado podría volver a descargarse.
- El manifiesto configura el modo `standalone`, una URL de inicio estable y los iconos de instalación. El service worker conserva una copia del editor para abrir su interfaz sin conexión y mantiene los encabezados de aislamiento usados por LaMa. No duplica los modelos ni borra sus cachés al actualizarse.

El motor ONNX/Transformers sigue cargándose desde sus proveedores externos. La copia de la interfaz no garantiza inferencia completamente sin conexión. No se ha añadido un servidor, cuentas ni subida de fotos o modelos del usuario.

## Límites de iOS

La Storage API está soportada completamente desde Safari/iOS 17. WebKit decide si concede persistencia mediante heurísticas, incluida la instalación en la pantalla de inicio; no necesariamente muestra un diálogo. La cuota estimada no equivale al espacio físico libre ni garantiza que toda escritura tenga éxito. Borrar los datos del sitio o desinstalar la app puede eliminar el contenido.

Las apps instaladas tienen una excepción a la limpieza de ITP por siete días de inactividad; no corresponde atribuir toda pérdida de datos a esa regla.

Fuentes oficiales:
- https://webkit.org/blog/14403/updates-to-storage-policy/
- https://webkit.org/blog/11338/cname-cloaking-and-bounce-tracking-defense/
- https://huggingface.co/docs/transformers.js/v3.8.1/api/env

## Comprobación

`node --test tests/model-storage.test.cjs` cubre concesión/denegación/ausencia de persistencia, espera de escritura, reutilización de caché previa, alternativa IndexedDB, aviso de fallo, rechazo de archivos corruptos, configuración de ambas entradas y recuperación de la interfaz sin conexión. Son pruebas automatizadas con APIs simuladas; queda pendiente probar en un iPhone real.

La suite completa conserva cinco fallos que también aparecen en el commit anterior: `frame-background`, `frame-restore`, `mesh-adjust-controls`, `separate-layer` y `single-stage`. No se han cambiado esas funcionalidades para este trabajo.

### Prueba en el dispositivo

1. Abrir la versión actualizada y revisar **Almacenamiento del dispositivo**.
2. Desde Safari, usar Compartir → Añadir a pantalla de inicio si aún no está instalada. No borrar datos ni desinstalar una app con avances pendientes.
3. Abrir desde ese icono y tocar **Proteger almacenamiento** si la protección no está confirmada. Si el navegador no la concede, el panel lo indicará.
4. Cargar un modelo y esperar hasta que termine el guardado. Cerrar la app, volver a abrirla y usar el mismo modelo: debe recuperarse de la caché, sin descargar el archivo otra vez.
5. Probar por separado SAM y LaMa y recuperar un avance guardado. Repetir tras reiniciar el iPhone. El código no puede asegurar persistencia hasta comprobar la concesión y el comportamiento de ese dispositivo.
