# Editor de vídeo para redes

Editor de vídeo gratuito y local para Windows, pensado para **TikTok/Reels/Shorts (9:16)**, **YouTube (16:9)**, cuadrado, 4:5 y **vídeo 360 (Insta360)**. Un mismo proyecto exporta a varios formatos a la vez, y cada clip puede tener un encuadre distinto en cada uno.

Además, **una IA puede editar por ti**: el editor tiene una línea de comandos y un formato de "receta" pensados para que Claude (u otra IA) monte, subtitule y exporte vídeos sin tocar la ventana.

![El editor](docs/captura.png)

**Qué hace**

- Cortes, recortes, velocidad, transiciones, textos con animación, efectos de color, LUTs.
- **Subtítulos automáticos** en local con Whisper, con estilos tipo TikTok (karaoke, palabra a palabra…). Nada se sube a internet.
- Quitar silencios, detectar cambios de plano, reducir ruido, normalizar volumen, bajar la música cuando se habla.
- **Voz limpia**: quita viento, mar y motor con IA (DeepFilterNet), en local.
- **Estabilización con giroscopio** (Gyroflow) para cámaras de acción y móviles, o midiendo la imagen si el vídeo no trae datos del sensor.
- **Zoom automático** en los cortes, para que los saltos al quitar silencios parezcan hechos a propósito. Se pone y se quita con un interruptor.
- **Cortar al ritmo de la música**: detecta el tempo y ajusta los cortes a los golpes.
- **Auto-reencuadre** siguiendo la cara para pasar un vídeo horizontal a vertical.
- **360**: reencuadrar a vídeo plano con movimientos de cámara, planeta pequeño, o exportar 360 nativo para YouTube.
- Exporta H.264, HEVC, ProRes, AV1, WebM y GIF. Usa la GPU NVIDIA si puede; si no, reparte el vídeo en tramos entre los núcleos del procesador.
- Los vídeos HDR del móvil (HLG y HDR10) se convierten a color normal (SDR), y las fotos giradas se importan derechas.

## Instalar (Windows 10/11)

1. **Descarga** el proyecto: botón verde **Code → Download ZIP** y descomprímelo, o:
   ```powershell
   git clone https://github.com/Zeric99/editor-de-video.git
   ```
2. Doble clic en **`Instalar.bat`**. Si falta algo, te pregunta antes de instalarlo:
   - Node.js;
   - FFmpeg;
   - las dependencias;
   - el modelo de subtítulos (550 MB);
   - DeepFilterNet (voz limpia, 27 MB) y Gyroflow (estabilización, 84 MB). Son opcionales: si no se bajan, el editor usa alternativas más simples.

   La primera vez tarda unos minutos.
3. Doble clic en **`Abrir Editor.bat`**.

Requisitos: Windows 10 u 11, unos 2 GB libres y conexión para la instalación. Python solo hace falta para exportar vídeo 360 nativo. Con una gráfica NVIDIA exporta más rápido, pero no es obligatoria.

### ¿Usas una IA (Claude Code, Codex, Cursor…)?

Pásale este mensaje y que lo haga ella:

> Descarga https://github.com/Zeric99/editor-de-video en una carpeta, instálalo con `powershell -ExecutionPolicy Bypass -File scripts/instalar.ps1 -Si` y lee `AGENTS.md`. A partir de ahí, cuando te pida editar un vídeo, usa su línea de comandos.

Luego pídele cosas normales: *«quítale los silencios a este vídeo, ponle subtítulos estilo TikTok y un título al principio, y sácalo en vertical y en horizontal»*.

## Flujo típico

1. **Medios → Importar**, o arrastra los archivos a la ventana. Acepta MP4, MOV, MKV, WebM, AVI, MTS, imágenes, audio, `.insv`/`.insp` y equirectangulares.
   Al importar se generan proxies ligeros para editar con fluidez; el export usa siempre el original.
2. Arrastra los medios al timeline. Funciona así:
   - **S** corta en el cabezal.
   - Los bordes recortan.
   - El imán ajusta a bordes y al cabezal.
3. **Transiciones**: arrástralas sobre el inicio de un clip. El clip se solapa con el anterior.
4. **Texto**: elige un estilo y edítalo en el panel derecho.
5. **Subtítulos → Generar**: los transcribe Whisper en local (español por defecto, unos segundos).
   - Elige el estilo (karaoke tipo TikTok, pop, impacto…).
   - Corrige palabras en la lista.
   - Puedes importar o exportar SRT.
6. Formatos (arriba, TikTok/YouTube): cambia de formato para ver cómo queda en cada uno.
   - En el inspector, **Encuadre → "Propio"** encuadra ese clip distinto solo en ese formato.
   - **Herramientas → Auto-reencuadre** sigue la cara automáticamente.
