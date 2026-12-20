# Prompt maestro: editor de vídeo para redes (uso personal)

> Borrador v1 (20/12/2026). Se revisó con el usuario antes de ejecutarlo. Las secciones marcadas con **[DECIDIR]** están pendientes.

---

## 0. Objetivo

Construir una app de escritorio para Windows, de uso personal, con lo básico para editar vídeos de redes sociales:

- **Formatos de salida:** vertical 9:16 (TikTok, Reels, Shorts), horizontal 16:9 (YouTube), cuadrado 1:1 y 4:5 (Instagram).
- **Un mismo proyecto puede exportarse en vertical y en horizontal** con encuadre distinto para cada formato. Es la función estrella: grabas una vez y publicas en todas partes.
- **Imprescindible:** cortes, varias pistas, subtítulos automáticos con estilos "TikTok", animaciones y transiciones básicas, texto, música, exportación de calidad y soporte de vídeo 360.
- **Prioridades:** que funcione bien y exporte con buena calidad antes que tener muchas funciones. Mejor reutilizar código libre que escribirlo desde cero.

## 1. Equipo de destino (comprobado)

| Componente | Valor | Consecuencia |
|---|---|---|
| CPU | Intel i7-8700 (6 núcleos / 12 hilos) | La codificación por software (x264/x265) es viable pero lenta para 4K |
| GPU | NVIDIA GTX 1070 Ti, 8 GB | **NVENC H.264 y HEVC sí; AV1 por hardware NO** (Pascal). AV1 solo por software con SVT-AV1. Whisper en GPU con CUDA va bien |
| RAM | 16 GB | Imprescindible usar proxies con material 4K/5.7K/360 |
| FFmpeg | 9.0.1 full (gyan.dev), en el PATH | Incluye `v360`, `ass`, `xfade`, `zoompan`, `lut3d`, `loudnorm`, `arnndn`, `afftdn`, `whisper`, `scdet`, `silencedetect` y `libplacebo`, además de los codificadores NVENC, x264, x265, SVT-AV1 y ProRes. **No incluye `vidstab`**: para estabilizar se usará `deshake` o Gyroflow |
| Node | v24 | Electron + Vite |
| Python | 3.12 | Opcional, para herramientas de IA (faster-whisper, MediaPipe) |

## 2. Arquitectura y stack

**Decisión: app propia con Electron + React + TypeScript y FFmpeg nativo como motor de render.**

- No hacemos un fork de OpenCut ni de otros editores web porque exportan con FFmpeg.wasm (lento y limitado con 4K/360) y OpenCut está en plena reescritura. Sí se pueden consultar como referencia de UI.
- La previsualización es "aproximada pero fiel" y se hace en el navegador sobre proxies. **La exportación es exacta y la hace siempre FFmpeg nativo.**

```
editor-video/
├─ electron/            # proceso main: ficheros, jobs de FFmpeg, whisper, proxies, cola de exportación
│  ├─ ffmpeg/           # builder del filtergraph (proyecto JSON -> comando ffmpeg)
│  ├─ jobs/             # cola con progreso y cancelación (parsear -progress pipe:1)
│  └─ ai/               # whisper, detección de silencios, auto-reframe
├─ src/                 # renderer React
│  ├─ timeline/         # timeline multipista
│  ├─ preview/          # compositor canvas/WebGL + visor 360 (Three.js)
│  ├─ inspector/        # propiedades del clip, keyframes, estilos
│  ├─ media-bin/        # biblioteca de medios
│  └─ export/           # diálogo de presets
├─ shared/              # tipos del modelo de proyecto (fuente de verdad)
├─ assets/              # fuentes, LUTs, modelos rnnoise, presets de subtítulos
└─ tests/               # tests del builder de FFmpeg + clips de prueba sintéticos
```

**Stack:** Electron, Vite, React 19, TypeScript, Zustand (estado + undo/redo con historial de parches), Tailwind y shadcn/ui para la interfaz, y electron-builder para empaquetar (opcional: también puede usarse con `npm run dev`).

### Modelo de proyecto (fuente de verdad)
Es un JSON (`*.vproj`) serializable, con guardado automático cada 30 s y copias versionadas.

```ts
Project { id, name, fps, outputs: Output[], tracks: Track[], assets: Asset[], subtitles: SubtitleTrack[] }
Output  { id, label: "TikTok"|"YouTube"|..., width, height, framing: Record<clipId, Transform> } // encuadre por formato
Track   { id, kind: "video"|"audio"|"text"|"subtitle", clips: Clip[], muted, locked }
Clip    { id, assetId, start, in, out, speed, volume, transform: Keyframed<Transform>,
          effects: Effect[], transitionIn?: Transition, view360?: Keyframed<View360> }
View360 { yaw, pitch, roll, fov }   // reencuadre de vídeo 360
```

