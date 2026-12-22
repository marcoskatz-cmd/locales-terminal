# Locales · Terminal de Ómnibus INGECO

Gestión de locales comerciales: mapa en planta con zoom por sector, ficha por local (contrato, pagos, mantenimiento, historial), dashboard y alertas.

- **Frontend**: HTML/CSS/JS sin frameworks, en la raíz del repo. Se publica en GitHub Pages con `git push` en **https://locales.ingecosa.com.ar/** (archivo `CNAME`). Se entra desde la App INGECO (tarjeta Locales, módulo `LOCALES_TERMINAL`); el PIN queda como respaldo.
- **Backend**: desde el 22-dic-2026 corre en la **plataforma INGECO** (Vercel + Neon), sistema `locales` del repo `ingeco-plataforma` (`sistemas/locales/`). La API es `https://ingeco-plataforma.vercel.app/api/locales`. **Los cambios de lógica se hacen allá**, no acá.
- `backend/` ya NO es el backend: tiene solo el **reenvío** que vive en el Apps Script viejo (la dirección `…/exec` de antes reenvía todo a la plataforma). **No hacer `clasp push` del código de `anterior/`**: pisaría el reenvío y la app volvería a escribir en la planilla, que ahora es una copia.
- `anterior/`: el backend de Apps Script tal como estaba antes del pase (referencia y vuelta atrás).
- `reglas.js`: copia de `ingeco-plataforma/sistemas/locales/Reglas.js` (las mismas reglas corren en la página para calcular saldos y alertas). Si se cambia allá, copiarla acá y subir el `?v=` de `index.html`.
- **Diseño original**: [docs/2026-09-10-diseno-locales-terminal.md](docs/2026-09-10-diseno-locales-terminal.md).

## Estado actual (22-dic-2026)

- **Carga de datos en el sistema** (botón "＋ Cargar"): unidad nueva (también tocando una zona punteada del plano), importar la planilla mensual de cobranzas de administración, generar cuotas del mes, cuota a mano, corregir una cuota, anular un pago (con motivo, queda en el historial), y editar las listas de opciones (rubros, medios de pago, tipos de falla, etc.).
- **Importar cobranzas**: se elige el Excel (una hoja por mes); la app reconoce cada fila por el número y el inquilino, aprende las equivalencias que se eligen a mano (hoja `ALIAS_COBRANZAS`) y no duplica si se importa dos veces. Lo pagado de más se imputa a cuotas viejas impagas; si no hay deuda, avisa el saldo a favor.
- **Cobranzas del mes**: facturado / cobrado / falta cobrar por mes, con filtro y buscador; tocar una fila registra el pago.
- La planilla **"Locales Terminal - Datos"** sigue existiendo como **copia** que la plataforma actualiza cada 5 minutos. Las pestañas `LOCALES`, `CONTRATOS` y `LISTAS` se pueden seguir editando a mano (el cambio sube a la plataforma); el resto se pisa.
- Lo que falta de los contratos (fechas de inicio y fin, CUIT, depósito, índice) no está en ninguna fuente: la app los marca "Contrato incompleto" hasta que se completen.

## Probar en la PC

`node scripts/locales-local.mjs` en `ingeco-plataforma` levanta la plataforma en memoria con los datos de `mock/datos.json` y sirve esta carpeta en http://localhost:8766/ (PIN de prueba `4321`). `config.js` usa ese servidor cuando la página se abre desde localhost.

## Flujo de datos (carga inicial, ya hecha)

```
CONFORME A OBRA 2026.pdf                                   Alquileres Terminal.xlsx + COBRANZAS mayo-Agosto.xlsx
   │  herramientas/extraer-plano.py <pdf> [--debug]                     │
   ▼                                                                    │
planos/planta-baja.png + .svg + herramientas/plano-locales.json ────────┤
                                                                        │  herramientas/importar-alquileres.py <alquileres> <cobranzas>
                                                                        ▼
docs/Relevamiento locales Terminal.xlsx   ←── administración revisa REVISAR y completa LOCALES / CONTRATOS
   │  herramientas/generar-datos.py                  (avisa si falta una columna o hay incoherencias)
   ▼
mock/datos.json (modo demo)  +  backend/MockData.js (semilla de setupApp)
```

- `importar-alquileres.py` **pisa** la planilla de relevamiento: correrlo solo cuando lleguen planillas fuente nuevas. Las hojas CRUCE y REVISAR explican cada emparejamiento (zona ↔ unidad, cobranza ↔ unidad) y qué quedó dudoso.
- Cada vez que se corrige la planilla a mano, correr `python herramientas/generar-datos.py` y pushear.
- Ids de unidad: categoría + número (`BOL-1-2`, `LOC-501`, `GON-3`, `OFI-7`, `DEP-305`, `ENC-512`, `COB-…` para las que solo aparecen en cobranzas). El número solo no alcanza: hay un 9 boletería, un 9 local y un 9 góndola.
- Una unidad puede ocupar varias zonas del plano (`zonas_plano = L-41A;L-41B`) o ninguna.

## Historia

- 14-sep-2026: primera puesta en producción sobre Apps Script + Sheets (PIN).
- 22-dic-2026: pase a la plataforma INGECO, rediseño con la estética común (`ingeco.css`), carga de datos dentro del sistema y dominio propio. Detalle y vuelta atrás en `ingeco-plataforma/sistemas/locales/NOTAS.md`.

## Ajustar el plano

- Las zonas son `<rect id="L-XX" class="zona">` en `planos/planta-baja.svg`, en puntos del PDF. Si una caja quedó corrida o corta, se edita `x/y/width/height` a mano; solo importa que el `id` coincida con `id_local`.
- Para regenerar desde el PDF: `python herramientas/extraer-plano.py "ruta\CONFORME A OBRA 2026.pdf" --debug` y revisar `herramientas/debug-zonas.png`. Ojo: pisa el SVG (y las correcciones manuales).
- Si un local del plano no aparece en la app o al revés, la consola del navegador lo lista al cargar.
- Los sectores se definen en `extraer-plano.py` (posición de los rótulos BLOCK) y en `CONFIG.SECTORES`; la vista con zoom de cada sector se calcula sola a partir de sus zonas.

## Estructura

```
index.html / styles.css / app.js   UI (mapa con pan/zoom, ficha, cobranzas, carga de datos, alertas)
config.js                          API_URL, plantas, sectores, umbrales
api.js                             capa de datos (modo demo o modo API, reintentos con _op)
importar.js                        lectura del Excel de cobranzas y propuesta de unidad por fila
reglas.js                          reglas de negocio (copia de la plataforma)
backend/                           reenvío del Apps Script viejo (NO es el backend)
anterior/                          backend de Apps Script anterior al pase (no desplegar)
planos/planta-baja.png|svg         fondo del plano + zonas clickeables
herramientas/                      extraer-plano.py · importar-alquileres.py · generar-datos.py · probar-importar.mjs
```

## Desarrollo local

Ver "Probar en la PC". No hay build.
