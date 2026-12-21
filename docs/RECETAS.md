# Formato de receta (`receta.json`)

Una receta describe un vídeo en JSON. `editor build` la convierte en un proyecto `.vproj`, que se abre y retoca en el editor. `editor render` la exporta directamente.

- **Rutas**: absolutas o relativas a la carpeta de la receta.
- **Tiempos**: segundos (`12.5`) o `"m:ss.s"` (`"1:02.5"`).
- **Posiciones**: `x`/`y` en fracción del lienzo, con `0` en el centro. `x: 0.25` es un cuarto de ancho a la derecha; `y: -0.3` es arriba.

## Ejemplo completo

```json
{
  "name": "Lubina en el puerto",
  "outputs": ["vertical", "horizontal"],
  "clips": [
    { "src": "C:/videos/GX010203.MP4", "keep": [[3.2, 9.8], [12.0, 18.4]], "fit": "contain", "effects": { "blurFill": true } },
    { "src": "C:/videos/lubina.mp4", "in": "0:05", "out": "0:09.5", "transition": "fade", "loop": "kenBurnsIn" },
    { "src": "C:/videos/insta360.mp4", "out": 4, "transition": { "type": "circleopen", "duration": 0.6 },
      "view360": { "yaw": [[0, 0], [4, 120]], "fov": 100 } }
  ],
  "overlays": [
    { "src": "logo.png", "at": 0, "dur": 4, "x": 0.33, "y": -0.42, "scale": 0.18, "animIn": "fade",
      "framing": { "horizontal": { "x": 0.4, "y": -0.38, "scale": 0.12 } } }
  ],
  "texts": [
    { "text": "¡MIRA ESTA LUBINA!", "preset": "gancho", "at": 0.2, "dur": 2.5 },
    { "text": "Puerto de Barcelona", "preset": "rotulo", "at": { "clip": 0, "t": 13.1 }, "dur": 2.5 }
  ],
  "audio": [ { "src": "musica.mp3", "volume": 0.25, "fadeIn": 1, "fadeOut": 2, "loop": true } ],
  "subtitles": { "auto": true, "lang": "es", "style": "tiktok" },
  "export": { "preset": "social", "srt": true }
}
```

## Campos

### Raíz
| campo | qué es |
|---|---|
| `name` | nombre del proyecto y de los archivos exportados |
| `fps` | por defecto 30 |
| `outputs` | formatos de salida (ver abajo). Por defecto `["vertical", "horizontal"]`. El primero es el "principal" |
| `clips` | **secuencia principal**: se colocan uno detrás de otro en la pista Vídeo 1 |
| `overlays` | vídeos o imágenes **encima** (logos, picture-in-picture, fotos) en un momento dado |
| `texts` | títulos y rótulos |
| `audio` | música, efectos, voz en off |
| `subtitles` | subtítulos automáticos (Whisper) o desde `.srt` |
| `cutSilences` | `true` o `{ "thresholdDb": -35, "minSilence": 0.5, "padding": 0.12 }`: quita silencios de todos los clips principales |
| `autoZoom` | `true` o `{ "amount": 0.12, "every": 0, "smooth": false }`: alterna encuadre normal / acercado (+12 %) en cada corte de la secuencia principal. `every` > 0 cambia también cada N s dentro de los clips largos. Ideal con `cutSilences`. En el editor se quita con un interruptor |
| `cutToBeat` | `true` o `{ "every": 2, "offset": 0, "music": 0 }`: ajusta la duración de los clips principales para que cada corte caiga en un golpe de la música `audio[music]` (cada `every` golpes). Ver abajo |
| `normalize` | normalizar a -14 LUFS (por defecto `true`) |
| `ducking` | bajar la música cuando se habla. Por defecto `true` si hay `audio`. Admite un número 0..1 de intensidad |
| `export` | `{ "preset", "presets": {salida: preset}, "dir", "name", "srt", "burnSubtitles" }` |

**Salidas** (`outputs`):

| id | resolución | uso |
|---|---|---|
| `vertical` | 1080×1920 | TikTok, Reels, Shorts |
| `horizontal` | 1920×1080 | YouTube |
| `square` | 1080×1080 | cuadrado |
| `portrait` | 1080×1350 | Instagram 4:5 |
| `yt4k` | 3840×2160 | YouTube 4K |
| `v360` / `v360_57` / `v360_8k` | 360 equirectangular | vídeo 360 nativo, con metadatos para YouTube |

