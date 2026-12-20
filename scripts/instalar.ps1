# Instala el editor en este ordenador (Windows 10/11).
# Uso: doble clic en Instalar.bat, o:
#   powershell -ExecutionPolicy Bypass -File scripts\instalar.ps1        (pregunta antes de instalar programas)
#   powershell -ExecutionPolicy Bypass -File scripts\instalar.ps1 -Si    (sin preguntas: para IAs y scripts)
#   -SinModelo: no baja Whisper · -SinExtras: no baja DeepFilterNet (voz limpia) ni Gyroflow (estabilización)
param([switch]$Si, [switch]$SinModelo, [switch]$SinExtras)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$ProgressPreference = 'SilentlyContinue'

function Paso($t) { Write-Host "`n== $t" -ForegroundColor Cyan }
function Ok($t) { Write-Host "   OK  $t" -ForegroundColor Green }
function Aviso($t) { Write-Host "   !!  $t" -ForegroundColor Yellow }
function Preguntar($t) {
  if ($Si) { return $true }
  $r = Read-Host "   $t [S/n]"
  return ($r -eq '' -or $r -match '^[sSyY]')
}
function Refrescar-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}
function Tiene($cmd) { return [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }
function Winget($id, $nombre) {
  if (-not (Tiene winget)) { throw "No hay winget. Instala $nombre a mano y vuelve a ejecutar este instalador." }
  if (-not (Preguntar "Falta $nombre. ¿Lo instalo con winget ($id)?")) { throw "Sin $nombre no se puede seguir." }
  winget install --id $id -e --accept-source-agreements --accept-package-agreements
  Refrescar-Path
}

Write-Host "Instalador del Editor de vídeo" -ForegroundColor White
Write-Host "Carpeta: $root"

# 1. Node.js
Paso 'Node.js (20 o más nuevo)'
if (-not (Tiene node)) { Winget 'OpenJS.NodeJS.LTS' 'Node.js' }
$nodeVer = [int]((node -v) -replace '^v(\d+).*', '$1')
if ($nodeVer -lt 20) { throw "Tienes Node $(node -v); hace falta 20 o más nuevo (https://nodejs.org)." }
Ok "Node $(node -v)"

# 2. FFmpeg (con el filtro whisper para los subtítulos: FFmpeg 8 o más nuevo, compilación 'full')
Paso 'FFmpeg'
if (-not (Tiene ffmpeg)) { Winget 'Gyan.FFmpeg' 'FFmpeg' }
if (-not (Tiene ffmpeg)) { throw 'FFmpeg instalado, pero esta ventana aún no lo ve. Cierra y vuelve a abrir Instalar.bat.' }
$ffv = (ffmpeg -hide_banner -version | Select-Object -First 1)
$filtros = (ffmpeg -hide_banner -filters 2>$null) -join "`n"
$faltan = @('whisper', 'v360', 'xfade', 'subtitles', 'arnndn', 'loudnorm') | Where-Object { $filtros -notmatch "\s$_\s" }
if ($faltan) {
  Aviso "A tu FFmpeg le faltan filtros: $($faltan -join ', ')."
  Aviso "Usa la compilación 'full' de gyan.dev (winget install Gyan.FFmpeg) o ponla en tools\ffmpeg\bin."
} else { Ok $ffv }

# 3. Dependencias
Paso 'Dependencias (npm, unos 600 MB, tarda un par de minutos)'
npm ci --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw 'npm ci ha fallado' }
Ok 'node_modules'

# 4. Modelo de Whisper (subtítulos automáticos, en local)
Paso 'Modelo de transcripción Whisper large-v3-turbo (550 MB)'
$model = Join-Path $root 'resources\models\ggml-large-v3-turbo-q5_0.bin'
if (Test-Path $model) { Ok 'ya descargado' }
elseif ($SinModelo) { Aviso 'omitido (-SinModelo): los subtítulos automáticos no funcionarán' }
else {
  $url = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin'
  curl.exe -L --fail --progress-bar -o "$model.part" $url
  if ($LASTEXITCODE -ne 0) { throw "No se pudo descargar $url" }
  Move-Item -Force "$model.part" $model
  Ok 'descargado'
}

# 5. Herramientas extra (opcionales: si fallan, el editor funciona igual con alternativas más simples)
Paso 'Voz limpia (DeepFilterNet, 27 MB) y estabilización con giroscopio (Gyroflow, 84 MB)'
$df = Join-Path $root 'tools\deepfilter\deep-filter.exe'
$gf = Join-Path $root 'tools\gyroflow\Gyroflow.exe'
if ($SinExtras) { Aviso 'omitidas (-SinExtras): se usarán RNNoise y deshake' }
else {
  if (Test-Path $df) { Ok 'DeepFilterNet ya descargado' }
  else {
    try {
      New-Item -ItemType Directory -Force (Split-Path $df) | Out-Null
      curl.exe -L --fail --progress-bar -o "$df.part" 'https://github.com/Rikorose/DeepFilterNet/releases/download/v0.5.6/deep-filter-0.5.6-x86_64-pc-windows-msvc.exe'
      if ($LASTEXITCODE -ne 0) { throw 'descarga fallida' }
      Move-Item -Force "$df.part" $df
      Ok 'DeepFilterNet'
    } catch { Aviso "No se pudo descargar DeepFilterNet ($_): la voz limpia usará RNNoise." }
  }
  if (Test-Path $gf) { Ok 'Gyroflow ya descargado' }
  else {
    try {
      $zip = Join-Path $env:TEMP 'gyroflow-editor.zip'
      curl.exe -L --fail --progress-bar -o $zip 'https://github.com/gyroflow/gyroflow/releases/download/v1.7.1/Gyroflow-windows64.zip'
      if ($LASTEXITCODE -ne 0) { throw 'descarga fallida' }
      $tmp = Join-Path $env:TEMP 'gyroflow-editor'
      if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp }
      Expand-Archive -Path $zip -DestinationPath $tmp -Force
      $exe = Get-ChildItem $tmp -Recurse -Filter 'Gyroflow.exe' | Select-Object -First 1
      if (-not $exe) { throw 'el zip no trae Gyroflow.exe' }
      $dest = Split-Path $gf
      if (Test-Path $dest) { Remove-Item -Recurse -Force $dest }
      Move-Item $exe.DirectoryName $dest
      Remove-Item -Force $zip
      if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp }
      Ok 'Gyroflow'
    } catch { Aviso "No se pudo instalar Gyroflow ($_): la estabilización usará deshake." }
  }
}

# 6. Compilar
Paso 'Compilando'
npm run build --silent
if ($LASTEXITCODE -ne 0) { throw 'La compilación ha fallado' }
Ok 'app y CLI compiladas'

# 7. Comprobación final
Paso 'Comprobación'
node out/cli/index.mjs doctor
if (-not (Tiene python) -and -not (Tiene py)) { Aviso 'Python no está: solo hace falta para los metadatos de vídeo 360 nativo (YouTube 360).' }

Write-Host "`nListo. Abre el editor con 'Abrir Editor.bat'." -ForegroundColor Green