7. **Exportar**: marca los formatos y elige la calidad. Puedes cerrar el diálogo y seguir editando mientras exporta. Si cancelas o falla, el vídeo que ya tenías con ese nombre no se toca.

## Herramientas rápidas

- **Zoom automático**: sin nada seleccionado, en el panel derecho (Proyecto). Actívalo y elige cuánto acerca. Alterna encuadre normal y acercado en cada corte de la pista de vídeo principal. Con "También cada" cambia también dentro de los clips largos. No toca los clips: lo apagas y todo vuelve a estar como antes.
- **Voz limpia** (viento, mar, motor): selecciona el clip → Audio → **Voz limpia**. "Intensidad" baja deja algo de ambiente. Se aplica al exportar; la primera vez tarda un poco y luego queda en caché. "Reducir ruido suave" es la opción rápida de antes, para ruidos ligeros.
- **Estabilizar**: selecciona el clip → Color y efectos → **Estabilizar**:
  - *Básica* es el deshake de FFmpeg.
  - *Giroscopio* usa Gyroflow con los datos del sensor de la cámara (GoPro, DJI, Insta360 de una lente, Sony, móviles con app de registro…). Si el vídeo no los trae, mide el movimiento con la imagen.
  - Se aplica al exportar y la copia estabilizada queda en caché. Con 360 no funciona: estabiliza en Insta360 Studio (FlowState).
- **Cortar al ritmo**: pon la música en una pista de audio, selecciónala → Ritmo → **Detectar ritmo**. Salen marcas amarillas en cada golpe. Elige cada cuántos golpes cortar y pulsa **Ajustar cortes al ritmo**: los clips de la pista principal se colocan seguidos y cada corte cae en un golpe. Los vídeos solo se acortan (nunca se inventa metraje); las fotos se alargan o acortan al golpe más cercano. Ctrl+Z lo deshace.

## Atajos

| Tecla | Acción |
|---|---|
| Espacio | Reproducir / pausa |
| ← / → | Fotograma anterior / siguiente (Mayús = 1 s) |
| J / K / L | Atrás 1 s / pausa / reproducir |
| S | Cortar en el cabezal (clips seleccionados o todos los de debajo) |
| I / O | Recortar inicio / final del clip seleccionado al cabezal |
| Supr | Borrar (Mayús+Supr = borrar y cerrar hueco) |
| Ctrl+C / Ctrl+V / Ctrl+D | Copiar / pegar en el cabezal / duplicar |
| Ctrl+Z / Ctrl+Y | Deshacer / rehacer |
| Ctrl+S / Ctrl+O / Ctrl+I / Ctrl+E | Guardar / abrir / importar / exportar |
| Ctrl+rueda en el timeline | Zoom |

En la **preview** puedes:

- arrastrar el clip seleccionado para moverlo;
- usar las esquinas o la rueda para escalarlo;
- en clips 360, arrastrar para mirar alrededor y usar la rueda para cambiar el FOV.

El botón del ojo con marco, **Comprobar**, renderiza ese fotograma con FFmpeg para comparar con lo que exportará de verdad.

## Insta360

- **Recomendado**: exporta de Insta360 Studio a MP4 equirectangular. Es el mejor cosido y estabilización (FlowState). Gyroflow no estabiliza vídeo 360.
- **Experimental**: importar `.insv`/`.insp` directamente. El editor cose las dos lentes con FFmpeg, sin estabilizar. Si ves la costura, ajusta "FOV lente" o "Intercambiar lentes" en el inspector.
- Un clip 360 puede usarse de dos formas:
  - **Reencuadrado** a vídeo plano, con yaw/pitch/FOV animables por keyframes: el típico vídeo de "cámara invisible". También hay modos planeta pequeño y túnel.
  - **Exportado como 360** nativo, con los formatos "YouTube 360" (4K, 5.7K u 8K). Se le inyectan los metadatos para que YouTube lo reconozca.

## Calidades de exportación

- **Redes (H.264 GPU)**: rápido, ideal TikTok/Instagram.
- **YouTube alta (HEVC GPU)**: más calidad por MB. Por encima de 4096 px usa HEVC automáticamente.
- **Máxima H.264/HEVC (CPU)**: más lento, la mejor compresión.
- **ProRes 422 HQ**: máster para reeditar.
- **AV1**: por CPU salvo en NVIDIA RTX 40 o más nuevas. WebM y GIF también disponibles.