También vale un objeto `{ "id", "width", "height", "kind": "flat" }`.

**Presets de exportación** (`export.preset`):

| id | qué es |
|---|---|
| `social` | H.264, rápido. Por defecto en salidas pequeñas |
| `youtube_hq` | HEVC. Por defecto en 4K y 360 |
| `max_h264` / `max_hevc` | máxima calidad por CPU, lento |
| `master` | ProRes |
| `av1` | AV1 |
| `webm` | WebM VP9 |
| `gif` | GIF |

### Clip principal (`clips[]`)
| campo | qué es |
|---|---|
| `src` | archivo de vídeo o imagen (el audio suelto va en `audio`) |
| `in`, `out` / `dur` | tramo de la fuente. Las imágenes duran 5 s si no se indica |
| `keep` | `[[ini, fin], ...]` tramos de la fuente que se conservan. **Es la forma de cortar**: un trozo por tramo, pegados |
| `cutSilences` | como en la raíz, solo para este clip |
| `transition` | transición desde el clip anterior: `"fade"` o `{ "type", "duration" }`. El clip se solapa con el anterior esa duración |
| `speed` | 0.05..16 |
| `fit` | `cover` rellena recortando (por defecto); `contain` lo muestra entero |
| `x`, `y`, `scale`, `rotation`, `opacity` | encuadre. Número o keyframes `[[t, v], ...]` (t relativo al inicio del clip) o `[{ "t", "v", "ease" }]` |
| `framing` | encuadre distinto por salida: `{ "horizontal": { "scale": 1, "x": 0 } }` |
| `animIn`, `animOut` | `fade`, `zoomIn`, `zoomOut`, `slideLeft`, `slideRight`, `slideUp`, `slideDown`, `pop`, `spin`. También `{ "type", "duration" }` |
| `loop` | animación durante el clip: `kenBurnsIn`, `kenBurnsOut`, `punchIn` (con `{ "type": "punchIn", "at": 2.0 }`), `shake`, `pulse` |
| `effects` | ver la tabla siguiente |
| `crop` | `{ "left", "right", "top", "bottom" }` en fracciones 0..1 |
| `volume`, `mute`, `denoise`, `fadeIn`, `fadeOut` | audio del clip. `denoise` = RNNoise, suave y rápido |
| `cleanVoice` | **voz limpia** con IA (DeepFilterNet): quita viento, mar, motor, ruido de fondo. `true` (máximo) o 0.1..1 (menos = deja algo de ambiente) |
| `beat` | `false`: este clip no se ajusta al ritmo con `cutToBeat` |
| `view360` | solo clips 360: `{ "mode": "flat" \| "tinyplanet" \| "tunnel", "yaw", "pitch", "roll", "fov" }`, animables con keyframes |

**Efectos** (`effects`):

| clave | valores |
|---|---|
| `brightness` | -1..1 |
| `contrast` | 0..3 |
| `saturation` | 0..3 |
| `temperature` | 2000..12000 K (6500 = neutro) |
| `vignette` | 0..1 |
| `blur` | desenfoque |
| `sharpen` | 0..2 |
| `grayscale`, `flipH`, `flipV` | `true` / `false` |
| `stabilize` | `true`: estabilización básica (deshake de FFmpeg) |
| `gyro` | **estabilización con giroscopio** (Gyroflow): `true` (suavidad 0.5) o 0.05..1. Usa los datos del sensor de la cámara; si el vídeo no los trae, mide el movimiento con la imagen. No vale para 360 |
| `lut` | ruta a un `.cube` |
| `blurFill` | fondo desenfocado: vídeo horizontal dentro de lienzo vertical con `fit: contain` |

**Transiciones**:

- fundidos: `fade`, `fadeblack`, `fadewhite`, `dissolve`;
- barridos: `wipeleft`, `wiperight`, `wipeup`, `wipedown`;
- deslizamientos: `slideleft`, `slideright`, `slideup`, `slidedown`, `smoothleft`, `smoothright`;
- formas: `circleopen`, `circleclose`, `zoomin`, `radial`.

