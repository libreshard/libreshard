<p align="center">
  <img src="brand/logo-full.svg" alt="LibreShard: Open-Source Control Deck" width="480">
</p>

<p align="center">
  <b>Tu hardware. Tus reglas.</b><br>
  El panel de control táctil de código abierto para creadores, jugadores y desarrolladores.
</p>

<p align="center">
  <a href="https://github.com/libreshard/libreshard/actions/workflows/ci.yml"><img src="https://github.com/libreshard/libreshard/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-22d3ee" alt="Licencia: Apache-2.0"></a>
</p>

<p align="center"><a href="https://libreshard.com/es/"><b>libreshard.com</b></a></p>

<p align="center"><a href="README.md">English</a> · <b>Español</b></p>

LibreShard convierte cualquier tablet, teléfono o pantalla que te sobre en un panel de control
táctil para tu PC, al estilo de un Stream Deck. No hay hardware que comprar ni nube: todo funciona
en tu red local, y los paneles (**shards**) son HTML, CSS y JavaScript que cualquiera puede escribir
y compartir.

<p align="center">
  <img src="docs/images/tablet-shard.png" alt="Stream Control en una tablet, con OBS conectado: grabando, en directo y la escena actual iluminada" width="720"><br>
  <img src="docs/images/desktop.png" alt="La ventana de LibreShard en la PC" width="420">
  <img src="docs/images/tablet-menu.png" alt="El menú de shards en la tablet" width="420">
</p>

## Características

- 🔓 **Sin depender de un fabricante.** Reutiliza una tablet vieja o el teléfono que ya tienes. No
  hay que instalarle nada: escaneas un QR y el panel se abre en el navegador.
- 🧩 **Shards.** Cada panel es una carpeta con una página web y un manifest. Instala uno soltando un
  zip en la ventana, crea el tuyo a partir de la [plantilla](docs/shard-template/) y mira cómo la
  tablet se recarga cada vez que guardas.
- 🎛️ **Shards sin programar.** Coloca botones y elige sus teclas, iconos, imágenes y un tema en el
  editor visual, o importa un perfil de Stream Deck. Comparte cualquier shard en un solo archivo
  `.libreshard`.
- ⚙️ **Acciones, macros y sonidos.** Cada botón ejecuta una acción que eliges en la PC: teclas, una
  macro de teclas, esperas y texto, abrir un programa, un archivo, una carpeta o una web, o un
  sonido. Cámbialas en la PC sin tocar el shard.
- 🛡️ **Seguro desde el diseño.** La tablet solo muestra páginas. La PC pulsa únicamente las teclas
  que un shard declaró **y** que tú aprobaste, tras una revisión que marca los atajos peligrosos. Los
  shards no pueden llegar a internet, a tus archivos ni a otros shards.
- 🎯 **Solo donde corresponde.** Limita un shard a las apps para las que está pensado, para que un
  toque nunca dispare un atajo en el programa equivocado.
- ⚡ **Local y privado.** Sin cuentas ni telemetría. Por su cuenta, LibreShard solo busca versiones
  nuevas una vez al día (no envía nada sobre ti y se puede desactivar); todo lo demás que descarga,
  lo pediste tú.