El builder `project -> ffmpeg args` es una **función pura con tests unitarios**. Es la pieza más crítica.

## 3. Piezas reutilizables (gratis / open source)

| Necesidad | Qué usamos | Licencia | Notas |
|---|---|---|---|
| Motor de render y decodificación | **FFmpeg** (ya instalado) | GPL/LGPL | Lee prácticamente cualquier formato |
| Timeline | `@xzdarcy/react-timeline-editor` como base, o uno propio si se queda corto | MIT | Arrastrar, recortar, ajuste magnético, zoom |
| Forma de onda del audio | **wavesurfer.js** o picos precalculados con FFmpeg | BSD-3 | Precalcular picos es más ligero |
| Subtítulos automáticos | **whisper.cpp** (binarios CUDA para Windows desde las releases de GitHub) con el modelo `large-v3-turbo` | MIT | Marcas de tiempo por palabra. Alternativa: faster-whisper (Python) |
| Render de subtítulos | Formato **ASS** + `libass` dentro de FFmpeg | ISC | Karaoke palabra a palabra (`\k`), fades y movimiento |
| Preview de subtítulos idéntica al export | **JASSUB** (libass compilado a WASM) | MIT | Misma librería en la preview y en el export |
| Transiciones | Filtro `xfade` de FFmpeg (unas 50 integradas) + gl-transitions para la preview en WebGL | MIT | |
| Visor y reencuadre 360 | **Three.js** (esfera equirectangular) | MIT | Preview interactiva arrastrando con el ratón |
| Export 360 → plano | Filtro `v360` de FFmpeg + `sendcmd` para animar yaw/pitch/fov | GPL | |
| Metadatos 360 para YouTube | **google/spatial-media** (spatialmedia) | Apache-2.0 | Sin esto YouTube no reconoce el vídeo como 360 |
| Estabilización (360/acción) | **Gyroflow** (app externa, usa los datos del giroscopio) | GPL-3 | Insta360 y GoPro llevan datos de giroscopio. Fase 5 |
| Quitar silencios / jump cuts | `silencedetect` de FFmpeg (propio) o **auto-editor** | Unlicense | |
| Auto-reencuadre 16:9 → 9:16 siguiendo caras | **MediaPipe** Face Detection | Apache-2.0 | Fase 5 |
| Reducción de ruido de voz | `arnndn` + modelos de **richardpl/arnndn-models** | BSD | También `afftdn` |
| Normalizar volumen para redes | `loudnorm` a -14 LUFS | — | |
| Corrección de color / looks | Filtro `lut3d` con packs de LUTs gratuitos (.cube) | Varía | |
| Detección de escenas | `scdet` de FFmpeg / PySceneDetect | BSD | |
| Fuentes | Google Fonts: Montserrat, Anton, Bebas Neue, Poppins, Inter | OFL | Se incluyen en `assets/fonts` |
| Música y efectos de sonido | YouTube Audio Library, Pixabay Music, Freesound (CC0), Mixkit | Gratis | Carpeta "Biblioteca" que la app indexa |
| Iconos de la UI | lucide-react | ISC | |

## 4. Formatos de entrada

- **Vídeo:** MP4, MOV, MKV, AVI, WebM, MTS/M2TS, HEVC/H.265 de móvil, ProRes, vídeos de móvil con fps variable y GIF.
- **Imagen:** JPG, PNG, WebP y HEIC (si FFmpeg lo decodifica). También PNG con transparencia como overlay.
- **Audio:** MP3, WAV, M4A/AAC, FLAC y OGG.
- **360 (cámara Insta360):** dos caminos:
  - **Recomendado:** exportar desde **Insta360 Studio** (gratis) en equirectangular 360, con el códec H.265 o ProRes y con la estabilización FlowState y el bloqueo de horizonte activados. Así la costura y la estabilización salen con la calibración oficial de la cámara, que nosotros no tenemos. Después se importa ese MP4 o MOV a la app.
  - **Experimental:** importar el `.insv` en crudo. Puede llegar como dos ficheros (`_00_` y `_10_`, uno por lente) o como un fichero con dos pistas de vídeo, según el modelo y la resolución. Se cosen con `hstack` + `v360=input=dfisheye:ih_fov=~200:iv_fov=~200`, con un FOV ajustable desde la app para afinar la costura. La costura será peor que la oficial y no habrá estabilización salvo que se pase por **Gyroflow**, que lee el giroscopio de los `.insv`. Sirve para revisar o descartar clips rápido sin pasar por Studio.
  - Las fotos `.insp` se tratan igual (como imagen de doble ojo de pez) y los JPG equirectangulares se importan directamente.
- **Overlays con alfa:** ProRes 4444 o WebM VP9 con alfa, por ejemplo renders de Remotion o HyperFrames.

