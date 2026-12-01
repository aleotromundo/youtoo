# Cambio de reproducción y Playlist

Fecha: 2026-12-01
Repositorio: `aleotromundo/youtoo`

## Problema corregido

Al elegir canciones desde la portada o desde una búsqueda, la canción nueva se insertaba después de la actual, pero la cola automática anterior permanecía completa. Esto hacía que la Playlist mostrara temas escuchados mucho antes y que la lista visible pareciera desfasada respecto de las elecciones recientes.

## Nueva regla de producto

- Seleccionar una canción desde una tarjeta o resultado significa **Reproducir ahora**.
- **Reproducir ahora** inicia una nueva cola de radio desde esa canción y elimina la cola automática anterior.
- La reproducción continua sigue agregando recomendaciones nuevas al final de la nueva cola.
- Si la reproducción continua está desactivada, queda solo la canción seleccionada.
- **Agregar a la Playlist** sigue siendo la acción explícita para conservar y acumular canciones en la cola actual.
- Las playlists reales de YouTube conservan su propio contenido y contador.
- La selección enviada desde otro dispositivo aplica la misma regla en el reproductor principal.

## Archivos modificados

- `modules/playback-queue.js`: nuevo flujo `startFreshRadioSession()` para reiniciar la cola al seleccionar una canción directamente.
- `modules/core.js`: los comandos remotos `playSong` reutilizan la misma semántica; `addToQueue` no cambia.

## Validaciones

- `node --check modules/playback-queue.js`: OK.
- `node --check modules/core.js`: OK.
- `git diff --check`: OK.
- `python3 verify_search_flow.py`: `ALL_CHECKS_PASSED`.
- Auditoría estática de escritorio, tablet y móvil: los controles existentes conservan sus mismos puntos de entrada; no se agregaron elementos que alteren breakpoints o disposición responsive.
- Auditoría de idioma: los textos nuevos son comentarios internos; la interfaz visible mantiene las cadenas existentes en español.
- Auditoría de acciones: seleccionar/reproducir reinicia; agregar conserva; quitar y reordenar continúan operando sobre la cola actual.
- Repositorio revisado sin cambios ajenos al arreglo antes de la entrega.