- 🌍 **Español, inglés, francés y portugués de Brasil**, según el idioma del sistema. El francés y el
  portugués los tradujo una IA y así lo indican los Ajustes;
  [propón una corrección](https://github.com/libreshard/libreshard/issues/new?template=translation.yml)
  si algo suena mal.

Shards incluidos: **Multimedia**, **Teclado numérico**, **Videollamadas** (Zoom, Teams, Meet),
**Escritorio** (ventanas y escritorios virtuales), **Discord** y **VS Code**. Hay más en la galería,
como **Stream Control** (OBS Studio) e **Image editing** (Photoshop, Affinity Photo, Krita, GIMP):
ver [libreshard/gallery-shards](https://github.com/libreshard/gallery-shards).

## Sistemas compatibles

| Sistema | Estado |
|---|---|
| Windows 10 y 11 | ✅ Compatible |
| Linux con X11 (o una sesión Xorg) | ✅ Compatible. Probado en Ubuntu 24.04 con GNOME y XFCE. |
| Linux con Wayland | ❌ No compatible: ahí no funcionan la simulación de teclas ni la detección de apps. |
| macOS | 🧪 Experimental: se compila, pero no se ha probado. |

En la tablet sirve cualquier navegador actual (Android, iPad, teléfonos u otro ordenador).

## Instalación

Descarga la última versión desde [libreshard.com](https://libreshard.com/es/download/) o desde
[Releases](https://github.com/libreshard/libreshard/releases).

### Windows

Ejecuta `LibreShard-Setup-<versión>.exe`. Se instala solo para tu usuario y no pide permisos de
administrador.

- **Firewall:** el instalador ofrece crear reglas del Firewall de Windows para que las tablets se
  conecten solo desde tu red **privada** y encuentren la PC en `libreshard.local`. Aceptarlas muestra
  un único aviso de administrador. Si dices que no, Windows te preguntará al abrir LibreShard por
  primera vez: permite solo **redes privadas**.
- **SmartScreen:** las versiones todavía no están firmadas (ver [Firma de código](#firma-de-código)),
  así que Windows puede decir "Windows protegió su PC". Pulsa **Más información → Ejecutar de todas
  formas**. Puedes comprobar la descarga con el archivo `SHA256SUMS.txt` de cada versión.
- **Juegos que se ejecutan como administrador:** ignoran las teclas de los programas normales. La
  tablet te avisa cuando pasa; para esos, ejecuta también LibreShard como administrador (lee la nota
  de [SECURITY.md](SECURITY.md#known-limitations)).

### Linux

- **Debian/Ubuntu:** `sudo apt install ./libreshard_<versión>_amd64.deb`. En Ubuntu 24.04 y
  posteriores el paquete instala además un perfil de AppArmor, que las apps de Electron necesitan ahí.
- **Otras distribuciones:** da permiso de ejecución a `LibreShard-<versión>.AppImage` y ábrelo. Los
  AppImage necesitan FUSE (`libfuse2` en la mayoría de distribuciones).
- **Paquetes:** `libxtst6` (simular teclas), `x11-utils` (detectar la app activa) y
  `x11-xserver-utils` (comprobar el mapa de teclado). El `.deb` los instala.
- **Firewall:** si tienes `ufw` activo, permite el puerto solo desde tu red local. Por ejemplo, si tu
  red es `192.168.1.x`:

  ```bash
  sudo ufw allow from 192.168.1.0/24 to any port 7878 proto tcp comment 'LibreShard'
  ```

  Usa el rango de tu red (lo muestra `ip -4 addr`) y tu puerto (7878, salvo que lo cambies en Ajustes).

### macOS (experimental)

Abre el `.dmg` y arrastra LibreShard a Aplicaciones. No está firmado: la primera vez, haz clic
derecho y elige **Abrir**. Necesita el permiso de **Accesibilidad** para pulsar teclas, y puede
necesitar **Grabación de pantalla** para detectar la app activa.

## Primeros pasos

1. Abre LibreShard en la PC. La pestaña **Conectar** muestra un código QR para la dirección fija de
   la PC, `libreshard.local`, y debajo uno por cada red de la PC.
2. Escanea el de la dirección fija con la cámara de la tablet. Si no se abre (las tablets antiguas
   no abren direcciones `.local`), escanea uno de los otros: el que se abra es el bueno. O abre la
   dirección en la tablet y escribe el código de 6 dígitos.
3. Elige un shard en el menú: se abre en pantalla completa (se desactiva con el engranaje del menú,
   en cada tablet). El botón flotante de la esquina superior izquierda cambia de shard y quita o pone
   la pantalla completa.

Cada código sirve una vez y durante 10 minutos. Los dispositivos vinculados aparecen en la pestaña
**Dispositivos**, donde puedes renombrarlos o desvincularlos.

**¿Pantalla táctil en la PC?** La tarjeta **Esta PC**, junto a los QR, abre los shards en una ventana
propia en esta pantalla, sin tablet. Tocarla nunca le quita el foco a la app que estás controlando.
Llévala al monitor táctil; queda por encima de las demás ventanas salvo que desactives "Panel de esta
PC siempre visible" en Ajustes. En Linux siempre queda encima y tiene su propia barra para moverla,
cambiar su tamaño y cerrarla.

**¿PC nueva?** Ajustes → **Copia de seguridad** guarda en un archivo tus ajustes, las reglas de apps,
el orden y los ajustes de los shards y los shards que instalaste. Al importarla, primero ves qué va
a cambiar, y cada shard vuelve a pasar por la revisión de teclas. No incluye las tablets vinculadas:
vuelve a vincularlas.

## Crea tu propio shard

**Sin programar.** **Nuevo shard**, en la pestaña Shards, abre el editor de shards: una cuadrícula
de botones con páginas, donde cada botón pulsa, mantiene o repite una tecla, alterna entre dos teclas
o abre otra página, con su propio texto, icono, imagen y color, y un tema para todo el panel. En la
tablet se cambia de página deslizando hacia un lado. Al guardar se instala y la tablet lo muestra al
momento. **Importar perfil de Stream Deck…** convierte
un perfil exportado desde la app de Stream Deck en un shard así. Para lo que una cuadrícula no hace,
un asistente de IA puede escribir el shard por ti: mira
**[docs/ai-assistant.md](docs/ai-assistant.md)** (en inglés).

<p align="center">
  <img src="docs/images/editor.png" alt="El editor de shards: las páginas a la izquierda, el shard en el centro, la tecla y el aspecto del botón elegido a la derecha" width="840">
</p>

**Programando.** Un shard es una carpeta con un `manifest.json`:

```json
{
  "id": "mi-panel-dev",
  "name": "Atajos de desarrollo",
  "author": "Tu nombre",
  "version": "1.0.0",
  "icon": "💻",
  "permissions": { "keys": ["ctrl+s", "ctrl+shift+p", "f5"] }
}
```

y un `index.html`:

```html
<button data-key="ctrl+s">Guardar</button>
<button data-key="ctrl+shift+p">Paleta de comandos</button>
<button data-key="f5">Depurar</button>
```

En la ventana de la PC, **Shards → Cargar en desarrollo…** enlaza tu carpeta: la tablet la recarga
cada vez que guardas. Para compartir cualquier shard que instalaste, paneles incluidos, usa
**Exportar…** en su tarjeta: guarda un archivo `.libreshard`. Quien lo instale lo suelta en su
ventana, después de revisar las teclas que pide.

La guía completa (teclas, ajustes, idiomas, limitar a apps, reglas de diseño) está en
**[docs/shards.md](docs/shards.md)** (en inglés). Para que un shard trabaje con la API de otro
programa, escribe un conector: mira **[docs/connectors.md](docs/connectors.md)** (en inglés).

## Seguridad y privacidad

- Cada tablet se vincula con un código temporal de un solo uso y recibe su propio token. La PC solo
  guarda su hash, y cada dispositivo se puede desvincular por separado. Los intentos fallidos tienen
  un límite.
- Por defecto, el servidor solo responde en redes privadas y rechaza las peticiones de páginas web
  abiertas en tu navegador.
- Los shards corren en un marco aislado sin acceso a la red, y solo pueden pulsar las teclas que
  aprobaste.
- El tráfico local va por HTTP sin cifrar: usa LibreShard en redes de confianza.

LibreShard no envía datos sobre ti a ningún sitio. Solo se conecta a internet para buscar versiones
nuevas, para mostrar la galería cuando la abres y para descargar un shard cuando se lo pides (ver [Privacy](SECURITY.md#privacy), en inglés). En **[SECURITY.md](SECURITY.md)**
están el modelo de amenazas, las limitaciones conocidas y cómo reportar una vulnerabilidad.

## Compilar desde el código

Necesitas [Node.js](https://nodejs.org/) 22 o posterior y Git.

```bash
git clone https://github.com/libreshard/libreshard.git
cd libreshard
npm install
npm start        # abre la app
npm test         # pasa las pruebas
npm run dist     # compila el instalador de este sistema en dist/
```

[CONTEXT.md](CONTEXT.md) explica la arquitectura, cada archivo y el protocolo.

## Hoja de ruta

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontSize": "26px", "cScale0": "#0d1b2a", "cScaleLabel0": "#22d3ee", "cScaleInv0": "#22d3ee", "cScale1": "#fbbf24", "cScaleLabel1": "#0d1b2a", "cScaleInv1": "#f59e0b", "cScale2": "#1f3a55", "cScaleLabel2": "#9cc3e0", "cScaleInv2": "#7ea3c2", "cScaleLabel11": "#7ea3c2"}, "themeCSS": ".eventWrapper { filter: none; }"}}%%
timeline
    section Publicada
        0.1 : Primera versión pública
        0.2 : Shards a pantalla completa : Panel táctil en la propia PC
        0.3 : Robustez y confianza : Diagnóstico, avisos más claros y arreglos
        0.4 : Shards sin programar : Editor visual e importación de Stream Deck
        0.5 : Ecosistema de shards : Galería comunitaria y más idiomas
        0.6 : Experiencia en la tablet : Menú mejorado, cambio automático y dirección fija
        0.7.0 : Shards más potentes : Acciones, macros, Abrir, sonidos y widgets
        0.7.2 : Datos en vivo : Deslizadores, estado en vivo y ratón
        0.8.0 : Conectores : OBS y peticiones web, con estado en vivo
        0.8.1 : Más conectores : Sockets, archivos y gRPC, y Star Citizen
        0.8.2 : Integraciones propias : Galería de conectores, audio por app, MIDI y más
    section Siguiente
        0.9 : Varias PCs : Una tablet para la PC de juego y la de emisión
    section Después
        1.0 : Primera versión estable : Firma y actualizaciones automáticas
        1.1 : Importar (tentativa) : Perfiles de Touch Portal y Macro Deck
```

Las versiones y su contenido todavía pueden cambiar, y la 1.1 es tentativa. La lista completa (en
inglés) está en [CONTEXT.md](CONTEXT.md#9-roadmap).

## Apoya a LibreShard

LibreShard es gratis y lo seguirá siendo, sin nada bloqueado tras un pago. Si te resulta útil,
puedes apoyar su desarrollo en [Ko-fi](https://ko-fi.com/gabrieltech) o en
[GitHub Sponsors](https://github.com/sponsors/gabriel-eh).

## Contribuir

Se agradecen reportes de errores, shards, traducciones y código. Lee
**[CONTRIBUTING.md](CONTRIBUTING.md)**. Los commits deben llevar la firma del
[DCO](https://developercertificate.org/) (`git commit -s`). Quien participa sigue el
[código de conducta](CODE_OF_CONDUCT.md) (en inglés).

Se agradece ayuda con cualquier punto de la [hoja de ruta](#hoja-de-ruta).

## Firma de código

Las versiones de Windows todavía no están firmadas. Tenemos previsto firmarlas gratis a través de
[SignPath Foundation](https://signpath.org/) en la 1.0, junto con las actualizaciones automáticas.
Mientras tanto, comprueba las descargas con el archivo `SHA256SUMS.txt` que acompaña a cada
versión. Esta sección pasará a ser la política de firma de código del proyecto cuando la firma esté
en marcha.

## Licencia

LibreShard se distribuye bajo la **[Licencia Apache 2.0](LICENSE)**.

La plantilla de shards ([docs/shard-template/](docs/shard-template/)), los archivos compartidos de
[shard-base/](shard-base/) y los conectores de ejemplo de
[docs/connector-examples/](docs/connector-examples/) están bajo **[MIT No Attribution](LICENSES/MIT-0.txt)**:
puedes copiarlos en tus shards y conectores sin incluir ningún aviso. Los shards y conectores que escribas
son tuyos, con la licencia que elijas.

El nombre y el logo de LibreShard no están cubiertos por la licencia: ver
[TRADEMARKS.md](TRADEMARKS.md). Los demás nombres de productos pertenecen a sus dueños.
