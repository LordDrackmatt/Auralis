# Auralis — Guía para subir el proyecto a GitHub y generar el APK

Este archivo **LEEME.md** incluye todas las **rutas exactas listas para copiar y pegar**, los pasos para subir el código a GitHub y cómo descargar el instalador **`Auralis.apk`** generado automáticamente con todas las funciones actuales de la aplicación.

---

## 1. Rutas exactas para copiar y pegar

### A. Rutas exactas de carpetas (12 carpetas)
```text
.github
.github/workflows
public
scripts
src
src/assets
src/assets/images
src/audio
src/components
src/data
src/lib
src/types
```

### B. Rutas exactas de todos los archivos (52 archivos)
```text
.env.example
.github/workflows/build.yml
.gitignore
DRAFT_firestore.rules
LEEME.md
bun.lock
capacitor.config.json
eslint.config.js
firebase-applet-config.example.json
firebase-blueprint.json
firestore.rules
index.html
metadata.json
package.json
public/apple-touch-icon.png
public/icon.svg
public/pwa-192x192.png
public/pwa-512x512.png
public/pwa-maskable-512x512.png
scripts/configure-android.mjs
security_spec.md
server.ts
src/App.tsx
src/assets/images/auralis_app_icon_1797518660662.jpg
src/assets/images/cover_deep_focus_1797270671884.jpg
src/assets/images/cover_latin_groove_1797270671409.jpg
src/assets/images/cover_midnight_synth_1797270672135.jpg
src/assets/images/cover_rock_session_1797270673167.jpg
src/assets/images/cover_solar_chill_1797270672355.jpg
src/assets/images/cover_urban_pulse_1797270673507.jpg
src/audio/audioEngine.ts
src/components/CoverImage.tsx
src/components/ErrorBoundary.tsx
src/components/FullscreenPlayer.tsx
src/components/PWAInstallButton.tsx
src/components/PlayerBar.tsx
src/components/PlaylistModal.tsx
src/components/RightPanel.tsx
src/components/SpotifyImporter.tsx
src/components/TrackTable.tsx
src/data/catalog.ts
src/data/spanishRadio.ts
src/firebase.ts
src/index.css
src/lib/apkFallback.ts
src/lib/firestoreLibrary.ts
src/lib/formatters.ts
src/lib/nativeCatalog.ts
src/main.tsx
src/types/music.ts
tsconfig.json
vite.config.ts
```

> **Nota sobre seguridad:** Nunca subas `node_modules/`, `dist/`, `dev-dist/`, `android/`, `.env` privados ni `firebase-applet-config.json`.

---

## 2. Cómo descargar el instalador `Auralis.apk` en GitHub

Cuando subas los archivos (incluido `.github/workflows/build.yml` y `scripts/configure-android.mjs`):
1. Entra en la pestaña **Actions** de tu repositorio y espera a que el flujo **Build Auralis APK** termine en verde (tarda unos 3–4 minutos).
2. Ve a la pestaña **Releases** (a la derecha en la página principal de tu repositorio) y abre **Auralis Android APK**.
3. Pulsa directamente sobre **`Auralis.apk`** para descargarlo en tu móvil Android y ábrelo para instalar la aplicación (también queda disponible dentro de **Actions > Build Auralis APK > Artifacts > Auralis-APK**).

### Características incluidas en el APK
- Nombre e icono propio de **Auralis** en el lanzador Android (`capacitor.config.json`, `public/pwa-512x512.png`, `scripts/configure-android.mjs`).
- Barra superior (hora, batería) y botones de navegación del móvil siempre visibles sin quedar tapados.
- Reproducción continua con pantalla bloqueada y en segundo plano mediante servicio multimedia y controles de notificación (`SonoraPlaybackService`).
- Catálogo nativo sin depender de servidor externo (`src/lib/nativeCatalog.ts` y `src/lib/apkFallback.ts`) con música de Deezer, iTunes, YouTube Music y enlaces/listas de Spotify.
- Inicio limpio con tus playlists, novedades filtradas por identidad exacta de tus artistas (evitando homónimos) y 2 estilos recomendados según tu biblioteca con desplegable para ver el resto.
- Buscador ordenado por artistas, canciones, álbumes y playlists (sin tarjeta de resultado principal) y sección inferior de playlists y recopilatorios en cada ficha de artista.

---

## 3. Cómo subirlo a GitHub paso a paso

### Opción A: Subida directa desde la web de GitHub
1. **Descomprime** `auralis-github.zip`.
2. Entra en tu repositorio en GitHub y pulsa **Add file > Upload files** para subir los archivos y pulsa **Commit changes**.
3. Para rutas ocultas o anidadas como `.github/workflows/build.yml` o `scripts/configure-android.mjs`, si las creas manualmente usa **Add file > Create new file**, escribe la ruta exacta de la lista superior (al escribir `/` GitHub crea la carpeta automáticamente), pega su contenido y pulsa **Commit changes**.

### Opción B: Subida con Git desde terminal
```bash
cd ruta/a/auralis-github
git init
git branch -M main
git add .
git commit -m "Subida completa de Auralis para generar APK"
git remote add origin https://github.com/TU_USUARIO/Auralis.git
git push -u origin main
```

---

## 4. Cómo ejecutar el proyecto en tu ordenador

1. Instala Node.js 20 o superior.
2. Instala las dependencias:
   ```bash
   npm install --legacy-peer-deps
   ```
3. Inicia la aplicación en modo desarrollo (`http://localhost:3000`):
   ```bash
   npm run dev
   ```
4. Para compilar y ejecutar en producción:
   ```bash
   npm run build
   npm start
   ```