Si NVENC falla, se repite solo por CPU. Si algo falla, el error aparece en la cola de exportación. El log completo queda en `%TEMP%\editor-video\jobs\`.

### Exportar con la GPU (NVIDIA)

El editor comprueba al arrancar si tu FFmpeg puede codificar con la gráfica (NVENC). Si no puede, exporta por CPU: funciona igual, pero más lento. El motivo sale en el diálogo de exportar y con `editor.cmd doctor`.

Caso típico: FFmpeg 9 exige driver NVIDIA 610 o más nuevo, y las GTX 10xx (Pascal) no pasan de la rama 580. Solución: descarga un FFmpeg 8.0.x "full" de [gyan.dev](https://www.gyan.dev/ffmpeg/builds/) y pon su carpeta `bin` en `tools\ffmpeg\bin\`. El editor lo usará en lugar del del sistema. También se puede indicar otra carpeta con la variable `EDITOR_FFMPEG_DIR`.

## Que una IA te edite el vídeo

El editor también funciona sin ventana, desde la línea de comandos (`editor.cmd`). Así Claude, u otra IA, puede montar vídeos por ti. Pídeselo con palabras normales: «quítale los silencios a este vídeo, ponle subtítulos estilo TikTok y un título al principio».

La IA:

1. Mira el material: hojas de miniaturas, transcripción, silencios.
2. Escribe una **receta** (`receta.json`): qué trozos van, textos, música, subtítulos y formatos.
3. Comprueba fotogramas exactos antes de exportar.
4. Exporta a la carpeta `export` junto a la receta.

Si quieres retocar algo tú, que te abra el proyecto: `editor open receta.vproj`. Se abre en el editor; si ya lo tenías abierto, en la misma ventana.

Si la IA cambia el proyecto mientras lo tienes abierto, el editor lo recarga solo. Se puede deshacer con Ctrl+Z. Si tenías cambios sin guardar, te pregunta antes.

Comandos útiles también para ti (en PowerShell, desde esta carpeta):

```powershell
.\editor.cmd help
.\editor.cmd transcribe "C:\ruta\video.mp4"
.\editor.cmd silences "C:\ruta\video.mp4"
.\editor.cmd beats "C:\ruta\musica.mp3"
.\editor.cmd render receta.json
```

Guía para IAs: `AGENTS.md`. Formato de receta: `docs/RECETAS.md`.

## Archivos

- Proyecto: `.vproj` (JSON).
- Hay autoguardado cada 30 s y al cerrar. Al abrir, ofrece recuperar.
- Caché de proxies, voz limpia y vídeos estabilizados: `%APPDATA%\editor-video\cache`. Se puede borrar; se regenera sola.
- DeepFilterNet y Gyroflow se guardan en `tools\deepfilter` y `tools\gyroflow`.

## Desarrollo

```powershell
npm test
```

```powershell
npm run e2e
```

`npm test` comprueba el motor de exportación, la proyección 360, las operaciones de edición, la importación y la CLI. `npm run e2e` abre la app compilada (`npm run build`) y hace un recorrido completo:

- importar;
- montar;
- transcribir;
- capturas;
- exportar;
- usar la interfaz con ratón y teclado: escribir, atajos, recortar, arrastrar y reproducir (solo esta parte: `npm run e2e -- ui`).

Las capturas y los vídeos quedan en `%TEMP%\editor-video-tests\e2e`.

```powershell
npm run dev
```

Arranca con recarga en caliente; F12 abre DevTools.

## Licencia y créditos

El código de este proyecto es MIT (ver [LICENSE](LICENSE)). Usa software libre de terceros, cada uno con su licencia:

- [FFmpeg](https://ffmpeg.org) (se instala aparte);
- [Electron](https://www.electronjs.org), [React](https://react.dev);
- [JASSUB / libass](https://github.com/ThaUnknown/jassub) para los subtítulos;
- [whisper.cpp](https://github.com/ggerganov/whisper.cpp) (MIT) para la transcripción;
- [MediaPipe](https://github.com/google-ai-edge/mediapipe) (Apache 2.0) para detectar caras;
- [RNNoise](https://github.com/xiph/rnnoise) (BSD) para reducir ruido;
- [DeepFilterNet](https://github.com/Rikorose/DeepFilterNet) (MIT / Apache 2.0) para la voz limpia (se descarga aparte);
- [Gyroflow](https://github.com/gyroflow/gyroflow) (GPL-3.0) para la estabilización con giroscopio (programa aparte, se descarga al instalar y se usa por línea de comandos);
- [spatial-media](https://github.com/google/spatial-media) (Apache 2.0) para los metadatos 360;
- fuentes de Google Fonts (SIL Open Font License): Montserrat, Anton, Bebas Neue, Poppins.