### Superposición (`overlays[]`)
Los mismos campos que un clip, excepto `keep` y `transition`, más `at`, que es su inicio en el timeline. Por defecto van en `fit: contain` y sin sonido (`mute: false` para oírlas).

### Anclas de tiempo (`at`)
- `3.5`: segundo 3.5 del vídeo final.
- `{ "clip": 1 }`: inicio del clip principal 1 (índices desde 0).
- `{ "clip": 1, "offset": 0.5 }`: medio segundo después de ese inicio.
- `{ "clip": 0, "t": 13.1 }`: el momento en que se ve el **segundo 13.1 de la fuente** de ese clip. Tiene en cuenta `keep`, los silencios quitados y la velocidad. Úsalo para sincronizar textos con lo que se dice: busca el tiempo con `editor transcribe` y ponlo aquí.

### Texto (`texts[]`)
| campo | qué es |
|---|---|
| `text` | contenido. Las fuentes **no tienen emojis** |
| `at`, `dur` | inicio (ancla) y duración (por defecto 3) |
| `preset` | `titulo`, `gancho`, `subtitulo`, `rotulo`, `cta`, `maquina`, `impacto`. Dan estilo, posición y animación |
| `style` | `{ "font", "size", "color", "bold", "outline", "outlineColor", "shadow", "box", "boxColor", "align", "uppercase" }` |
| `font`, `size`, `color` | atajos de `style`. Fuentes: Montserrat, Anton, Bebas Neue, Poppins, Poppins Black. `size` en px sobre 1080 de ancho |
| `anim` | `none`, `fade`, `pop`, `slideUp`, `typewriter`, `bounce`, `zoom` |
| `x`, `y`, `scale`, `rotation`, `opacity`, `framing` | como en los clips, pero sin keyframes: los textos se animan con `anim` |

### Audio (`audio[]`)
`src`, `at`, `in`, `out`, `dur`, `volume` (0..2), `fadeIn`, `fadeOut` y `loop`. Con `loop: true` la pista se repite hasta cubrir el vídeo (`fadeIn` solo en la primera vuelta y `fadeOut` solo en la última). Si no se da `out`/`dur`, se corta al final del vídeo.

### Cortar al ritmo (`cutToBeat`)
La CLI detecta el tempo y los golpes de la música (`editor beats musica.mp3` los muestra) y ajusta cada clip principal:

- Los **vídeos** se acortan hasta el último golpe antes de su final: nunca se alargan.
- Las **imágenes** se alargan o acortan al golpe más cercano.
- Los clips con `keep` o `cutSilences` no se ajustan, porque cortarían frases. Tampoco los que llevan `"beat": false`.
- Si un clip es más corto que un golpe, o la música ya ha acabado, se queda igual y sale un aviso.

La música debe empezar en un tiempo fijo (`"at": 0` o un número).

```json
{
  "clips": [{ "src": "a.mp4", "out": 3 }, { "src": "foto.jpg" }, { "src": "b.mp4", "in": 10, "out": 14 }],
  "audio": [{ "src": "musica.mp3", "volume": 0.8 }],
  "cutToBeat": { "every": 2 }
}
```

### Subtítulos (`subtitles`)
- `auto: true`: transcribe el audio del montaje final con Whisper, en local. Idioma en `lang` (`es` por defecto).
- `srt`: importa un `.srt` (tiempos del vídeo final).
- `style`:
  - un nombre: `tiktok` (karaoke, palabra activa en amarillo), `pop` (una palabra), `impacto`, `palabra`, `clasico` (línea con caja) o `minimal`;
  - o un objeto `{ "preset": "tiktok", "highlight": "#00E5FF", "posY": 0.3, "maxWords": 3, "size": 80 }`.
- `enabled: false` los desactiva.

## Errores
Si algo está mal, `build` y `render` lo dicen todo a la vez, con la ruta del campo y las opciones válidas. Por ejemplo:

```
clips[1].transition: "fadee" no válido. Opciones: fade, fadeblack, ...
```

Los avisos (`aviso: ...`) no paran la compilación: un `out` pasado del final, un emoji en un texto…