**Proxies obligatorios:** al importar, se genera en segundo plano un proxy H.264 de 540p o 720p con fps constante e intra-frame frecuente (`-g 15`) con NVENC. Electron no reproduce bien HEVC, ProRes ni 5.7K, y además así el scrub va fluido. La exportación siempre usa el original.

## 5. Funcionalidades por fases

### Fase 0: Base
- Proyecto Electron + Vite + React + TS funcionando, con FFmpeg y ffprobe detectados (comprobar la versión y los filtros necesarios al arrancar).
- Modelo de proyecto, guardar/abrir y guardado automático.
- Biblioteca de medios: importar arrastrando, miniaturas, duración, resolución, códec, detección automática de 360 (relación 2:1 + metadatos) y cola de proxies con barra de progreso.
- **Criterio:** importo 5 ficheros de formatos distintos y veo miniaturas y metadatos, y los proxies se generan.

### Fase 1: Edición básica + exportación (MVP)
- Timeline multipista: V1-V3, texto, subtítulos y A1-A3. Arrastrar, recortar bordes, dividir en el cabezal (`S`), borrar con y sin cerrar hueco, ajuste magnético, zoom, selección múltiple, copiar y pegar.
- Atajos: espacio, J/K/L, ←/→ fotograma a fotograma, `Ctrl+Z`/`Ctrl+Shift+Z`, `I`/`O`.
- Preview en canvas/WebGL que compone las pistas a partir de los proxies, con selector de formato de lienzo (9:16 / 16:9 / 1:1 / 4:5) y guías de zona segura de TikTok/Reels (dónde tapan los botones y el texto de la app).
- Inspector del clip: posición, escala, rotación, opacidad, recorte, volumen y velocidad (0.25×–4×, con `setpts` + `atempo`).
- Encuadre por formato de salida: el mismo clip con transformación distinta en 9:16 y en 16:9.
- **Exportación** con cola, progreso, tiempo estimado y cancelación. Presets:

| Preset | Resolución | Vídeo | Audio |
|---|---|---|---|
| TikTok / Reels / Shorts | 1080×1920, 30 o 60 fps | H.264 High, NVENC `-preset p7 -rc vbr -cq 19`, ~16 Mbps | AAC 320k, -14 LUFS |
| YouTube 1080p | 1920×1080 | H.264, ~16 Mbps | AAC 320k |
| YouTube 1440p / 4K | 2560×1440 / 3840×2160 | HEVC NVENC, 35–60 Mbps (YouTube asigna mejor códec a las subidas en 1440p o más) | AAC 320k |
| YouTube 360 | 3840×1920, 5760×2880 o 7680×3840 equirectangular | HEVC + inyección de metadatos con spatial-media (NVENC Pascal llega a 8K en HEVC; si falla, x265) | AAC 320k |
| Máster / intermedio | Original | ProRes 422 HQ | PCM |
| Calidad máxima (lento) | Cualquiera | x264/x265 por software, `-crf 16 -preset slow` | AAC 320k |
| GIF / WebM | Corta | paletteuse / VP9 | — |

- Exportar todos los formatos del proyecto de una vez (vertical + horizontal).
- "Comprobar fotograma": renderiza con FFmpeg el fotograma bajo el cabezal para compararlo con la preview.
- **Criterio:** monto un vídeo con 3 clips, cortes y música, y lo exporto en 9:16 y en 16:9. El resultado se reproduce bien y coincide con la preview.

### Fase 2: Subtítulos
- Transcripción automática del clip o de todo el timeline con whisper.cpp (CUDA, español por defecto, otros idiomas seleccionables), con marcas de tiempo por palabra.
- Editor de subtítulos: lista editable sincronizada con el timeline, partir y unir líneas, ajustar tiempos y buscar y reemplazar.
- **Estilos predefinidos:**
  - "TikTok karaoke": palabra activa resaltada en color.
  - "Pop": palabra a palabra con escala.
  - "Clásico": abajo con caja.
  - "MrBeast-like": mayúsculas, contorno grueso y sombra.
  - "Minimal".
- Cada estilo admite cambiar fuente, color, contorno, sombra, posición y número máximo de palabras por línea. Las posiciones se adaptan a la zona segura de cada formato.
- Emojis opcionales y resaltado manual de palabras clave.
- Importar y exportar SRT, VTT y ASS. Opción de subtítulos quemados o archivo aparte.
- Preview con JASSUB, idéntica al render.
- **Criterio:** un clip de 1 minuto hablando en español se transcribe en menos de 1 minuto en la GTX 1070 Ti y el estilo karaoke sale igual en la preview y en el export.

### Fase 3: Animaciones, transiciones y texto
- **Animaciones de entrada y salida del clip:** fundido, zoom in/out (Ken Burns), deslizar, pop/escala, girar y desenfoque.
- **Efecto "punch-in":** zoom rápido sobre la cara, muy habitual en TikTok.
- **Keyframes** de posición, escala, rotación, opacidad y volumen, con curvas lineal, ease-in/out y bezier. Se editan en el inspector y se ven como rombos en el clip.
- **Transiciones entre clips:** fade, dissolve, wipe, slide, zoom, circle y fundido a negro (vía `xfade`). Se arrastran al corte desde un panel.
- **Texto:** títulos con plantillas animadas (aparecer letra a letra, rebote, máquina de escribir) y lower-thirds sencillos.
- **Efectos:** brillo, contraste, saturación, temperatura, LUT, viñeta, desenfoque, nitidez, blanco y negro, velocidad y congelar fotograma.
- **Fondo para vídeos horizontales en vertical:** la propia imagen desenfocada detrás (estilo TikTok).
- **Criterio:** cada animación y transición se ve igual (±1 fotograma) en la preview y en el export.

### Fase 4: Vídeo 360
- Visor 360 interactivo en la preview (Three.js): arrastrar para mirar y rueda para el FOV.
- **Reencuadre:** convertir el 360 en un plano normal (9:16 o 16:9) eligiendo hacia dónde mira la cámara, con keyframes de yaw/pitch/roll/FOV. Es lo que hacen Insta360 Studio y GoPro Player.
- Export con `v360=input=e:output=flat` más un fichero `sendcmd` generado con los valores interpolados por fotograma.
- **Efectos 360 típicos:** "tiny planet" (proyección estereográfica), "túnel" (estereográfica invertida), giros rápidos de transición y horizonte nivelado (corregir el roll).
- Exportar en 360 nativo (equirectangular) con metadatos para YouTube.
- **Criterio:** un clip 360 reencuadrado con 3 keyframes se exporta en 9:16 con movimiento suave y sin saltos, y un export 360 nativo se reconoce como 360 al subirlo a YouTube.

### Fase 5: Extras
- **Quitar silencios automáticamente** (jump cuts) con umbral y margen ajustables, y vista previa de lo que se cortará antes de aplicarlo.
- **Auto-reencuadre 16:9 → 9:16 siguiendo la cara** con MediaPipe, convertido en keyframes editables.
- **Audio:** reducción de ruido, normalización, ducking (bajar la música automáticamente cuando hay voz), fade in/out y ecualizador básico.
- **Detección de escenas** para trocear un clip largo automáticamente.
- **Estabilización:** `deshake`, o integración con Gyroflow para cámaras 360 y de acción.
- **Miniaturas:** elegir un fotograma, añadir texto y exportar PNG 1280×720 / 1080×1920.
- **Plantillas de proyecto** (intro + cuerpo + outro con tu estilo) y "kit de marca" (fuentes, colores, logo y marca de agua).
- **Importar overlays** renderizados con Remotion o HyperFrames, enlazando con los pipelines que ya tienes.

## 6. Reglas para quien lo implemente

1. Trabajar por fases y no empezar una fase sin cumplir el criterio de la anterior.
2. El builder de FFmpeg es una función pura `(project, outputId) -> string[]`, con tests unitarios por cada efecto y transición. Hay que loguear el comando completo de cada export para poder depurarlo.
3. Generar clips de prueba sintéticos con FFmpeg (`testsrc2`, `sine`, un equirectangular de prueba) para que los tests no dependan de material personal.
4. No bloquear la UI: todo trabajo pesado (proxies, whisper, export) va en el proceso main o en workers, con progreso y cancelación.
5. Si NVENC falla, caer automáticamente a x264/x265.
6. Las rutas con espacios y acentos tienen que funcionar (la carpeta del proyecto ya tiene espacios). Pasar argumentos como array, nunca como un string concatenado al shell.
7. Interfaz en español, tema oscuro y diseño tipo CapCut/Premiere simplificado: biblioteca a la izquierda, preview en el centro, inspector a la derecha y timeline abajo.

## 7. Fuera de alcance (por ahora)
Colaboración online, edición en la nube, publicación directa en redes, corrección de color avanzada por nodos, multicámara sincronizada, IA generativa de vídeo y versión móvil.

## 8. Pendiente de decidir
- ~~Cámara 360~~ → **Insta360** (decidido). Opcional: el modelo exacto (X3/X4/X5…) para fijar los FOV por defecto del modo crudo y la resolución de los presets 360 (5.7K o 8K).
- **[DECIDIR]** ¿Fase 0 + 1 + 2 en la primera ejecución (MVP con subtítulos) y el resto después?
- **[DECIDIR]** ¿Algún estilo de subtítulos o de edición concreto que quieras copiar (un creador de referencia)?
