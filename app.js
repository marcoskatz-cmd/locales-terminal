// ============================================================
//  APP — mapa, ficha, dashboard, alertas, formularios.
//  No conoce si los datos vienen del mock o de Apps Script (eso lo resuelve api.js).
// ============================================================
(function () {
  'use strict';

  var D = null;                 // datos: {locales, contratos, cuotas, pagos, mantenimiento, historial, listas}
  var plantaActual = CONFIG.PLANTAS[0].id;
  var sectorActual = 'TODO';    // 'TODO' o un valor de CONFIG.SECTORES
  var vistaBase = null;         // viewBox completo del SVG [x, y, w, h]
  var vistaSector = null;       // viewBox de la vista actual (sector o todo), a donde vuelve ⌂
  var localSel = null;
  var tabFicha = 'resumen';
  var filtroEstado = 'todos';
  var filtroCategoria = '';
  var textoBusqueda = '';
  var svgCache = {};
  var zonaALocal = {};          // id de zona del SVG -> id_local (una unidad puede tener varias zonas)
  var resumenCache = {};        // resumenLocal() por id, se vacía cada vez que cambian los datos
  var vistaMovil = 'mapa';      // 'mapa' | 'lista' (en celular se ve una por vez)
  var iniciando = false;
  var CLAVE_CACHE = 'locales_datos_v1';
  var planillaUrl = '';         // enlace a la planilla de Google (lo manda el backend en cargarTodo)
  var usuarioNombre = '';       // quién está operando (lo manda el backend)
  var vistaActual = 'mapa';     // mapa | lista | cobranzas
  var cobPeriodo = null;        // mes que muestra la vista Cobranzas (AAAA-MM)
  var cobFiltro = 'saldo';      // saldo | todas | pagadas
  var cobTexto = '';

  function recordarPlanilla(resp) {
    if (resp && resp.planillaUrl) { planillaUrl = resp.planillaUrl; try { localStorage.setItem('locales_planilla_url', planillaUrl); } catch (e) { } }
    if (resp && resp.usuario) { usuarioNombre = resp.usuario; var q = $('quien'); if (q) q.textContent = usuarioNombre; }
  }

  function invalidar() { resumenCache = {}; }
  function setDatos(nuevos) { D = nuevos; invalidar(); if (!API.modoDemo) { try { localStorage.setItem(CLAVE_CACHE, JSON.stringify({ t: Date.now(), datos: nuevos })); } catch (e) { } } }
  function leerCache() { if (API.modoDemo) return null; try { var c = JSON.parse(localStorage.getItem(CLAVE_CACHE) || 'null'); return c && c.datos && c.datos.locales ? c : null; } catch (e) { return null; } }
  function esMovil() { return window.matchMedia('(max-width: 900px)').matches; }

  function zonasDe(l) { return String(l.zonas || '').split(';').map(function (z) { return z.trim(); }).filter(Boolean); }
  function reindexarZonas() {
    zonaALocal = {};
    if (!D) return;
    D.locales.forEach(function (l) { zonasDe(l).forEach(function (z) { zonaALocal[z] = l.id_local; }); });
    // Compatibilidad: si una unidad no declara zonas pero existe una zona con su mismo id, se usa
    D.locales.forEach(function (l) { if (!zonasDe(l).length && !zonaALocal[l.id_local]) zonaALocal[l.id_local] = l.id_local; });
  }
  function localDeZona(idZona) { var id = zonaALocal[idZona]; return id ? D.locales.filter(function (x) { return x.id_local === id; })[0] : null; }
  function tienePlano(planta) { return CONFIG.PLANTAS.some(function (p) { return p.id === planta; }); }

  var $ = function (id) { return document.getElementById(id); };
  var HOY = REGLAS.hoyISO();

  // ---------- utilidades ----------
  function esc(s) { return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmtMonto(n) { n = REGLAS.num(n); return '$ ' + n.toLocaleString('es-AR', { maximumFractionDigits: 0 }); }
  function fmtFecha(iso) { if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso || '—'; var p = iso.slice(0, 10).split('-'); return p[2] + '/' + p[1] + '/' + p[0]; }
  function fmtPeriodo(per) { var m = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']; var p = per.split('-'); return m[parseInt(p[1], 10) - 1] + ' ' + p[0]; }
  function diasHasta(iso) { if (!iso) return null; var a = new Date(HOY + 'T00:00:00'), b = new Date(iso + 'T00:00:00'); return Math.round((b - a) / 86400000); }
  function periodoActual() { return HOY.slice(0, 7); }
  function opciones(lista, sel, vacio) {
    var h = vacio !== undefined ? '<option value="">' + esc(vacio) + '</option>' : '';
    (lista || []).forEach(function (o) { h += '<option value="' + esc(o) + '"' + (o === sel ? ' selected' : '') + '>' + esc(o) + '</option>'; });
    return h;
  }
  function toast(msg, esError) {
    var t = $('toast'); t.textContent = msg; t.className = 'toast' + (esError ? ' error' : ''); t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.hidden = true; }, esError ? 5000 : 2800);
  }
  function nombrePlanta(id) { var p = CONFIG.PLANTAS.filter(function (x) { return x.id === id; })[0]; return p ? p.nombre : id; }

  // ---------- cálculo de estado (nunca se carga a mano) ----------
  function resumenLocal(l) {
    if (resumenCache[l.id_local]) return resumenCache[l.id_local];
    var r = calcularResumen(l); resumenCache[l.id_local] = r; return r;
  }
  function calcularResumen(l) {
    var vig = REGLAS.contratoVigente(D, l.id_local);
    var cuotas = D.cuotas.filter(function (q) { return q.id_local === l.id_local; });
    var deuda = { ALQUILER: { meses: 0, monto: 0 }, EXPENSAS: { meses: 0, monto: 0 } };
    var vencidas = [];
    cuotas.forEach(function (q) {
      if (q.estado === 'PAGADA') return;
      if (q.vencimiento < HOY) {
        var s = REGLAS.saldoCuota(D, q);
        deuda[q.concepto].meses++; deuda[q.concepto].monto += s; vencidas.push(q);
      }
    });
    var mantPend = D.mantenimiento.filter(function (m) { return m.id_local === l.id_local && m.estado !== 'RESUELTO'; });
    var estadoVisual = l.activo === false ? 'inactivo' : l.estado === 'REFACCION' ? 'refaccion' : l.estado === 'JUDICIAL' ? 'judicial' : l.estado === 'LIBRE' ? 'libre' : (vencidas.length ? 'deuda' : 'aldia');
    var totalDeuda = deuda.ALQUILER.monto + deuda.EXPENSAS.monto;
    return { contrato: vig, deuda: deuda, totalDeuda: totalDeuda, vencidas: vencidas, mantPend: mantPend, estadoVisual: estadoVisual,
      contratoIncompleto: !!vig && (!vig.fecha_fin || !REGLAS.num(vig.monto_alquiler)),
      diasVenc: vig && vig.fecha_fin ? diasHasta(vig.fecha_fin) : null, diasAjuste: vig && vig.proxima_fecha_ajuste ? diasHasta(vig.proxima_fecha_ajuste) : null };
  }
  var NOMBRE_ESTADO = { libre: 'Libre', aldia: 'Alquilado · al día', deuda: 'Alquilado · con deuda', refaccion: 'En refacción', judicial: 'En gestión judicial', inactivo: 'Uso interno (no se alquila)', sindatos: 'Zona sin unidad asignada' };
  function etiquetaCorta(l) { return String(l.nombre || l.id_local).replace(/^local\s+/i, ''); }

  function localesFiltrados() {
    var t = textoBusqueda.toLowerCase();
    return D.locales.map(function (l) { return { l: l, r: resumenLocal(l) }; }).filter(function (x) {
      if (sectorActual !== 'TODO' && x.l.sector !== sectorActual) return false;
      if (filtroCategoria && x.l.categoria !== filtroCategoria) return false;
      if (filtroEstado === 'mant' && !x.r.mantPend.length) return false;
      if (filtroEstado === 'incompleto' && !x.r.contratoIncompleto) return false;
      if (['libre', 'aldia', 'deuda', 'refaccion', 'judicial', 'inactivo'].indexOf(filtroEstado) >= 0 && x.r.estadoVisual !== filtroEstado) return false;
      if (t) {
        var blob = [x.l.id_local, x.l.nombre, x.l.rubro, x.l.sector, x.l.categoria, x.l.zonas, x.r.contrato ? x.r.contrato.inquilino : ''].join(' ').toLowerCase();
        if (blob.indexOf(t) < 0) return false;
      }
      return true;
    });
  }

  // ---------- alertas ----------
  function calcularAlertas() {
    var out = { vencimientos: [], ajustes: [], mora: [], fallas: [] };
    var maxV = Math.max.apply(null, CONFIG.ALERTA_VENCIMIENTO);
    D.locales.forEach(function (l) {
      var r = resumenLocal(l);
      if (r.contrato) {
        if (r.diasVenc !== null && r.diasVenc <= maxV) out.vencimientos.push({ l: l, r: r, dias: r.diasVenc });
        if (r.diasAjuste !== null && r.diasAjuste <= CONFIG.ALERTA_AJUSTE) out.ajustes.push({ l: l, r: r, dias: r.diasAjuste });
      }
      if (r.totalDeuda > 0) out.mora.push({ l: l, r: r });
    });
    D.mantenimiento.forEach(function (m) { if (m.estado !== 'RESUELTO' && m.prioridad === 'ALTA') out.fallas.push(m); });
    out.vencimientos.sort(function (a, b) { return a.dias - b.dias; });
    out.ajustes.sort(function (a, b) { return a.dias - b.dias; });
    out.mora.sort(function (a, b) { return b.r.totalDeuda - a.r.totalDeuda; });
    out.total = out.vencimientos.length + out.ajustes.length + out.mora.length + out.fallas.length;
    return out;
  }

  // ---------- render general ----------
  function renderTodo() {
    renderKpis();
    renderFiltros();
    renderLista();
    renderPlantas();
    renderSectores();
    pintarMapa();
    var n = calcularAlertas().total;
    ['alertas-num', 'alertas-num-movil'].forEach(function (id) { var el = $(id); if (el) { el.textContent = n; el.hidden = !n; } });
    if (localSel) renderFicha();
    if (vistaActual === 'cobranzas') renderCobranzas();
    if (!$('panel-alertas').hidden) renderAlertas();
  }

  function renderKpisEsqueleto() {
    $('kpis').innerHTML = ['Ocupación', 'm² alquilados', 'Unidades libres', 'Deuda total', 'Mant. pendiente'].map(function (t) { return '<div class="kpi esqueleto"><div class="kpi-label">' + t + '</div><div class="kpi-valor">00000</div><div class="kpi-sub">cargando…</div></div>'; }).join('');
  }
  function renderKpis() {
    var act = D.locales.filter(function (l) { return l.activo !== false; });
    var m2Tot = 0, m2Alq = 0, alq = 0, jud = 0, deuda = 0, deudaLoc = 0, mant = 0, libres = 0, incompletos = 0;
    act.forEach(function (l) {
      var r = resumenLocal(l); m2Tot += REGLAS.num(l.m2);
      if (l.estado === 'ALQUILADO') { alq++; m2Alq += REGLAS.num(l.m2); }
      if (l.estado === 'JUDICIAL') { jud++; m2Alq += REGLAS.num(l.m2); }
      if (l.estado === 'LIBRE') libres++;
      if (r.totalDeuda > 0) { deuda += r.totalDeuda; deudaLoc++; }
      if (r.contratoIncompleto) incompletos++;
    });
    mant = D.mantenimiento.filter(function (m) { return m.estado !== 'RESUELTO'; }).length;
    var pct = act.length ? Math.round((alq + jud) / act.length * 100) : 0;
    $('kpis').innerHTML =
      kpi('Ocupación', pct + '%', (alq + jud) + ' de ' + act.length + ' unidades' + (jud ? ' · ' + jud + ' judicial' : ''), 'kpi-ok', 'todos') +
      kpi('Unidades libres', libres, libres === 1 ? 'disponible' : 'disponibles', '', 'libre') +
      kpi('Deuda total', fmtMonto(deuda), deudaLoc + (deudaLoc === 1 ? ' unidad con deuda' : ' unidades con deuda'), 'kpi-deuda', 'deuda') +
      kpi('Mant. pendiente', mant, mant === 1 ? 'trabajo abierto' : 'trabajos abiertos', 'kpi-mant', 'mant') +
      (incompletos ? kpi('Contratos a completar', incompletos, 'sin fechas o monto', 'kpi-incompleto', 'incompleto') : '') +
      (m2Tot ? kpi('m² alquilados', m2Alq.toLocaleString('es-AR', { maximumFractionDigits: 0 }), 'de ' + m2Tot.toLocaleString('es-AR', { maximumFractionDigits: 0 }) + ' m² · libres ' + (m2Tot - m2Alq).toLocaleString('es-AR', { maximumFractionDigits: 0 }), '', '')
        : kpi('m² alquilados', '—', 'falta cargar superficies', '', ''));
    $('kpis').querySelectorAll('.kpi.clickeable').forEach(function (k) {
      k.onclick = function () {
        filtroEstado = k.dataset.filtro; filtroCategoria = '';
        renderKpis(); renderFiltros(); renderLista(); pintarMapa();
        if (esMovil()) setVista('lista');
      };
    });
  }
  function kpi(label, valor, sub, cls, filtro) {
    var click = filtro !== '' && filtro !== undefined;
    return '<button type="button" class="kpi ' + cls + (click ? ' clickeable' : '') + (click && filtroEstado === filtro && filtro !== 'todos' ? ' activo' : '') + '"' + (click ? ' data-filtro="' + filtro + '" title="Ver estas unidades en la lista"' : ' tabindex="-1"') + '><div class="kpi-label">' + label + '</div><div class="kpi-valor">' + valor + '</div><div class="kpi-sub">' + sub + '</div></button>';
  }

  function renderFiltros() {
    var cnt = { todos: 0, libre: 0, aldia: 0, deuda: 0, refaccion: 0, judicial: 0, inactivo: 0, mant: 0, incompleto: 0 };
    D.locales.forEach(function (l) {
      if (sectorActual !== 'TODO' && l.sector !== sectorActual) return;
      if (filtroCategoria && l.categoria !== filtroCategoria) return;
      var r = resumenLocal(l); cnt.todos++; cnt[r.estadoVisual] = (cnt[r.estadoVisual] || 0) + 1; if (r.mantPend.length) cnt.mant++; if (r.contratoIncompleto) cnt.incompleto++;
    });
    var defs = [['todos', 'Todos'], ['libre', 'Libres'], ['aldia', 'Al día'], ['deuda', 'Con deuda']];
    if (cnt.refaccion) defs.push(['refaccion', 'Refacción']);
    if (cnt.mant) defs.push(['mant', 'Con mant.']);
    if (cnt.judicial) defs.push(['judicial', 'Judicial']);
    if (cnt.incompleto) defs.push(['incompleto', 'Contrato a completar']);
    if (cnt.inactivo) defs.push(['inactivo', 'Uso interno']);
    if (!defs.some(function (d) { return d[0] === filtroEstado; })) filtroEstado = 'todos';
    // Selector de categoría (boletería / local / góndola / oficina...)
    var cats = (D.listas.categorias || []).filter(function (c) { return D.locales.some(function (l) { return l.categoria === c; }); });
    var sel = $('filtro-categoria');
    if (sel && cats.length) { sel.hidden = false; sel.innerHTML = '<option value="">Todas las categorías</option>' + opciones(cats, filtroCategoria); sel.onchange = function () { filtroCategoria = sel.value; renderFiltros(); renderLista(); pintarMapa(); }; }
    else if (sel) sel.hidden = true;
    $('filtros').innerHTML = defs.map(function (d) { return '<button class="chip' + (filtroEstado === d[0] ? ' activo' : '') + '" data-f="' + d[0] + '">' + d[1] + '<span class="n">' + cnt[d[0]] + '</span></button>'; }).join('');
    $('filtros').querySelectorAll('.chip').forEach(function (b) { b.onclick = function () { filtroEstado = b.dataset.f; renderKpis(); renderFiltros(); renderLista(); pintarMapa(); }; });
  }

  function renderLista() {
    var items = localesFiltrados();
    var res = $('lista-resumen');
    if (res) res.textContent = items.length + (items.length === 1 ? ' unidad' : ' unidades') + (sectorActual !== 'TODO' ? ' en ' + sectorActual : '') + (filtroCategoria ? ' · ' + filtroCategoria : '') + (filtroEstado !== 'todos' ? ' · filtro activo' : '');
    if (!items.length) { $('lista-locales').innerHTML = '<div class="lista-vacia">Ninguna unidad coincide.<br><button class="btn btn-chico" id="btn-limpiar-filtros" style="margin-top:8px">Quitar filtros</button></div>'; var bl = $('btn-limpiar-filtros'); if (bl) bl.onclick = function () { filtroEstado = 'todos'; filtroCategoria = ''; textoBusqueda = ''; $('buscador').value = ''; if (sectorActual !== 'TODO') cambiarSector('TODO'); else { renderKpis(); renderFiltros(); renderLista(); pintarMapa(); } }; return; }
    $('lista-locales').innerHTML = items.map(function (x) {
      var det = x.r.estadoVisual === 'inactivo' ? (x.r.contrato ? x.r.contrato.inquilino : (x.l.rubro || 'Uso interno'))
        : x.r.contrato ? x.r.contrato.inquilino : (x.l.estado === 'REFACCION' ? 'En refacción' : 'Libre' + (REGLAS.num(x.l.m2) ? ' · ' + x.l.m2 + ' m²' : ''));
      if (!zonasDe(x.l).length && !(sinZonaEnPlano(x.l) === false)) det += ' · sin ubicación en el plano';
      var tag = x.r.totalDeuda > 0 ? fmtMonto(x.r.totalDeuda) : (x.r.mantPend.length ? '🔧 ' + x.r.mantPend.length : (x.r.contratoIncompleto ? '<span title="Faltan datos del contrato">contrato incompleto</span>' : ''));
      var donde = sectorActual === 'TODO' ? (x.l.sector || nombrePlanta(x.l.planta)) : '';
      return '<li data-id="' + x.l.id_local + '" class="' + (localSel === x.l.id_local ? 'sel' : '') + '">' +
        '<span class="punto sw-' + x.r.estadoVisual + '"></span>' +
        '<div><div class="nom">' + esc(x.l.nombre) + (donde ? ' <span class="cat">· ' + esc(donde) + '</span>' : '') + '</div><div class="det">' + esc(det) + '</div></div>' +
        '<div class="tag">' + tag + (x.r.mantPend.length && x.r.totalDeuda > 0 ? '<br>🔧 ' + x.r.mantPend.length : '') + '</div></li>';
    }).join('');
    $('lista-locales').querySelectorAll('li').forEach(function (li) { li.onclick = function () { abrirFicha(li.dataset.id, null, false); }; });
  }

  // true si la unidad no está dibujada en el plano de su planta (false si sí está; null si su planta no tiene plano)
  function sinZonaEnPlano(l) {
    if (!tienePlano(l.planta)) return null;
    var svg = $('mapa').querySelector('svg'); if (!svg) return null;
    var zs = zonasDe(l); if (!zs.length) zs = [l.id_local];
    return !zs.some(function (z) { return !!svg.getElementById(z); });
  }

  // ---------- sectores (vistas con zoom dentro de una planta) ----------
  function sectoresDePlanta() {
    var presentes = {};
    D.locales.forEach(function (l) { if (l.sector) presentes[l.sector] = (presentes[l.sector] || 0) + 1; });
    var orden = CONFIG.SECTORES || [];
    return Object.keys(presentes).sort(function (a, b) { var ia = orden.indexOf(a), ib = orden.indexOf(b); return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b); })
      .map(function (s) { return { id: s, n: presentes[s] }; });
  }
  function renderSectores() {
    var secs = sectoresDePlanta();
    var cont = $('sectores-tabs');
    if (!secs.length) { cont.innerHTML = ''; return; }
    cont.innerHTML = '<button data-s="TODO" class="' + (sectorActual === 'TODO' ? 'activa' : '') + '">Todo</button>' +
      secs.map(function (s) { return '<button data-s="' + esc(s.id) + '" class="' + (sectorActual === s.id ? 'activa' : '') + '">' + esc(s.id) + ' <span style="opacity:.6">' + s.n + '</span></button>'; }).join('');
    cont.querySelectorAll('button').forEach(function (b) { b.onclick = function () { cambiarSector(b.dataset.s); }; });
  }
  // Vista de una sola unidad: sus zonas con margen, pero nunca más chica que un pedazo reconocible del plano
  function cajaLocal(l) {
    var svg = $('mapa').querySelector('svg'); if (!svg || !vistaBase) return null;
    var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, n = 0;
    (zonasDe(l).length ? zonasDe(l) : [l.id_local]).forEach(function (idz) {
      var z = svg.getElementById(idz); if (!z) return;
      var bb = z.getBBox(); n++;
      x0 = Math.min(x0, bb.x); y0 = Math.min(y0, bb.y); x1 = Math.max(x1, bb.x + bb.width); y1 = Math.max(y1, bb.y + bb.height);
    });
    if (!n) return null;
    var cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, w = Math.max(x1 - x0, 90), h = Math.max(y1 - y0, 60);
    return ajustarAspecto([cx - w * 0.75, cy - h * 0.75, w * 1.5, h * 1.5]);
  }
  function enfocarLocal(l) {
    var vb = cajaLocal(l);
    if (!vb) { toast('Esta unidad no está dibujada en el plano.'); return false; }
    if (l.sector && sectorActual !== l.sector && sectorActual !== 'TODO') { sectorActual = l.sector; renderSectores(); renderFiltros(); renderLista(); }
    setViewBox(vb); pintarMapa();
    return true;
  }
  function cajaSector(sector) {
    var svg = $('mapa').querySelector('svg'); if (!svg || !vistaBase || !D) return vistaBase;
    var r = svg.getBoundingClientRect(), vertical = r.width && r.height && r.width / r.height < 0.9;
    // En pantalla vertical (celular) la terminal entera queda finita: se arranca por el extremo izquierdo, a la altura
    // de los locales, y se recorre deslizando el dedo.
    if (sector === 'TODO' && !vertical) return vistaBase.slice();
    var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, n = 0;
    D.locales.forEach(function (l) {
      if (sector !== 'TODO' && l.sector !== sector) return;
      var zs = zonasDe(l); if (!zs.length) zs = [l.id_local];
      zs.forEach(function (idz) {
        var z = svg.getElementById(idz); if (!z) return;
        var bb = z.getBBox(); n++;
        x0 = Math.min(x0, bb.x); y0 = Math.min(y0, bb.y); x1 = Math.max(x1, bb.x + bb.width); y1 = Math.max(y1, bb.y + bb.height);
      });
    });
    if (!n) return vistaBase.slice();
    if (sector === 'TODO') { var hT = (y1 - y0) * 1.6 + 8, wT = hT * r.width / r.height; return [x0 - 6, (y0 + y1) / 2 - hT / 2, wT, hT]; }
    var mx = (x1 - x0) * 0.08 + 4, my = (y1 - y0) * 0.12 + 4;
    return ajustarAspecto([x0 - mx, y0 - my, (x1 - x0) + 2 * mx, (y1 - y0) + 2 * my]);
  }
  // Ensancha el viewBox para que respete la proporción del contenedor (así el zoom no deja bandas raras)
  function ajustarAspecto(vb) {
    var svg = $('mapa').querySelector('svg'); if (!svg) return vb;
    var r = svg.getBoundingClientRect(); if (!r.width || !r.height) return vb;
    var asp = r.width / r.height, w = vb[2], h = vb[3];
    if (w / h < asp) { var nw = h * asp; return [vb[0] - (nw - w) / 2, vb[1], nw, h]; }
    var nh = w / asp; return [vb[0], vb[1] - (nh - h) / 2, w, nh];
  }
  function setViewBox(vb) {
    var svg = $('mapa').querySelector('svg'); if (!svg) return;
    svg.setAttribute('viewBox', vb.map(function (v) { return Math.round(v * 100) / 100; }).join(' '));
    svg._vb = vb;
  }
  function cambiarSector(s) {
    sectorActual = s;
    renderSectores(); renderFiltros(); renderLista();
    vistaSector = cajaSector(s); setViewBox(vistaSector);
    pintarMapa();
  }
  function zoomEn(factor, px, py) {
    var svg = $('mapa').querySelector('svg'); if (!svg || !svg._vb) return;
    var vb = svg._vb, r = svg.getBoundingClientRect();
    var fx = px === undefined ? 0.5 : (px - r.left) / r.width, fy = py === undefined ? 0.5 : (py - r.top) / r.height;
    var nw = vb[2] / factor, nh = vb[3] / factor;
    var maxW = vistaBase[2] * 1.3; if (nw > maxW) { factor = vb[2] / maxW; nw = maxW; nh = vb[3] / factor; }
    var minW = 40; if (nw < minW) { nw = minW; nh = vb[3] * (minW / vb[2]); }
    setViewBox([vb[0] + (vb[2] - nw) * fx, vb[1] + (vb[3] - nh) * fy, nw, nh]);
  }
  function activarPanZoom(svg) {
    var punteros = {}, arrastre = null, pinch = null, movio = false;
    svg.addEventListener('wheel', function (e) { e.preventDefault(); zoomEn(e.deltaY < 0 ? 1.18 : 1 / 1.18, e.clientX, e.clientY); }, { passive: false });
    svg.addEventListener('dblclick', function (e) { e.preventDefault(); zoomEn(1.8, e.clientX, e.clientY); });
    svg.addEventListener('pointerdown', function (e) {
      // OJO: no capturar el puntero acá. Con captura, el click llega al <svg> y no al local: la ficha no se abre.
      // La captura se toma recién cuando hay arrastre real (ver pointermove).
      punteros[e.pointerId] = { x: e.clientX, y: e.clientY }; movio = false;
      var ids = Object.keys(punteros);
      if (ids.length === 1) arrastre = { x: e.clientX, y: e.clientY, vb: svg._vb.slice() };
      else if (ids.length === 2) { var a = punteros[ids[0]], b = punteros[ids[1]]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), vb: svg._vb.slice(), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 }; arrastre = null; }
    });
    svg.addEventListener('pointermove', function (e) {
      if (!punteros[e.pointerId]) return;
      punteros[e.pointerId] = { x: e.clientX, y: e.clientY };
      var r = svg.getBoundingClientRect();
      if (pinch) {
        var ids = Object.keys(punteros); if (ids.length < 2) return;
        var a = punteros[ids[0]], b = punteros[ids[1]], d = Math.hypot(a.x - b.x, a.y - b.y);
        if (!movio) { Object.keys(punteros).forEach(function (id) { try { svg.setPointerCapture(Number(id)); } catch (err) { } }); }
        var f = Math.max(0.2, Math.min(5, d / pinch.d)); var vb = pinch.vb;
        var fx = (pinch.cx - r.left) / r.width, fy = (pinch.cy - r.top) / r.height, nw = vb[2] / f, nh = vb[3] / f;
        setViewBox([vb[0] + (vb[2] - nw) * fx, vb[1] + (vb[3] - nh) * fy, nw, nh]); movio = true; return;
      }
      if (arrastre) {
        var dx = (e.clientX - arrastre.x) * (arrastre.vb[2] / r.width), dy = (e.clientY - arrastre.y) * (arrastre.vb[3] / r.height);
        if (Math.abs(e.clientX - arrastre.x) + Math.abs(e.clientY - arrastre.y) > 4) {
          if (!movio) { try { svg.setPointerCapture(e.pointerId); } catch (err) { } }
          movio = true; svg.classList.add('arrastrando');
        }
        setViewBox([arrastre.vb[0] - dx, arrastre.vb[1] - dy, arrastre.vb[2], arrastre.vb[3]]);
      }
    });
    var soltar = function (e) {
      delete punteros[e.pointerId];
      if (!Object.keys(punteros).length) { arrastre = null; pinch = null; svg.classList.remove('arrastrando'); }
      else if (Object.keys(punteros).length === 1) { pinch = null; var k = Object.keys(punteros)[0]; arrastre = { x: punteros[k].x, y: punteros[k].y, vb: svg._vb.slice() }; }
    };
    svg.addEventListener('pointerup', soltar); svg.addEventListener('pointercancel', soltar);
    // Un click sobre una zona después de arrastrar no debe abrir la ficha
    svg.addEventListener('click', function (e) { if (movio) { e.stopPropagation(); e.preventDefault(); movio = false; } }, true);
  }

  function renderPlantas() {
    $('plantas-tabs').hidden = CONFIG.PLANTAS.length < 2;
    $('plantas-tabs').innerHTML = CONFIG.PLANTAS.map(function (p) {
      var n = D.locales.filter(function (l) { return l.planta === p.id; }).length;
      return '<button data-p="' + p.id + '" class="' + (plantaActual === p.id ? 'activa' : '') + '">' + esc(p.nombre) + ' <span style="opacity:.6">' + n + '</span></button>';
    }).join('');
    $('plantas-tabs').querySelectorAll('button').forEach(function (b) { b.onclick = function () { cambiarPlanta(b.dataset.p); }; });
  }

  // ---------- mapa ----------
  async function cambiarPlanta(id) {
    plantaActual = id; sectorActual = 'TODO';
    renderPlantas();
    await cargarPlano();
    renderSectores(); renderFiltros(); renderLista();
    pintarMapa();
  }
  async function cargarPlano() {
    var p = CONFIG.PLANTAS.filter(function (x) { return x.id === plantaActual; })[0];
    if (!svgCache[p.id]) {
      try { var r = await fetch(p.archivo + '?v=' + Date.now()); svgCache[p.id] = await r.text(); }
      catch (e) { $('mapa').innerHTML = '<div class="cargando">No se pudo cargar el plano ' + esc(p.archivo) + '.</div>'; return; }
    }
    $('mapa').innerHTML = svgCache[p.id];
    var svg = $('mapa').querySelector('svg');
    if (!svg) return;
    svg.removeAttribute('width'); svg.removeAttribute('height');
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    reindexarZonas();
    // Patrón para "en gestión judicial" (violeta rayado), por si el SVG no lo trae
    if (!svg.querySelector('#rayado-judicial')) {
      var defs = svg.querySelector('defs') || svg.insertBefore(document.createElementNS('http://www.w3.org/2000/svg', 'defs'), svg.firstChild);
      defs.insertAdjacentHTML('beforeend', '<pattern id="rayado-judicial" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><rect width="6" height="6" fill="#ede9fe"/><line x1="0" y1="0" x2="0" y2="6" stroke="#7e22ce" stroke-width="2.5"/></pattern>');
    }
    vistaBase = (svg.getAttribute('viewBox') || '0 0 1000 600').split(/[\s,]+/).map(Number);
    vistaBase = ajustarAspecto(vistaBase);
    vistaSector = cajaSector(sectorActual);
    setViewBox(vistaSector);
    activarPanZoom(svg);
    // Avisar si el plano tiene zonas sin local o locales sin zona (diagnóstico del plano)
    var zonas = Array.prototype.slice.call(svg.querySelectorAll('.zona'));
    var idsPlano = zonas.map(function (z) { return z.id; });
    var sinDatos = idsPlano.filter(function (i) { return !zonaALocal[i]; });
    var sinZona = D.locales.filter(function (l) { return l.planta === p.id && !(zonasDe(l).length ? zonasDe(l) : [l.id_local]).some(function (z) { return idsPlano.indexOf(z) >= 0; }); }).map(function (l) { return l.id_local; });
    if (sinDatos.length || sinZona.length) console.warn('Plano ' + p.id + ' — zonas sin unidad asignada: ' + sinDatos.join(', ') + ' | unidades de esta planta sin zona en el plano: ' + sinZona.join(', '));
    zonas.forEach(function (z) {
      var l = localDeZona(z.id);
      var t0 = z.querySelector('title'); var etiquetaPlano = t0 ? t0.textContent : z.id.replace(/^L-/, '');
      z.setAttribute('data-etiqueta', etiquetaPlano);
      z.onclick = function () {
        var lz = localDeZona(z.id);
        if (lz) abrirFicha(lz.id_local, null, true);
        else formZonaLibre(z.id, z.getAttribute('data-etiqueta') || z.id);
      };
      var bb = z.getBBox();
      var g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.setAttribute('class', 'etiqueta'); g.setAttribute('data-for', z.id);
      var texto = etiquetaPlano;   // el número que figura en el plano, que es como lo nombra todo el mundo
      // Tamaño de letra proporcional a la zona: entra en el ancho y no supera la mitad del alto
      var fs = Math.max(2, Math.min(16, bb.width / (Math.max(texto.length, 2) * 0.62), bb.height * 0.5));
      var conSub = bb.width > 26 && bb.height > 16;
      var cy0 = bb.y + bb.height / 2 + (conSub ? -fs * 0.15 : fs * 0.35);
      g.innerHTML = '<text x="' + (bb.x + bb.width / 2) + '" y="' + cy0 + '" text-anchor="middle" font-size="' + fs + '">' + esc(texto) + '</text>' +
        (conSub ? '<text class="sub" x="' + (bb.x + bb.width / 2) + '" y="' + (cy0 + fs * 0.9) + '" text-anchor="middle" font-size="' + (fs * .62) + '" data-sub="' + z.id + '"></text>' : '');
      z.parentNode.insertBefore(g, z.nextSibling);
      var badge = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      badge.setAttribute('class', 'badge-mant'); badge.setAttribute('data-for', z.id); badge.setAttribute('visibility', 'hidden');
      var br = Math.max(2.5, Math.min(8, Math.min(bb.width, bb.height) * 0.28));
      badge.innerHTML = '<circle cx="' + (bb.x + bb.width - br - 1) + '" cy="' + (bb.y + br + 1) + '" r="' + br + '"/><text x="' + (bb.x + bb.width - br - 1) + '" y="' + (bb.y + br + 1 + br * 0.4) + '" text-anchor="middle" font-size="' + (br * 1.15) + '">🔧</text>';
      g.parentNode.insertBefore(badge, g.nextSibling);
      if (!t0) { var t = document.createElementNS('http://www.w3.org/2000/svg', 'title'); z.appendChild(t); }
    });
  }
  function pintarMapa() {
    var svg = $('mapa').querySelector('svg'); if (!svg) return;
    var visibles = {}; localesFiltrados().forEach(function (x) { visibles[x.l.id_local] = true; });
    svg.querySelectorAll('.zona').forEach(function (z) {
      var l = localDeZona(z.id);
      var et = svg.querySelector('.etiqueta[data-for="' + z.id + '"]'), bd = svg.querySelector('.badge-mant[data-for="' + z.id + '"]');
      if (!l) {
        z.setAttribute('data-estado', 'sindatos'); z.classList.remove('sel');
        var t0 = z.querySelector('title'); if (t0) t0.textContent = z.id + ' · sin unidad asignada';
        return;
      }
      var r = resumenLocal(l);
      z.setAttribute('data-estado', r.estadoVisual);
      z.classList.toggle('sel', localSel === l.id_local);
      var aten = !visibles[l.id_local];
      z.classList.toggle('atenuada', aten); if (et) et.classList.toggle('atenuada', aten); if (bd) bd.classList.toggle('atenuada', aten);
      if (bd) bd.setAttribute('visibility', r.mantPend.length ? 'visible' : 'hidden');
      var sub = svg.querySelector('[data-sub="' + z.id + '"]');
      if (sub) sub.textContent = r.contrato ? r.contrato.inquilino : (l.estado === 'REFACCION' ? 'refacción' : r.estadoVisual === 'inactivo' ? (l.rubro || 'uso interno') : 'libre' + (REGLAS.num(l.m2) ? ' · ' + l.m2 + ' m²' : ''));
      var t = z.querySelector('title'); if (t) t.textContent = l.nombre + (r.contrato ? ' · ' + r.contrato.inquilino : '') + ' · ' + NOMBRE_ESTADO[r.estadoVisual] + (r.totalDeuda ? ' · debe ' + fmtMonto(r.totalDeuda) : '') + (r.mantPend.length ? ' · ' + r.mantPend.length + ' trabajo(s) pendiente(s)' : '');
    });
  }

  // ---------- ficha ----------
  // desdeMapa=true: el usuario ya está viendo el local, no se mueve la vista. Desde la lista o alertas: se enfoca su sector.
  async function abrirFicha(id, tab, desdeMapa) {
    localSel = id; if (tab) tabFicha = tab;
    var l = D.locales.filter(function (x) { return x.id_local === id; })[0];
    if (l && l.planta !== plantaActual && tienePlano(l.planta)) { await cambiarPlanta(l.planta); }
    if (l && !desdeMapa && l.sector && sectorActual !== l.sector && tienePlano(l.planta)) cambiarSector(l.sector);
    $('ficha').hidden = false; $('ficha-fondo').hidden = false; $('panel-alertas').hidden = true;
    $('ficha-cuerpo').scrollTop = 0;
    renderFicha(); renderLista(); pintarMapa();
  }
  function cerrarFicha() { localSel = null; $('ficha').hidden = true; $('ficha-fondo').hidden = true; renderLista(); pintarMapa(); }

  // Botonera de acciones rápidas de la ficha: lo que más se hace, sin buscar la pestaña
  function renderAccionesFicha(l, r) {
    var abiertas = D.cuotas.some(function (q) { return q.id_local === l.id_local && q.estado !== 'PAGADA'; });
    var h = '';
    if (abiertas) h += '<button class="btn btn-primario" data-accion="registrar-pago">💲 Registrar pago</button>';
    if (!r.contrato && l.activo !== false) h += '<button class="btn btn-primario" data-accion="nuevo-contrato">＋ Cargar contrato</button>';
    if (r.contratoIncompleto) h += '<button class="btn" data-accion="editar-contrato" data-id="' + r.contrato.id_contrato + '">✎ Completar contrato</button>';
    h += '<button class="btn" data-accion="nueva-falla">🔧 Reportar falla</button>';
    if (tienePlano(l.planta) && (zonasDe(l).length || $('mapa').querySelector('svg') && $('mapa').querySelector('svg').getElementById(l.id_local))) h += '<button class="btn" data-accion="ver-plano">📍 Ver en el plano</button>';
    h += '<button class="btn" data-accion="editar-local">Editar</button>';
    $('ficha-acciones').innerHTML = h;
  }

  function renderFicha() {
    var l = D.locales.filter(function (x) { return x.id_local === localSel; })[0]; if (!l) return;
    var r = resumenLocal(l);
    var ubic = tienePlano(l.planta) ? nombrePlanta(l.planta) : (l.planta === 'PA' ? 'Planta alta (sin plano)' : l.planta === 'EXT' ? 'Predio / exterior' : l.planta);
    $('ficha-id').textContent = l.id_local + (l.categoria ? ' · ' + l.categoria : '') + ' · ' + ubic + (l.sector ? ' · ' + l.sector : '') + (zonasDe(l).length ? ' · plano: ' + zonasDe(l).join(', ') : (tienePlano(l.planta) ? ' · sin ubicación en el plano' : ''));
    $('ficha-titulo').textContent = l.nombre + (r.contrato ? ' — ' + r.contrato.inquilino : '');
    $('ficha-sub').textContent = (REGLAS.num(l.m2) ? l.m2 + ' m²' : 'superficie sin cargar') + (l.rubro ? ' · ' + l.rubro : '');
    $('ficha-estado').innerHTML = '<span class="pill pill-' + r.estadoVisual + '">' + NOMBRE_ESTADO[r.estadoVisual] + '</span>' +
      (r.contratoIncompleto ? '<span class="pill pill-gris" title="Faltan fechas o monto del contrato">Contrato incompleto</span>' : '') +
      (r.totalDeuda ? '<span class="pill pill-deuda">Debe ' + fmtMonto(r.totalDeuda) + '</span>' : '') +
      (r.mantPend.length ? '<span class="pill pill-mant">🔧 ' + r.mantPend.length + ' pendiente' + (r.mantPend.length > 1 ? 's' : '') + '</span>' : '');
    $('ficha-tabs').querySelectorAll('button').forEach(function (b) { b.classList.toggle('activa', b.dataset.tab === tabFicha); });
    var f = { resumen: tabResumen, contrato: tabContrato, pagos: tabPagos, mantenimiento: tabMantenimiento, historial: tabHistorial }[tabFicha];
    $('ficha-cuerpo').innerHTML = f(l, r);
    renderAccionesFicha(l, r);
    enlazarAcciones(l, r);
  }
  function dato(k, v, ancho) { return '<div class="dato' + (ancho ? ' ancho' : '') + '"><div class="k">' + k + '</div><div class="v">' + (v === '' || v === undefined || v === null ? '—' : v) + '</div></div>'; }

  function tabResumen(l, r) {
    var h = '';
    h += '<div class="bloque"><h3>Estado del local <button class="btn btn-chico" data-accion="editar-local">Editar</button></h3><div class="datos">' +
      dato('Estado', '<span class="pill pill-' + r.estadoVisual + '">' + NOMBRE_ESTADO[r.estadoVisual] + '</span>') + dato('Superficie', l.m2 + ' m²') +
      dato('Rubro', esc(l.rubro)) + dato('Sector', esc(l.sector)) +
      dato('En el plano', zonasDe(l).length ? zonasDe(l).map(function (z) { return '<span class="pill pill-gris">' + esc(z.replace(/^L-/, '')) + ' <button class="x" data-accion="quitar-zona" data-zona="' + esc(z) + '" title="Sacar esta zona del plano de la unidad">✕</button></span>'; }).join(' ')
        : (tienePlano(l.planta) ? '<span class="mini">Sin ubicar. Para ubicarla, tocá su zona punteada en el plano.</span>' : '—'), true) +
      dato('Observaciones', esc(l.observaciones), true) + '</div></div>';
    if (r.contrato) {
      var c = r.contrato;
      if (r.contratoIncompleto) h += '<div class="aviso">A este contrato le faltan datos (fechas de inicio y fin, o monto): se cargó desde las planillas de alquileres y cobranzas, que no los tienen. Completalo desde la pestaña Contrato → Editar, o en la planilla de relevamiento.</div>';
      h += '<div class="bloque"><h3>Contrato vigente <button class="btn btn-chico" data-tab-ir="contrato">Ver</button></h3><div class="datos">' +
        dato('Inquilino', esc(c.inquilino)) + dato('Alquiler mensual', fmtMonto(c.monto_alquiler)) +
        dato('Vence', fmtFecha(c.fecha_fin) + avisoDias(r.diasVenc, 'vence')) + dato('Próximo ajuste', c.proxima_fecha_ajuste ? fmtFecha(c.proxima_fecha_ajuste) + ' (' + esc(c.indice_ajuste) + ')' + avisoDias(r.diasAjuste, 'ajusta') : '—') + '</div></div>';
      h += '<div class="bloque"><h3>Situación de pagos <button class="btn btn-chico" data-tab-ir="pagos">Ver</button></h3>';
      if (r.totalDeuda > 0) {
        h += '<div class="aviso">Debe <strong>' + fmtMonto(r.totalDeuda) + '</strong>: ' + descDeuda(r.deuda) + '.</div>';
      } else h += '<div class="aviso aviso-ok">Al día. No tiene cuotas vencidas impagas.</div>';
      h += '</div>';
    } else {
      h += '<div class="bloque"><h3>Contrato</h3><div class="vacio">Sin contrato vigente.</div><div class="acciones"><button class="btn btn-primario btn-chico" data-accion="nuevo-contrato">+ Cargar contrato</button></div></div>';
    }
    h += '<div class="bloque"><h3>Mantenimiento <button class="btn btn-chico" data-tab-ir="mantenimiento">Ver</button></h3>';
    h += r.mantPend.length ? r.mantPend.map(itemMant).join('') : '<div class="vacio">Sin trabajos pendientes.</div>';
    h += '</div>';
    return h;
  }
  function avisoDias(d, verbo) { if (d === null || d === undefined) return ''; if (d < 0) return ' <span class="pill pill-deuda">vencido hace ' + (-d) + ' d</span>'; if (d <= 90) return ' <span class="pill ' + (d <= 30 ? 'pill-deuda' : 'pill-gris') + '">' + verbo + ' en ' + d + ' d</span>'; return ''; }
  function descDeuda(d) {
    var p = [];
    if (d.ALQUILER.meses) p.push(d.ALQUILER.meses + (d.ALQUILER.meses === 1 ? ' mes' : ' meses') + ' de alquiler (' + fmtMonto(d.ALQUILER.monto) + ')');
    if (d.EXPENSAS.meses) p.push(d.EXPENSAS.meses + (d.EXPENSAS.meses === 1 ? ' mes' : ' meses') + ' de expensas (' + fmtMonto(d.EXPENSAS.monto) + ')');
    return p.join(' y ');
  }

  function tabContrato(l, r) {
    var h = '';
    var c = r.contrato;
    if (c) {
      h += '<div class="bloque"><h3>Contrato vigente · ' + c.id_contrato + ' <span><button class="btn btn-chico" data-accion="editar-contrato" data-id="' + c.id_contrato + '">Editar</button> <button class="btn btn-chico" data-accion="cerrar-contrato" data-id="' + c.id_contrato + '">Finalizar / rescindir</button></span></h3><div class="datos">' +
        dato('Inquilino', esc(c.inquilino)) + dato('CUIT', esc(c.cuit)) + dato('Contacto', esc(c.contacto), true) +
        dato('Inicio', fmtFecha(c.fecha_inicio)) + dato('Fin', fmtFecha(c.fecha_fin) + avisoDias(r.diasVenc, 'vence')) +
        dato('Alquiler mensual', '<span class="destacado">' + fmtMonto(c.monto_alquiler) + '</span>') + dato('Expensas mensuales', fmtMonto(c.expensas_mensuales)) +
        dato('Índice de ajuste', esc(c.indice_ajuste) + (c.periodicidad_meses ? ' · cada ' + c.periodicidad_meses + ' meses' : '')) + dato('Próximo ajuste', c.proxima_fecha_ajuste ? fmtFecha(c.proxima_fecha_ajuste) + avisoDias(r.diasAjuste, 'ajusta') : '—') +
        dato('Depósito / garantía', fmtMonto(c.deposito)) + dato('Observaciones', esc(c.observaciones)) + '</div>' +
        '<p class="campo ayuda" style="margin:8px 0 0;font-size:.78rem;color:var(--texto-3)">Cuando toque el ajuste, editá el contrato: cargá el monto nuevo y la próxima fecha. Las cuotas futuras salen con el monto vigente al generarlas.</p></div>';
    } else {
      h += '<div class="bloque"><h3>Contrato vigente</h3><div class="vacio">Este local no tiene contrato vigente.</div>' +
        (l.estado === 'REFACCION' ? '<div class="aviso">El local está en refacción. Al cargar un contrato pasa a ALQUILADO.</div>' : '') +
        '<div class="acciones"><button class="btn btn-primario" data-accion="nuevo-contrato">+ Cargar contrato</button></div></div>';
    }
    var hist = D.contratos.filter(function (x) { return x.id_local === l.id_local && x.estado_contrato !== 'VIGENTE'; }).sort(function (a, b) { return b.fecha_inicio < a.fecha_inicio ? -1 : 1; });
    h += '<div class="bloque"><h3>Contratos anteriores</h3>';
    h += hist.length ? '<div class="tabla-wrap"><table class="tabla"><tr><th>Inquilino</th><th>Período</th><th class="num">Alquiler</th><th>Estado</th></tr>' +
      hist.map(function (c) { return '<tr><td>' + esc(c.inquilino) + '</td><td>' + fmtFecha(c.fecha_inicio) + ' → ' + fmtFecha(c.fecha_fin) + '</td><td class="num">' + fmtMonto(c.monto_alquiler) + '</td><td>' + c.estado_contrato + '</td></tr>'; }).join('') + '</table></div>'
      : '<div class="vacio">No hay contratos anteriores.</div>';
    h += '</div>';
    return h;
  }

  function tabPagos(l, r) {
    var cuotas = D.cuotas.filter(function (q) { return q.id_local === l.id_local; }).sort(function (a, b) { return a.periodo === b.periodo ? (a.concepto < b.concepto ? -1 : 1) : (a.periodo < b.periodo ? 1 : -1); });
    var h = '';
    if (r.totalDeuda > 0) h += '<div class="aviso">Debe <strong>' + fmtMonto(r.totalDeuda) + '</strong>: ' + descDeuda(r.deuda) + '.</div>';
    else if (r.contrato) h += '<div class="aviso aviso-ok">Al día.</div>';
    var abiertas = cuotas.filter(function (q) { return q.estado !== 'PAGADA'; });
    h += '<div class="acciones" style="margin:0 0 10px">' + (abiertas.length ? '<button class="btn btn-primario" data-accion="registrar-pago">+ Registrar pago</button>' : '') + '<button class="btn" data-accion="cuota-manual">+ Cargar cuota a mano</button></div>';
    h += '<div class="bloque"><h3>Cuotas</h3>';
    if (!cuotas.length) h += '<div class="vacio">Todavía no hay cuotas para esta unidad. Se crean al importar la planilla de cobranzas del mes, con “Generar cuotas del mes” (si tiene contrato) o a mano con el botón de arriba.</div>';
    else {
      h += '<div class="tabla-wrap"><table class="tabla"><tr><th>Período</th><th>Concepto</th><th class="num">Monto</th><th class="num">Saldo</th><th>Estado</th></tr>' + cuotas.map(function (q) {
        var saldo = REGLAS.saldoCuota(D, q); var vencida = q.estado !== 'PAGADA' && q.vencimiento < HOY;
        var pill = q.estado === 'PAGADA' ? 'pill-aldia' : vencida ? 'pill-deuda' : 'pill-gris';
        var txt = q.estado === 'PAGADA' ? 'Pagada' : vencida ? (q.estado === 'PARCIAL' ? 'Parcial · vencida' : 'Vencida') : (q.estado === 'PARCIAL' ? 'Parcial' : 'Vence ' + fmtFecha(q.vencimiento));
        var sinPagos = !D.pagos.some(function (p) { return p.id_cuota === q.id_cuota; });
        return '<tr' + (q.estado !== 'PAGADA' ? ' class="fila-click" data-accion="registrar-pago" data-cuota="' + q.id_cuota + '" title="Registrar pago de esta cuota"' : '') + '><td>' + fmtPeriodo(q.periodo) + '</td><td>' + q.concepto.charAt(0) + q.concepto.slice(1).toLowerCase() + '</td><td class="num">' + fmtMonto(q.monto) + '</td><td class="num">' + (saldo ? fmtMonto(saldo) : '—') + '</td><td><span class="pill ' + pill + '">' + txt + '</span>' +
          ' <button class="btn btn-chico" data-accion="corregir-cuota" data-cuota="' + q.id_cuota + '" title="Corregir el monto o el vencimiento">Corregir</button>' +
          (sinPagos ? ' <button class="btn btn-chico" data-accion="anular-cuota" data-cuota="' + q.id_cuota + '" title="Anular esta cuota (se generó por error). Solo se puede si no tiene pagos.">Anular</button>' : '') + '</td></tr>';
      }).join('') + '</table></div>';
    }
    h += '</div>';
    var pagos = D.pagos.filter(function (p) { return p.id_local === l.id_local; }).sort(function (a, b) { return a.fecha < b.fecha ? 1 : -1; });
    h += '<div class="bloque"><h3>Historial de pagos</h3>';
    h += pagos.length ? '<div class="tabla-wrap"><table class="tabla"><tr><th>Fecha</th><th>Cuota</th><th class="num">Monto</th><th>Medio</th><th></th></tr>' + pagos.map(function (p) {
      var q = D.cuotas.filter(function (x) { return x.id_cuota === p.id_cuota; })[0];
      return '<tr><td>' + fmtFecha(p.fecha) + '</td><td>' + (q ? q.concepto.toLowerCase() + ' ' + fmtPeriodo(q.periodo) : p.id_cuota) + (p.comprobante ? '<div class="mini">' + esc(p.comprobante) + '</div>' : '') + '</td><td class="num">' + fmtMonto(p.monto) + '</td><td>' + esc(p.medio) + '</td><td class="num"><button class="btn btn-chico" data-accion="anular-pago" data-pago="' + p.id_pago + '" title="Anular este pago (se cargó mal)">Anular</button></td></tr>';
    }).join('') + '</table></div>' : '<div class="vacio">Sin pagos registrados.</div>';
    h += '</div>';
    return h;
  }

  function itemMant(m) {
    return '<div class="item-mant"><div class="fila1"><span class="desc">' + esc(m.descripcion) + '</span><span><span class="pill pill-' + m.prioridad + '">' + m.prioridad + '</span> <span class="pill pill-gris">' + m.estado + '</span></span></div>' +
      '<div class="meta">' + esc(m.tipo_falla) + ' · reportada ' + fmtFecha(m.fecha_reporte) + (m.quien_intervino ? ' · ' + esc(m.quien_intervino) : '') + (m.fecha_resolucion ? ' · resuelta ' + fmtFecha(m.fecha_resolucion) : '') + (m.costo !== '' && m.costo !== undefined ? ' · ' + fmtMonto(m.costo) : '') + (m.id_local === 'COMUN' ? ' · Área común ' + nombrePlanta(m.planta) : '') + '</div>' +
      (m.observaciones ? '<div class="meta">' + esc(m.observaciones) + '</div>' : '') +
      '<div class="acciones" style="margin-top:4px"><button class="btn btn-chico" data-accion="editar-mant" data-id="' + m.id_mant + '">' + (m.estado === 'RESUELTO' ? 'Ver / editar' : 'Actualizar') + '</button></div></div>';
  }
  function tabMantenimiento(l, r) {
    var todas = D.mantenimiento.filter(function (m) { return m.id_local === l.id_local; });
    var pend = todas.filter(function (m) { return m.estado !== 'RESUELTO'; }).sort(function (a, b) { return REGLAS.PRIORIDADES.indexOf(a.prioridad) - REGLAS.PRIORIDADES.indexOf(b.prioridad); });
    var res = todas.filter(function (m) { return m.estado === 'RESUELTO'; }).sort(function (a, b) { return a.fecha_resolucion < b.fecha_resolucion ? 1 : -1; });
    var costo = res.reduce(function (s, m) { return s + REGLAS.num(m.costo); }, 0);
    var h = '<div class="acciones" style="margin:0 0 10px"><button class="btn btn-primario" data-accion="nueva-falla">+ Reportar falla</button></div>';
    h += '<div class="bloque"><h3>Pendientes (' + pend.length + ')</h3>' + (pend.length ? pend.map(itemMant).join('') : '<div class="vacio">Sin trabajos pendientes.</div>') + '</div>';
    h += '<div class="bloque"><h3>Resueltas (' + res.length + ') <span style="font-weight:400;text-transform:none">costo total ' + fmtMonto(costo) + '</span></h3>' + (res.length ? res.map(itemMant).join('') : '<div class="vacio">Sin historial.</div>') + '</div>';
    return h;
  }

  function tabHistorial(l) {
    var ids = { LOCALES: [l.id_local], CONTRATOS: D.contratos.filter(function (c) { return c.id_local === l.id_local; }).map(function (c) { return c.id_contrato; }),
      CUOTAS: D.cuotas.filter(function (q) { return q.id_local === l.id_local; }).map(function (q) { return q.id_cuota; }),
      PAGOS: D.pagos.filter(function (p) { return p.id_local === l.id_local; }).map(function (p) { return p.id_pago; }),
      MANTENIMIENTO: D.mantenimiento.filter(function (m) { return m.id_local === l.id_local; }).map(function (m) { return m.id_mant; }) };
    var items = D.historial.filter(function (h) { return ids[h.entidad] && ids[h.entidad].indexOf(h.id) >= 0; }).sort(function (a, b) { return a.fecha < b.fecha ? 1 : -1; });
    if (!items.length) return '<div class="vacio">Sin cambios registrados para este local.</div>';
    return '<ul class="hist" style="list-style:none;padding:0;margin:0">' + items.map(function (h) {
      var que = h.campo === '(alta)' ? 'Alta de ' + h.entidad.toLowerCase() + ' ' + h.id + ': ' + esc(h.valor_nuevo) : h.entidad + ' ' + h.id + ' · <strong>' + esc(h.campo) + '</strong>: ' + esc(h.valor_anterior || '—') + ' → ' + esc(h.valor_nuevo || '—');
      return '<li><div class="cuando">' + esc(h.fecha) + ' · ' + esc(h.usuario) + '</div>' + que + '</li>';
    }).join('') + '</ul>';
  }

  function enlazarAcciones(l, r) {
    var cuerpo = $('ficha-cuerpo');
    cuerpo.querySelectorAll('[data-tab-ir]').forEach(function (b) { b.onclick = function () { tabFicha = b.dataset.tabIr; renderFicha(); }; });
    var botones = Array.prototype.slice.call(cuerpo.querySelectorAll('[data-accion]')).concat(Array.prototype.slice.call($('ficha-acciones').querySelectorAll('[data-accion]')));
    botones.forEach(function (b) {
      b.onclick = function (ev) {
        ev.stopPropagation();
        var a = b.dataset.accion;
        if (a === 'ver-plano') { if (esMovil()) { $('ficha').hidden = true; $('ficha-fondo').hidden = true; setVista('mapa'); } enfocarLocal(l); return; }
        if (a === 'editar-local') formLocal(l, r);
        if (a === 'nuevo-contrato') formContrato(l, null);
        if (a === 'editar-contrato') formContrato(l, D.contratos.filter(function (c) { return c.id_contrato === b.dataset.id; })[0]);
        if (a === 'cerrar-contrato') formCerrarContrato(l, D.contratos.filter(function (c) { return c.id_contrato === b.dataset.id; })[0]);
        if (a === 'registrar-pago') formPago(l, b.dataset.cuota || '');
        if (a === 'anular-cuota') formAnularCuota(l, b.dataset.cuota);
        if (a === 'corregir-cuota') formCorregirCuota(l, b.dataset.cuota);
        if (a === 'cuota-manual') formCuotaManual(l);
        if (a === 'anular-pago') formAnularPago(l, b.dataset.pago);
        if (a === 'quitar-zona') formQuitarZona(l, b.dataset.zona);
        if (a === 'nueva-falla') formMant(l, null);
        if (a === 'editar-mant') formMant(l, D.mantenimiento.filter(function (m) { return m.id_mant === b.dataset.id; })[0]);
      };
    });
  }

  // ---------- modal genérico ----------
  function abrirModal(titulo, camposHtml, onSubmit, textoBoton, ancho) {
    $('modal-titulo').textContent = titulo;
    $('modal').classList.toggle('modal-ancho', !!ancho);
    var form = $('modal-form');
    form.innerHTML = camposHtml + '<div class="form-error" hidden><p class="error" id="modal-error"></p></div><div class="form-pie"><button type="button" class="btn" id="modal-cancelar">Cancelar</button><button type="submit" class="btn btn-primario">' + (textoBoton || 'Guardar') + '</button></div>';
    $('modal').hidden = false;
    $('modal-cancelar').onclick = cerrarModal;
    form.onsubmit = async function (ev) {
      ev.preventDefault();
      var btn = form.querySelector('button[type=submit]'); btn.disabled = true; btn.textContent = 'Guardando…';
      var fd = {}; Array.prototype.forEach.call(form.elements, function (el) { if (el.name) fd[el.name] = el.type === 'checkbox' ? el.checked : el.value; });
      try {
        var resp = await onSubmit(fd);
        if (resp && resp.sinCerrar) { btn.disabled = false; btn.textContent = textoBoton || 'Guardar'; return; }
        if (resp && resp.datos) setDatos(resp.datos);
        cerrarModal(); renderTodo(); marcarSync();
        if (resp && resp.repetida) actualizarDatos(false);
        toast(resp && resp.mensaje ? resp.mensaje : 'Guardado.');
        if (resp && resp.avisos && resp.avisos.length) mostrarAvisos(resp.mensaje, resp.avisos);
        if (resp && resp.despues) resp.despues(resp);
      } catch (e) {
        $('modal-error').textContent = e.message; $('modal-error').parentNode.hidden = false;
        btn.disabled = false; btn.textContent = textoBoton || 'Guardar';
      }
    };
    var primero = form.querySelector('input:not([type=hidden]):not(:disabled), select:not(:disabled), textarea'); if (primero) primero.focus();
  }
  function cerrarModal() { $('modal').hidden = true; $('modal-form').innerHTML = ''; }
  function campo(label, inner, ancho, ayuda) { return '<div class="campo' + (ancho ? ' ancho' : '') + '"><label>' + label + '</label>' + inner + (ayuda ? '<div class="ayuda">' + ayuda + '</div>' : '') + '</div>'; }
  function inp(name, val, attrs) { return '<input name="' + name + '" value="' + esc(val === undefined || val === null ? '' : val) + '" ' + (attrs || '') + '>'; }
  function sel(name, lista, val, vacio, attrs) { return '<select name="' + name + '" ' + (attrs || '') + '>' + opciones(lista, val, vacio) + '</select>'; }

  // ---------- formularios ----------
  // Los importes y los m² llevan step="any": con step="1" el navegador no deja guardar un saldo con centavos.
  function centavos(n) { return Math.round(n * 100) / 100; }
  function formLocal(l, r) {
    var vig = !!r.contrato;
    // POKAYOKE: solo se ofrecen los estados que son válidos en esta situación
    var NOM = { LIBRE: 'LIBRE', ALQUILADO: 'ALQUILADO', REFACCION: 'EN REFACCIÓN', JUDICIAL: 'EN GESTIÓN JUDICIAL' };
    var estados = REGLAS.ESTADOS_LOCAL.map(function (e) {
      var dis = (e === 'LIBRE' && vig) || (e === 'ALQUILADO' && !vig);
      return '<option value="' + e + '"' + (l.estado === e ? ' selected' : '') + (dis ? ' disabled' : '') + '>' + NOM[e] + (dis ? (e === 'LIBRE' ? ' (tiene contrato vigente)' : ' (cargá el contrato primero)') : '') + '</option>';
    }).join('');
    abrirModal('Editar ' + l.nombre,
      campo('Estado', '<select name="estado">' + estados + '</select>', true, vig ? 'Para dejarlo LIBRE primero finalizá el contrato desde la pestaña Contrato. JUDICIAL se puede marcar con el contrato vigente.' : 'ALQUILADO se activa solo al cargar un contrato.') +
      campo('Nombre', inp('nombre', l.nombre, 'required')) + campo('Categoría', sel('categoria', D.listas.categorias || [], l.categoria, '— sin categoría —')) +
      campo('Superficie (m²)', inp('m2', l.m2, 'type="number" min="0" step="any"'), false, 'Vacío o 0 si no se conoce.') +
      campo('Rubro', sel('rubro', D.listas.rubros, l.rubro, '— sin rubro —')) + campo('Sector', sel('sector', D.listas.sectores, l.sector, '— sin sector —')) +
      '<label class="campo ancho check"><input type="checkbox" name="activo"' + (l.activo !== false ? ' checked' : '') + '> Se alquila <span class="ayuda">Destildalo para espacios de uso interno (no cuentan en la ocupación ni en la deuda).</span></label>' +
      campo('Observaciones', '<textarea name="observaciones">' + esc(l.observaciones) + '</textarea>', true),
      function (fd) { fd.id_local = l.id_local; return API.guardarLocal(fd); });
  }

  function formContrato(l, c) {
    var esNuevo = !c; c = c || { estado_contrato: 'VIGENTE', fecha_inicio: HOY, indice_ajuste: 'IPC', periodicidad_meses: 3 };
    abrirModal(esNuevo ? 'Nuevo contrato · ' + l.nombre : 'Editar contrato ' + c.id_contrato,
      campo('Inquilino (razón social)', inp('inquilino', c.inquilino, 'required'), true) +
      campo('CUIT', inp('cuit', c.cuit, 'placeholder="30-12345678-9"')) + campo('Contacto', inp('contacto', c.contacto, 'placeholder="Nombre · teléfono"')) +
      campo('Fecha de inicio', inp('fecha_inicio', c.fecha_inicio, 'type="date" required')) + campo('Fecha de fin', inp('fecha_fin', c.fecha_fin, 'type="date" required')) +
      campo('Alquiler mensual ($)', inp('monto_alquiler', c.monto_alquiler, 'type="number" min="1" step="any" required')) + campo('Expensas mensuales ($)', inp('expensas_mensuales', c.expensas_mensuales || 0, 'type="number" min="0" step="any"')) +
      campo('Índice de ajuste', sel('indice_ajuste', D.listas.indices_ajuste, c.indice_ajuste)) + campo('Cada cuántos meses', sel('periodicidad_meses', [1, 2, 3, 4, 6, 12], String(c.periodicidad_meses))) +
      campo('Próximo ajuste', inp('proxima_fecha_ajuste', c.proxima_fecha_ajuste, 'type="date"'), false, 'La app avisa 30 días antes.') + campo('Depósito / garantía ($)', inp('deposito', c.deposito || 0, 'type="number" min="0" step="any"')) +
      campo('Observaciones', '<textarea name="observaciones">' + esc(c.observaciones) + '</textarea>', true) +
      (esNuevo ? '<div class="confirm aviso aviso-ok">Al guardar, el local pasa a <strong>ALQUILADO</strong> automáticamente.</div>' : ''),
      function (fd) { fd.id_local = l.id_local; if (!esNuevo) fd.id_contrato = c.id_contrato; return API.guardarContrato(fd); });
  }

  function formCerrarContrato(l, c) {
    var r = resumenLocal(l);
    abrirModal('Finalizar contrato · ' + c.inquilino,
      campo('Motivo', sel('estado_contrato', ['FINALIZADO', 'RESCINDIDO'], 'FINALIZADO'), true, 'FINALIZADO: llegó a término. RESCINDIDO: se cortó antes.') +
      // Los contratos de la carga inicial no tienen fecha de inicio y el sistema la exige: se pide acá.
      (c.fecha_inicio ? '' : campo('Fecha de inicio', inp('fecha_inicio', '', 'type="date" required'), true, 'Este contrato no la tiene cargada. Hace falta para poder finalizarlo.')) +
      campo('Fecha de fin efectiva', inp('fecha_fin', !c.fecha_fin || HOY < c.fecha_fin ? HOY : c.fecha_fin, 'type="date" required'), true) +
      (r.totalDeuda > 0 ? '<div class="confirm aviso">Atención: este local debe <strong>' + fmtMonto(r.totalDeuda) + '</strong>. Las cuotas impagas siguen registradas después de cerrar el contrato.</div>' : '') +
      '<div class="confirm aviso aviso-ok">El local pasa a <strong>LIBRE</strong>. Esta acción queda registrada en el historial.</div>',
      function (fd) { fd.id_local = l.id_local; fd.id_contrato = c.id_contrato; return API.guardarContrato(fd); }, 'Confirmar cierre');
  }

  function formPago(l, idCuotaPre) {
    var abiertas = D.cuotas.filter(function (q) { return q.id_local === l.id_local && q.estado !== 'PAGADA'; }).sort(function (a, b) { return a.periodo < b.periodo ? -1 : 1; });
    if (!abiertas.length) { toast('No hay cuotas pendientes en este local.'); return; }
    var opts = abiertas.map(function (q) { return '<option value="' + q.id_cuota + '" data-saldo="' + centavos(REGLAS.saldoCuota(D, q)) + '"' + (q.id_cuota === idCuotaPre ? ' selected' : '') + '>' + q.concepto + ' ' + fmtPeriodo(q.periodo) + ' · saldo ' + fmtMonto(REGLAS.saldoCuota(D, q)) + (q.vencimiento < HOY ? ' · VENCIDA' : '') + '</option>'; }).join('');
    abrirModal('Registrar pago · ' + l.nombre,
      campo('Cuota', '<select name="id_cuota" id="sel-cuota">' + opts + '</select>', true, 'Solo se muestran cuotas pendientes o con saldo.') +
      campo('Monto ($)', inp('monto', '', 'type="number" min="0.01" step="any" required id="inp-monto"'), false, 'Precargado con el saldo. Bajalo si es un pago parcial.') +
      campo('Fecha de pago', inp('fecha', HOY, 'type="date" required')) +
      campo('Medio', sel('medio', D.listas.medios_pago, D.listas.medios_pago[0])) + campo('Comprobante / referencia', inp('comprobante', '')) +
      campo('Observaciones', inp('observaciones', ''), true),
      function (fd) { return API.registrarPago(fd); }, 'Registrar pago');
    var s = $('sel-cuota'), m = $('inp-monto');
    var sync = function () { var o = s.options[s.selectedIndex]; m.value = o.dataset.saldo; m.max = o.dataset.saldo; };
    s.onchange = sync; sync();
  }

  function formAnularCuota(l, idCuota) {
    var q = D.cuotas.filter(function (x) { return x.id_cuota === idCuota; })[0]; if (!q) return;
    abrirModal('Anular cuota · ' + l.nombre,
      '<div class="confirm aviso">Se va a anular la cuota de <strong>' + q.concepto.toLowerCase() + ' ' + fmtPeriodo(q.periodo) + '</strong> por <strong>' + fmtMonto(q.monto) + '</strong>. Solo corresponde si se generó por error (por ejemplo, un mes anterior al inicio del contrato). Queda registrado en el historial.</div>' +
      campo('Motivo', inp('motivo', '', 'required placeholder="Ej.: el contrato arrancó en junio"'), true),
      function (fd) { fd.id_cuota = idCuota; return API.anularCuota(fd); }, 'Anular cuota');
  }

  function formMant(l, m) {
    var esNueva = !m; m = m || { prioridad: 'MEDIA', estado: 'PENDIENTE', fecha_reporte: HOY, tipo_falla: D.listas.tipos_falla[0] };
    abrirModal(esNueva ? 'Reportar falla · ' + l.nombre : 'Falla ' + m.id_mant + ' · ' + l.nombre,
      campo('Tipo de falla', sel('tipo_falla', D.listas.tipos_falla, m.tipo_falla)) + campo('Prioridad', sel('prioridad', REGLAS.PRIORIDADES, m.prioridad)) +
      campo('Descripción', '<textarea name="descripcion" required>' + esc(m.descripcion) + '</textarea>', true) +
      campo('Fecha de reporte', inp('fecha_reporte', m.fecha_reporte, 'type="date" required')) + campo('Estado', sel('estado', REGLAS.ESTADOS_MANT, m.estado, undefined, 'id="sel-estado-mant"')) +
      campo('Quién intervino', sel('quien_intervino', D.listas.intervinientes, m.quien_intervino, '— todavía nadie —', 'id="sel-quien"'), false, 'Obligatorio para marcarla RESUELTA.') + campo('Costo ($)', inp('costo', m.costo, 'type="number" min="0" step="any"'), false, 'Dejar vacío si no aplica.') +
      campo('Observaciones', '<textarea name="observaciones">' + esc(m.observaciones) + '</textarea>', true),
      function (fd) { fd.id_local = l.id_local; if (!esNueva) fd.id_mant = m.id_mant; return API.guardarMantenimiento(fd); });
    var se = $('sel-estado-mant'), sq = $('sel-quien');
    var sync = function () { sq.required = se.value === 'RESUELTO'; };
    se.onchange = sync; sync();
  }

  function formCuotas() {
    var per = periodoActual();
    var pers = []; var d = new Date(HOY + 'T00:00:00');
    for (var i = -2; i <= 2; i++) { var x = new Date(d.getFullYear(), d.getMonth() + i, 1); pers.push(x.getFullYear() + '-' + (x.getMonth() + 1 < 10 ? '0' : '') + (x.getMonth() + 1)); }
    var vig = D.contratos.filter(function (c) { return c.estado_contrato === 'VIGENTE'; }).length;
    abrirModal('Generar cuotas del mes',
      campo('Período', '<select name="periodo">' + pers.map(function (p) { return '<option value="' + p + '"' + (p === per ? ' selected' : '') + '>' + fmtPeriodo(p) + '</option>'; }).join('') + '</select>', true) +
      '<div class="confirm aviso aviso-ok">Crea las cuotas de <strong>alquiler y expensas</strong> para los <strong>' + vig + '</strong> contratos vigentes, con el monto del contrato y vencimiento el día 10. Si alguna ya existe no se duplica.</div>' +
      '<div class="confirm aviso">Si el mes lo vas a cargar con la <strong>planilla de cobranzas</strong>, no hace falta: la importación crea las cuotas con el total facturado real.</div>',
      function (fd) { return API.generarCuotas(fd); }, 'Generar');
  }

  // ---------- alertas ----------
  function renderAlertas() {
    var a = calcularAlertas();
    var h = '';
    function fila(x, urgente, derecha, sub) { return '<div class="alerta' + (urgente ? ' urgente' : '') + '" data-id="' + x.l.id_local + '" data-tab="' + (sub === 'pagos' ? 'pagos' : 'contrato') + '"><div><div class="t">' + esc(x.l.nombre) + ' · ' + esc(x.r.contrato ? x.r.contrato.inquilino : '') + '</div><div class="s">' + nombrePlanta(x.l.planta) + '</div></div><div class="d">' + derecha + '</div></div>'; }
    h += '<div class="alerta-grupo"><h3>Contratos por vencer (' + a.vencimientos.length + ')</h3>' + (a.vencimientos.length ? a.vencimientos.map(function (x) { return fila(x, x.dias <= 30, x.dias < 0 ? 'vencido' : x.dias + ' días<br><span style="font-weight:400;font-size:.78rem">' + fmtFecha(x.r.contrato.fecha_fin) + '</span>'); }).join('') : '<div class="vacio">Ninguno en los próximos ' + Math.max.apply(null, CONFIG.ALERTA_VENCIMIENTO) + ' días.</div>') + '</div>';
    h += '<div class="alerta-grupo"><h3>Ajustes próximos (' + a.ajustes.length + ')</h3>' + (a.ajustes.length ? a.ajustes.map(function (x) { return fila(x, x.dias <= 7, (x.dias < 0 ? 'atrasado ' + (-x.dias) : x.dias) + ' días<br><span style="font-weight:400;font-size:.78rem">' + esc(x.r.contrato.indice_ajuste) + ' · ' + fmtFecha(x.r.contrato.proxima_fecha_ajuste) + '</span>'); }).join('') : '<div class="vacio">Ninguno en los próximos ' + CONFIG.ALERTA_AJUSTE + ' días.</div>') + '</div>';
    h += '<div class="alerta-grupo"><h3>En mora (' + a.mora.length + ')</h3>' + (a.mora.length ? a.mora.map(function (x) { return fila(x, x.r.deuda.ALQUILER.meses >= 2, fmtMonto(x.r.totalDeuda) + '<br><span style="font-weight:400;font-size:.78rem">' + descDeuda(x.r.deuda) + '</span>', 'pagos'); }).join('') : '<div class="vacio">Nadie debe.</div>') + '</div>';
    h += '<div class="alerta-grupo"><h3>Fallas de prioridad ALTA (' + a.fallas.length + ')</h3>' + (a.fallas.length ? a.fallas.map(function (m) { var l = D.locales.filter(function (x) { return x.id_local === m.id_local; })[0]; return '<div class="alerta urgente" data-id="' + (l ? l.id_local : '') + '" data-tab="mantenimiento"><div><div class="t">' + esc(l ? l.nombre : 'Área común') + ' · ' + esc(m.tipo_falla) + '</div><div class="s">' + esc(m.descripcion) + '</div></div><div class="d">' + esc(m.estado) + '</div></div>'; }).join('') : '<div class="vacio">Ninguna.</div>') + '</div>';
    $('alertas-cuerpo').innerHTML = h;
    $('alertas-cuerpo').querySelectorAll('.alerta[data-id]').forEach(function (el) { el.onclick = function () { if (el.dataset.id) { $('panel-alertas').hidden = true; abrirFicha(el.dataset.id, el.dataset.tab); } }; });
  }

  // ---------- ayuda ----------
  function mostrarAyuda() {
    abrirModal('Cómo se usa',
      '<div class="ayuda-texto ancho campo">' +
      '<h3>El plano</h3><p>Cada local aparece dibujado sobre el plano. El color dice cómo está: <strong>gris</strong> libre, <strong>teal</strong> alquilado y al día, <strong>naranja</strong> alquilado con deuda, <strong>azul rayado</strong> en refacción, <strong>violeta rayado</strong> en gestión judicial, <strong>gris claro</strong> no se alquila. El 🔧 marca una falla sin resolver. Las zonas <strong>punteadas</strong> son espacios del plano que todavía no tienen unidad: tocalas para darlas de alta o asignarlas.</p>' +
      '<p>Las góndolas, oficinas de planta alta y el predio norte no están en el plano: aparecen en la lista.</p>' +
      '<h3>La ficha</h3><p>Tocá un local (en el plano o en la lista). Arriba están los botones de lo más frecuente; abajo, las pestañas Resumen, Contrato, Pagos, Fallas e Historial.</p>' +
      '<h3>Cobranzas del mes</h3><p>En <strong>Cobranzas</strong> ves el mes completo: cuánto se facturó, cuánto se cobró y quién tiene saldo. Tocá una fila para registrar el pago.</p>' +
      '<p><strong>Importar la planilla de cobranzas</strong>: subí el Excel de administración (el de una hoja por mes, con NUMERO LOCAL, SUBCONCESIONARIO, TOTAL, TRANSFERENCIA, EFECTIVO, CHEQUE…). La app propone a qué unidad va cada fila; las que no puede adivinar te las pregunta, y se acuerda de tu respuesta para el mes siguiente. Si importás el mismo archivo dos veces no se duplica nada.</p>' +
      '<h3>Cargar datos</h3><ul><li><strong>Unidad nueva</strong>: botón ＋ Cargar, o tocando una zona punteada del plano.</li><li><strong>Contrato</strong>: desde la ficha. Al cargarlo, la unidad pasa a ALQUILADO sola; al finalizarlo, a LIBRE.</li><li><strong>Cuota a mano</strong>: ficha → Pagos. Para corregir un monto, botón Corregir en la cuota.</li><li><strong>Pago cargado mal</strong>: ficha → Pagos → Anular (queda en el historial con el motivo).</li><li><strong>Listas</strong> (rubros, medios de pago, quién interviene en fallas…): ＋ Cargar → Listas.</li></ul>' +
      '<h3>Qué calcula la app sola</h3><ul><li>La <strong>deuda</strong>: cuotas vencidas sin pagar.</li><li>El estado <strong>ALQUILADO</strong>: lo pone el contrato.</li><li>Las <strong>alertas</strong>: contratos que vencen en 30/60/90 días, ajustes próximos, mora y fallas de prioridad ALTA.</li></ul>' +
      '<h3>Dónde quedan los datos</h3><p>En la base de la plataforma INGECO, con una copia en la planilla de Google "Locales Terminal - Datos" (☰ → Abrir la planilla) que se actualiza cada 5 minutos. Todo cambio queda en el Historial con el nombre de quien lo hizo.</p>' +
      '</div>', function () { return Promise.resolve({ mensaje: '' }); }, 'Cerrar');
    $('modal-cancelar').hidden = true;
  }
  function mostrarAvisos(titulo, avisos) {
    abrirModal('Para revisar',
      '<div class="campo ancho"><p>' + esc(titulo) + '</p><ul class="lista-avisos">' + avisos.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join('') + '</ul></div>',
      function () { return Promise.resolve({ mensaje: '' }); }, 'Entendido');
    $('modal-cancelar').hidden = true;
  }

  // ---------- diagnóstico del esquema (viene del backend) ----------
  function mostrarDiagnostico(diag) {
    var b = $('banner-diagnostico');
    if (!diag || !diag.length) { b.hidden = true; return; }
    b.innerHTML = '<strong>Atención: la planilla no coincide con lo que la app espera.</strong> Algunos datos pueden faltar o verse mal.<ul>' + diag.map(function (d) { return '<li>' + esc(d) + '</li>'; }).join('') + '</ul>';
    b.hidden = false;
  }

  // ---------- vistas ----------
  // mapa / lista (celular: una por vez; escritorio: las dos juntas), cobranzas, alertas (panel), mas (menú de carga)
  function setVista(v) {
    if (v === 'alertas') { renderAlertas(); $('ficha').hidden = true; $('panel-alertas').hidden = false; $('ficha-fondo').hidden = false; marcarNav('alertas'); return; }
    if (v === 'mas') { menuCargar(); return; }
    vistaActual = v;
    $('panel-alertas').hidden = true; if ($('ficha').hidden) $('ficha-fondo').hidden = true;
    var cob = v === 'cobranzas';
    $('vista-cobranzas').hidden = !cob; $('vista-principal').hidden = cob;
    if (cob) renderCobranzas();
    else {
      vistaMovil = v;
      $('layout').setAttribute('data-vista', v);
      if (v === 'mapa' && vistaBase) { setViewBox(cajaSector(sectorActual)); }
    }
    marcarNav(v);
    window.scrollTo({ top: 0 });
  }
  function marcarNav(v) {
    $('nav-movil').querySelectorAll('button').forEach(function (b) { b.classList.toggle('activa', b.dataset.vista === v); });
    $('pestanas').querySelectorAll('button').forEach(function (b) { b.classList.toggle('activa', b.dataset.vista === v || (v === 'lista' && b.dataset.vista === 'mapa')); });
  }
  function menuBotones(items) {
    return '<div class="menu-mas">' + items.map(function (it) {
      return it.href ? '<a class="btn" href="' + esc(it.href) + '" target="_blank" rel="noopener"><span class="nav-ico">' + it.ico + '</span><span><strong>' + esc(it.t) + '</strong>' + (it.d ? '<small>' + esc(it.d) + '</small>' : '') + '</span></a>'
        : '<button type="button" class="btn" data-item="' + it.id + '"><span class="nav-ico">' + it.ico + '</span><span><strong>' + esc(it.t) + '</strong>' + (it.d ? '<small>' + esc(it.d) + '</small>' : '') + '</span></button>';
    }).join('') + '</div>';
  }
  function abrirMenu(titulo, items) {
    abrirModal(titulo, menuBotones(items), function () { return Promise.resolve({ mensaje: '' }); }, 'Cerrar');
    $('modal-form').querySelector('button[type=submit]').hidden = true; $('modal-cancelar').textContent = 'Cerrar';
    items.forEach(function (it) { var b = $('modal-form').querySelector('[data-item="' + it.id + '"]'); if (b) b.onclick = function () { cerrarModal(); it.fn(); }; });
  }
  function menuCargar() {
    abrirMenu('Cargar datos', [
      { id: 'imp', ico: '📥', t: 'Importar planilla de cobranzas', d: 'El Excel mensual de administración: crea cuotas y pagos', fn: function () { if (vistaActual !== 'cobranzas') setVista('cobranzas'); formImportar(); } },
      { id: 'uni', ico: '🏬', t: 'Unidad nueva', d: 'Local, boletería, góndola, oficina…', fn: function () { formNuevaUnidad(null); } },
      { id: 'cuo', ico: '🧾', t: 'Generar cuotas del mes', d: 'Con el monto de cada contrato vigente', fn: formCuotas },
      { id: 'lis', ico: '📋', t: 'Listas de opciones', d: 'Rubros, medios de pago, tipos de falla, quién interviene', fn: formListas }
    ]);
  }
  function menuMas() {
    var items = [
      { id: 'act', ico: '↻', t: 'Actualizar', d: 'Volver a leer los datos', fn: function () { actualizarDatos(true); } },
      { id: 'ayu', ico: '?', t: 'Cómo se usa', fn: mostrarAyuda }
    ];
    if (planillaUrl) items.push({ id: 'pla', ico: '📗', t: 'Abrir la planilla de Google', d: 'Copia de los datos (se actualiza cada 5 minutos)', href: planillaUrl });
    if (esMovil()) items.unshift({ id: 'car', ico: '＋', t: 'Cargar datos', d: 'Unidad nueva, cobranzas, listas', fn: menuCargar });
    if (!window.INGECO_SESION) items.push({ id: 'sal', ico: '⏏', t: 'Salir', d: 'Olvidar el PIN en este equipo', fn: function () { API.salir(); try { localStorage.removeItem(CLAVE_CACHE); } catch (e) { } mostrarPin(''); } });
    abrirMenu('Más opciones', items);
  }

  // ---------- COBRANZAS DEL MES ----------
  function sumarMes(per, n) { var p = per.split('-').map(Number); var d = new Date(p[0], p[1] - 1 + n, 1); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2); }
  function nombreMes(per) { var m = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre']; var p = per.split('-'); return m[parseInt(p[1], 10) - 1] + ' ' + p[0]; }
  function ultimoPeriodoConCuotas() { var max = ''; D.cuotas.forEach(function (q) { if (q.periodo > max) max = q.periodo; }); return max || periodoActual(); }
  function renderCobranzas() {
    if (!D) return;
    if (!cobPeriodo) cobPeriodo = D.cuotas.some(function (q) { return q.periodo === periodoActual(); }) ? periodoActual() : ultimoPeriodoConCuotas();
    $('cob-mes-nombre').textContent = nombreMes(cobPeriodo);
    var cuotas = D.cuotas.filter(function (q) { return q.periodo === cobPeriodo; });
    var fact = 0, cob = 0, conSaldo = 0, pagadas = 0;
    var filas = cuotas.map(function (q) {
      var saldo = REGLAS.saldoCuota(D, q), cobrado = REGLAS.num(q.monto) - saldo;
      fact += REGLAS.num(q.monto); cob += cobrado; if (saldo > 0.01) conSaldo++; else pagadas++;
      var l = D.locales.filter(function (x) { return x.id_local === q.id_local; })[0];
      var vig = REGLAS.contratoVigente(D, q.id_local);
      return { q: q, l: l, saldo: saldo, cobrado: cobrado, quien: vig ? vig.inquilino : '' };
    });
    var pct = fact ? Math.round(cob / fact * 100) : 0;
    $('cob-resumen').innerHTML = cuotas.length ?
      '<div class="cob-kpi"><div class="kpi-label">Facturado</div><div class="kpi-valor">' + fmtMonto(fact) + '</div><div class="kpi-sub">' + cuotas.length + ' cuotas</div></div>' +
      '<div class="cob-kpi ok"><div class="kpi-label">Cobrado</div><div class="kpi-valor">' + fmtMonto(cob) + '</div><div class="barra"><i style="width:' + pct + '%"></i></div><div class="kpi-sub">' + pct + '% · ' + pagadas + ' pagadas</div></div>' +
      '<div class="cob-kpi deuda"><div class="kpi-label">Falta cobrar</div><div class="kpi-valor">' + fmtMonto(fact - cob) + '</div><div class="kpi-sub">' + conSaldo + ' con saldo</div></div>'
      : '<div class="cob-vacio"><strong>' + nombreMes(cobPeriodo) + ' todavía no tiene cuotas.</strong><br>Importá la planilla de cobranzas de este mes (lo recomendado: toma el total facturado real) o generá las cuotas con el monto de cada contrato.</div>';
    var defs = [['saldo', 'Con saldo', conSaldo], ['pagadas', 'Pagadas', pagadas], ['todas', 'Todas', cuotas.length]];
    $('cob-filtros').innerHTML = cuotas.length ? defs.map(function (d) { return '<button class="chip' + (cobFiltro === d[0] ? ' activo' : '') + '" data-f="' + d[0] + '">' + d[1] + '<span class="n">' + d[2] + '</span></button>'; }).join('') : '';
    $('cob-filtros').querySelectorAll('.chip').forEach(function (b) { b.onclick = function () { cobFiltro = b.dataset.f; renderCobranzas(); }; });
    $('cob-buscador').hidden = !cuotas.length;
    var t = cobTexto.toLowerCase();
    var vis = filas.filter(function (x) {
      if (cobFiltro === 'saldo' && x.saldo <= 0.01) return false;
      if (cobFiltro === 'pagadas' && x.saldo > 0.01) return false;
      if (t && [x.q.id_local, x.l ? x.l.nombre : '', x.quien].join(' ').toLowerCase().indexOf(t) < 0) return false;
      return true;
    }).sort(function (a, b) { return (b.saldo > 0.01) - (a.saldo > 0.01) || b.saldo - a.saldo || String(a.q.id_local).localeCompare(b.q.id_local); });
    $('cob-lista').innerHTML = !cuotas.length ? '' : !vis.length ? '<div class="lista-vacia">Ninguna cuota con este filtro.</div>' : vis.map(function (x) {
      var vencida = x.saldo > 0.01 && x.q.vencimiento < HOY;
      var estado = x.saldo <= 0.01 ? '<span class="pill pill-aldia">Pagada</span>' : (x.cobrado > 0 ? '<span class="pill ' + (vencida ? 'pill-deuda' : 'pill-gris') + '">Parcial</span>' : '<span class="pill ' + (vencida ? 'pill-deuda' : 'pill-gris') + '">' + (vencida ? 'Vencida' : 'Vence ' + fmtFecha(x.q.vencimiento)) + '</span>');
      return '<button type="button" class="cob-fila" data-id="' + esc(x.q.id_local) + '" data-cuota="' + esc(x.q.id_cuota) + '">' +
        '<span class="cob-quien"><strong>' + esc(x.l ? x.l.nombre : x.q.id_local) + '</strong><small>' + esc(x.quien || (x.l && x.l.rubro) || x.q.id_local) + (x.q.concepto === 'EXPENSAS' ? ' · expensas' : '') + '</small></span>' +
        '<span class="cob-montos"><span>' + fmtMonto(x.q.monto) + '</span>' + (x.saldo > 0.01 ? '<small>saldo ' + fmtMonto(x.saldo) + '</small>' : '<small>&nbsp;</small>') + '</span>' + estado + '</button>';
    }).join('');
    $('cob-lista').querySelectorAll('.cob-fila').forEach(function (b) {
      b.onclick = function () {
        var l = D.locales.filter(function (x) { return x.id_local === b.dataset.id; })[0]; if (!l) return;
        var q = D.cuotas.filter(function (x) { return x.id_cuota === b.dataset.cuota; })[0];
        if (q && q.estado !== 'PAGADA') formPago(l, q.id_cuota); else abrirFicha(l.id_local, 'pagos');
      };
    });
  }

  // ---------- IMPORTAR LA PLANILLA DE COBRANZAS ----------
  var XLSX_URL = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
  function cargarLectorExcel() {
    if (window.XLSX) return Promise.resolve(window.XLSX);
    return new Promise(function (ok, mal) {
      var s = document.createElement('script'); s.src = XLSX_URL;
      s.onload = function () { window.XLSX ? ok(window.XLSX) : mal(new Error('No se pudo cargar el lector de Excel.')); };
      s.onerror = function () { mal(new Error('No se pudo cargar el lector de Excel. Revisá la conexión.')); };
      document.head.appendChild(s);
    });
  }
  var imp = null;   // { libro, hojas: [{nombre, aoa}], hoja, periodo, filas }
  function formImportar() {
    imp = null;
    abrirModal('Importar planilla de cobranzas',
      '<div class="campo ancho"><label>Archivo de Excel (.xlsx)</label><input type="file" id="imp-archivo" accept=".xlsx,.xls" required><div class="ayuda">La planilla de cobranzas de administración: una hoja por mes, con NUMERO LOCAL, SUBCONCESIONARIO, TOTAL, TRANSFERENCIA, EFECTIVO, CHEQUE, RETENCIONES.</div></div>' +
      '<div id="imp-paso2" class="campo ancho"></div>',
      function () { return enviarImportacion(); }, 'Importar', true);
    var btn = $('modal-form').querySelector('button[type=submit]'); btn.disabled = true;
    $('imp-archivo').onchange = async function () {
      var f = this.files && this.files[0]; if (!f) return;
      $('imp-paso2').innerHTML = '<div class="cargando"><span class="spinner"></span>Leyendo ' + esc(f.name) + '…</div>';
      try {
        var X = await cargarLectorExcel();
        var buf = await f.arrayBuffer();
        var libro = X.read(buf, { type: 'array', cellDates: true });
        var hojas = libro.SheetNames.map(function (n) {
          var ws = libro.Sheets[n];
          var aoa = IMPORTAR.rellenarCombinadas(X.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null }), ws['!merges']);
          return { nombre: n, aoa: aoa, lectura: IMPORTAR.leerHoja(aoa) };
        }).filter(function (h) { return h.lectura.ok; });
        if (!hojas.length) { var una = IMPORTAR.leerHoja(X.utils.sheet_to_json(libro.Sheets[libro.SheetNames[0]], { header: 1, raw: true, defval: null })); throw new Error(una.error || 'Ninguna hoja tiene el formato de la planilla de cobranzas.'); }
        imp = { hojas: hojas, archivo: f.name };
        // por defecto, la última hoja (el mes más reciente)
        elegirHoja(hojas.length - 1);
      } catch (e) {
        $('imp-paso2').innerHTML = '<p class="error">' + esc(e.message) + '</p>';
      }
    };
  }
  function periodoDeHoja(nombre) {
    var mes = IMPORTAR.mesDeHoja(nombre);
    var anio = (String(nombre).match(/20\d\d/) || [])[0];
    if (!mes) return periodoActual();
    if (!anio) { var hoy = periodoActual().split('-').map(Number); anio = mes > hoy[1] ? hoy[0] - 1 : hoy[0]; }
    return anio + '-' + ('0' + mes).slice(-2);
  }
  function opcionesUnidad(sel) {
    var cats = {};
    D.locales.slice().sort(function (a, b) { return String(a.nombre).localeCompare(String(b.nombre), 'es', { numeric: true }); }).forEach(function (l) {
      var c = l.categoria || 'Otro'; (cats[c] = cats[c] || []).push(l);
    });
    return '<option value="">— elegir unidad —</option><option value="-"' + (sel === '-' ? ' selected' : '') + '>No importar esta fila</option>' +
      Object.keys(cats).map(function (c) {
        return '<optgroup label="' + esc(c) + '">' + cats[c].map(function (l) {
          var vig = REGLAS.contratoVigente(D, l.id_local);
          return '<option value="' + esc(l.id_local) + '"' + (l.id_local === sel ? ' selected' : '') + '>' + esc(l.nombre) + (vig ? ' · ' + esc(vig.inquilino) : '') + '</option>';
        }).join('') + '</optgroup>';
      }).join('');
  }
  function elegirHoja(i) {
    var h = imp.hojas[i];
    imp.hoja = h.nombre; imp.periodo = periodoDeHoja(h.nombre);
    imp.filas = IMPORTAR.proponer(h.lectura.filas, D);
    var pers = []; for (var k = -14; k <= 1; k++) pers.push(sumarMes(periodoActual(), k));
    if (pers.indexOf(imp.periodo) < 0) pers.unshift(imp.periodo);
    $('imp-paso2').innerHTML =
      '<div class="imp-elegir">' +
      (imp.hojas.length > 1 ? '<div class="campo"><label>Hoja</label><select id="imp-hoja">' + imp.hojas.map(function (x, j) { return '<option value="' + j + '"' + (j === i ? ' selected' : '') + '>' + esc(x.nombre) + '</option>'; }).join('') + '</select></div>' : '') +
      '<div class="campo"><label>Es la cobranza de</label><select id="imp-periodo">' + pers.map(function (p) { return '<option value="' + p + '"' + (p === imp.periodo ? ' selected' : '') + '>' + nombreMes(p) + '</option>'; }).join('') + '</select></div>' +
      '</div><div id="imp-tabla"></div>';
    if ($('imp-hoja')) $('imp-hoja').onchange = function () { elegirHoja(Number(this.value)); };
    $('imp-periodo').onchange = function () { imp.periodo = this.value; pintarImportacion(); };
    pintarImportacion();
  }
  function pintarImportacion() {
    var filas = imp.filas;
    var ya = D.cuotas.filter(function (q) { return q.periodo === imp.periodo; }).length;
    var pend = filas.filter(function (f) { return !f.omitir && !f.id_local; }).length;
    var revisar = filas.filter(function (f) { return !f.omitir && f.id_local && f.revisar; }).length;
    var okN = filas.filter(function (f) { return !f.omitir && f.id_local && f.id_local !== '-'; }).length;
    var total = filas.reduce(function (s, f) { return s + (!f.omitir && f.id_local && f.id_local !== '-' ? f.total : 0); }, 0);
    var html = '<div class="imp-resumen">' +
      '<span class="pill pill-aldia">' + okN + ' filas para importar · ' + fmtMonto(total) + '</span>' +
      (pend ? '<span class="pill pill-deuda">' + pend + ' sin unidad: elegila abajo</span>' : '') +
      (revisar ? '<span class="pill pill-gris">' + revisar + ' para revisar</span>' : '') + '</div>' +
      (ya ? '<div class="aviso">' + nombreMes(imp.periodo) + ' ya tiene ' + ya + ' cuotas cargadas. Importar de nuevo no duplica: corrige los totales y agrega solo los pagos que falten.</div>' : '') +
      '<div class="imp-lista">' + filas.map(function (f, j) { return { f: f, j: j, o: f.omitir ? 3 : !f.id_local ? 0 : f.revisar ? 1 : 2 }; })
        .sort(function (a, b) { return a.o - b.o || a.j - b.j; }).map(function (x) {
        var f = x.f, j = x.j;
        var clase = f.omitir ? 'omitida' : !f.id_local ? 'falta' : f.revisar ? 'revisar' : 'ok';
        var cobrado = f.pagos.reduce(function (s, p) { return s + p.monto; }, 0);
        return '<div class="imp-fila ' + clase + '">' +
          '<div class="imp-origen"><strong>' + esc(f.numero || '—') + ' · ' + esc(f.nombre) + '</strong><small>Facturado ' + fmtMonto(f.total) + ' · cobrado ' + fmtMonto(cobrado) + (f.pagos.length ? ' (' + f.pagos.map(function (p) { return p.medio.toLowerCase(); }).join(', ') + ')' : '') + '</small></div>' +
          (f.omitir ? '<div class="imp-como">' + esc(f.como) + '</div>' :
            '<div class="imp-destino"><select data-j="' + j + '">' + opcionesUnidad(f.id_local) + '</select><small>' + (f.id_local === '-' ? 'no se importa' : f.id_local ? 'por ' + esc(f.como) : esc(f.como)) + '</small></div>') +
          '</div>';
      }).join('') + '</div>';
    $('imp-tabla').innerHTML = html;
    $('imp-tabla').querySelectorAll('select[data-j]').forEach(function (s) {
      s.onchange = function () { var f = imp.filas[Number(s.dataset.j)]; f.id_local = s.value; f.como = s.value === '-' ? '' : 'elegida a mano'; f.revisar = false; pintarImportacion(); };
    });
    var btn = $('modal-form').querySelector('button[type=submit]');
    btn.disabled = !!pend || !okN;
    btn.textContent = pend ? 'Faltan ' + pend + ' por asignar' : 'Importar ' + okN + ' filas a ' + nombreMes(imp.periodo);
  }
  function enviarImportacion() {
    if (!imp) return Promise.reject(new Error('Elegí el archivo.'));
    var filas = IMPORTAR.agrupar(imp.filas.filter(function (f) { return f.id_local !== '-'; }));
    return API.importarCobranzas({ periodo: imp.periodo, filas: filas }).then(function (r) {
      cobPeriodo = imp.periodo; cobFiltro = 'saldo';
      return r;
    });
  }

  // ---------- UNIDADES Y PLANO ----------
  function formNuevaUnidad(zona) {
    var cats = D.listas.categorias || [];
    abrirModal(zona ? 'Unidad nueva en la zona ' + zona.etiqueta : 'Unidad nueva',
      campo('Categoría', sel('categoria', cats, zona ? 'Local comercial' : '', '— elegir —', 'required id="nu-cat"')) +
      campo('Número', inp('numero', zona ? zona.etiqueta : '', 'required placeholder="Como figura en el plano o en la puerta" id="nu-num"')) +
      '<div class="campo ancho"><div class="ayuda" id="nu-id">El código se arma solo con la categoría y el número.</div></div>' +
      campo('Nombre', inp('nombre', '', 'placeholder="Opcional: si lo dejás vacío se arma solo"'), true) +
      campo('Planta', sel('planta', ['PB', 'PA', 'EXT'], zona ? 'PB' : 'PB', undefined, zona ? 'disabled' : '') + (zona ? '<input type="hidden" name="planta" value="PB">' : ''), false, 'PB planta baja · PA oficinas de planta alta · EXT predio y exteriores') +
      campo('Sector', sel('sector', D.listas.sectores, '', '— sin sector —')) +
      campo('Superficie (m²)', inp('m2', '', 'type="number" min="0" step="any"')) +
      campo('Rubro', sel('rubro', D.listas.rubros, '', '— sin rubro —')) +
      (zona ? '<input type="hidden" name="zonas" value="' + esc(zona.id) + '">' : '') +
      '<div class="confirm aviso aviso-ok">La unidad se crea <strong>LIBRE</strong>. Después, desde su ficha, le cargás el contrato.</div>',
      function (fd) {
        return API.crearLocal(fd).then(function (r) { r.despues = function () { if (r.id) abrirFicha(r.id, 'resumen', !!zona); }; return r; });
      }, 'Crear unidad');
    var c = $('nu-cat'), n = $('nu-num'), out = $('nu-id');
    var sync = function () { var id = REGLAS.idDeUnidad(c.value, n.value); var ya = id && D.locales.some(function (l) { return l.id_local === id; }); out.textContent = id ? 'Código: ' + id + (ya ? ' — ya existe, buscala en la lista' : '') : 'El código se arma solo con la categoría y el número.'; out.className = 'ayuda' + (ya ? ' error-texto' : ''); };
    c.onchange = sync; n.oninput = sync; sync();
  }
  function formZonaLibre(idZona, etiqueta) {
    var sinUbicar = D.locales.filter(function (l) { return l.planta === plantaActual && !zonasDe(l).length; });
    abrirMenu('Zona ' + etiqueta + ' del plano (sin unidad)', [
      { id: 'nva', ico: '🏬', t: 'Crear una unidad nueva acá', d: 'Para un local que todavía no está cargado', fn: function () { formNuevaUnidad({ id: idZona, etiqueta: etiqueta }); } },
      { id: 'asg', ico: '📍', t: 'Es una unidad que ya existe', d: sinUbicar.length + ' unidades de esta planta todavía no están ubicadas en el plano', fn: function () { formAsignarZona(idZona, etiqueta); } }
    ]);
  }
  function formAsignarZona(idZona, etiqueta) {
    var lista = D.locales.filter(function (l) { return l.planta === plantaActual; }).sort(function (a, b) { return (zonasDe(a).length - zonasDe(b).length) || String(a.nombre).localeCompare(String(b.nombre), 'es', { numeric: true }); });
    abrirModal('Ubicar la zona ' + etiqueta,
      campo('¿De qué unidad es?', '<select name="id_local" required><option value="">— elegir —</option>' + lista.map(function (l) {
        var vig = REGLAS.contratoVigente(D, l.id_local);
        return '<option value="' + esc(l.id_local) + '">' + esc(l.nombre) + (vig ? ' · ' + esc(vig.inquilino) : '') + (zonasDe(l).length ? ' (ya tiene ' + zonasDe(l).join(', ').replace(/L-/g, '') + ')' : ' (sin ubicar)') + '</option>';
      }).join('') + '</select>', true, 'Si la unidad ya ocupa otra zona, se le suma esta (por ejemplo 41A y 41B).'),
      function (fd) {
        var l = D.locales.filter(function (x) { return x.id_local === fd.id_local; })[0];
        if (!l) return Promise.reject(new Error('Elegí la unidad.'));
        return API.guardarLocal({ id_local: l.id_local, zonas: zonasDe(l).concat([idZona]).join(';') });
      }, 'Ubicar');
  }
  function formQuitarZona(l, zona) {
    abrirModal('Sacar ' + zona.replace(/^L-/, '') + ' de ' + l.nombre,
      '<div class="confirm aviso">La zona ' + esc(zona.replace(/^L-/, '')) + ' va a quedar punteada en el plano (sin unidad). La unidad y sus datos no cambian.</div>',
      function () { return API.guardarLocal({ id_local: l.id_local, zonas: zonasDe(l).filter(function (z) { return z !== zona; }).join(';') }); }, 'Sacar del plano');
  }

  // ---------- CUOTAS Y PAGOS A MANO ----------
  function formCuotaManual(l) {
    var pers = []; for (var k = -6; k <= 2; k++) pers.push(sumarMes(periodoActual(), k));
    var vig = REGLAS.contratoVigente(D, l.id_local);
    abrirModal('Cuota a mano · ' + l.nombre,
      campo('Mes', '<select name="periodo">' + pers.map(function (p) { return '<option value="' + p + '"' + (p === periodoActual() ? ' selected' : '') + '>' + nombreMes(p) + '</option>'; }).join('') + '</select>') +
      campo('Concepto', sel('concepto', REGLAS.CONCEPTOS, 'ALQUILER')) +
      campo('Monto ($)', inp('monto', vig ? vig.monto_alquiler : '', 'type="number" min="1" step="any" required')) +
      campo('Vence', inp('vencimiento', '', 'type="date"'), false, 'Vacío = el 10 del mes.') +
      (vig ? '' : '<div class="confirm aviso">Esta unidad no tiene contrato vigente: la cuota queda a nombre de la unidad.</div>'),
      function (fd) { fd.id_local = l.id_local; return API.cargarCuota(fd); }, 'Cargar cuota');
  }
  function formCorregirCuota(l, idCuota) {
    var q = D.cuotas.filter(function (x) { return x.id_cuota === idCuota; })[0]; if (!q) return;
    var pagado = centavos(REGLAS.num(q.monto) - REGLAS.saldoCuota(D, q));
    abrirModal('Corregir cuota · ' + q.concepto.toLowerCase() + ' ' + fmtPeriodo(q.periodo),
      campo('Monto ($)', inp('monto', q.monto, 'type="number" min="' + Math.max(1, pagado) + '" step="any" required'), false, pagado ? 'Ya se cobraron ' + fmtMonto(pagado) + ': no puede ser menos.' : '') +
      campo('Vence', inp('vencimiento', q.vencimiento, 'type="date" required')) +
      '<div class="confirm aviso aviso-ok">El cambio queda en el historial con el valor anterior.</div>',
      function (fd) { fd.id_cuota = idCuota; return API.editarCuota(fd); }, 'Guardar');
  }
  function formAnularPago(l, idPago) {
    var p = D.pagos.filter(function (x) { return x.id_pago === idPago; })[0]; if (!p) return;
    abrirModal('Anular pago · ' + l.nombre,
      '<div class="confirm aviso">Se va a borrar el pago de <strong>' + fmtMonto(p.monto) + '</strong> (' + esc(p.medio.toLowerCase()) + ', ' + fmtFecha(p.fecha) + '). La cuota vuelve a quedar con ese saldo. Queda registrado en el historial.</div>' +
      campo('Motivo', inp('motivo', '', 'required placeholder="Ej.: se cargó en el local equivocado"'), true),
      function (fd) { fd.id_pago = idPago; return API.anularPago(fd); }, 'Anular pago');
  }

  // ---------- LISTAS ----------
  var NOMBRE_LISTA = { rubros: 'Rubros', medios_pago: 'Medios de pago', tipos_falla: 'Tipos de falla', intervinientes: 'Quién interviene en fallas', sectores: 'Sectores', indices_ajuste: 'Índices de ajuste' };
  function formListas() {
    abrirMenu('Listas de opciones', Object.keys(NOMBRE_LISTA).map(function (k) {
      return { id: k, ico: '📋', t: NOMBRE_LISTA[k], d: (D.listas[k] || []).length + ' opciones', fn: function () { formLista(k); } };
    }));
  }
  function formLista(k) {
    var vals = (D.listas[k] || []).slice();
    abrirModal(NOMBRE_LISTA[k],
      '<div class="campo ancho"><div class="lista-edit" id="le"></div><div class="le-nuevo"><input id="le-nuevo" placeholder="Agregar opción…"><button type="button" class="btn" id="le-agregar">Agregar</button></div>' +
      '<div class="ayuda">Quitar una opción no cambia los registros que ya la usan.</div></div>',
      function () { return API.guardarLista({ lista: k, valores: vals }); }, 'Guardar lista');
    function pintar() {
      $('le').innerHTML = vals.map(function (v, i) { return '<div class="le-item"><span>' + esc(v) + '</span><button type="button" class="btn btn-chico" data-i="' + i + '" aria-label="Quitar ' + esc(v) + '">✕</button></div>'; }).join('');
      $('le').querySelectorAll('[data-i]').forEach(function (b) { b.onclick = function () { vals.splice(Number(b.dataset.i), 1); pintar(); }; });
    }
    function agregar() { var v = $('le-nuevo').value.trim(); if (!v) return; if (vals.some(function (x) { return x.toLowerCase() === v.toLowerCase(); })) { toast('Ya está en la lista.'); return; } vals.push(v); $('le-nuevo').value = ''; pintar(); $('le-nuevo').focus(); }
    $('le-agregar').onclick = agregar;
    $('le-nuevo').onkeydown = function (e) { if (e.key === 'Enter') { e.preventDefault(); agregar(); } };
    pintar();
  }

  // ---------- carga y sincronización ----------
  var ultimaSync = null;
  function marcarSync(fecha) {
    ultimaSync = fecha || new Date();
    var el = $('sync-estado'); if (!el) return;
    el.textContent = API.modoDemo ? '' : 'Actualizado ' + ultimaSync.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });
    $('btn-actualizar').title = 'Última lectura de la planilla: ' + ultimaSync.toLocaleString('es-AR') + '. Tocá para volver a leer.';
  }
  function mostrarCargando(texto) { $('cargando-texto').textContent = texto; $('cargando-datos').hidden = false; $('btn-actualizar').classList.add('girando'); }
  function ocultarCargando() { $('cargando-datos').hidden = true; $('btn-actualizar').classList.remove('girando'); }

  // Vuelve a leer todo desde el servidor. Con `manual` avisa aunque no haya cambios.
  async function actualizarDatos(manual) {
    mostrarCargando(manual ? 'Leyendo la planilla de Google…' : 'Actualizando…');
    try {
      var resp = await API.cargarTodo({ forzar: !!manual });   // ↻ manual saltea la caché del servidor (por si se editó la planilla a mano)
      var cambio = JSON.stringify(resp.datos) !== JSON.stringify(D);
      setDatos(resp.datos); mostrarDiagnostico(resp.diagnostico); recordarPlanilla(resp);
      if (!$('mapa').querySelector('svg')) await cargarPlano(); else reindexarZonas();
      renderTodo(); marcarSync();
      if (manual) toast(cambio ? 'Datos actualizados desde la planilla.' : 'Ya estaba todo al día.');
    } catch (e) {
      if (/PIN/i.test(e.message)) { mostrarPin(e.message); return; }
      toast('No se pudo actualizar: ' + e.message + (D ? ' Se muestran los últimos datos guardados.' : ''), true);
    } finally { ocultarCargando(); }
  }

  // ---------- arranque ----------
  async function iniciar() {
    if (iniciando) return; iniciando = true;
    try {
      $('app').hidden = false; $('pantalla-pin').hidden = true;
      $('banner-demo').hidden = !API.modoDemo;
      renderKpisEsqueleto();
      // 1) Si hay una copia local, se muestra al instante y se actualiza atrás
      var cache = leerCache();
      if (cache) {
        D = cache.datos; invalidar();
        await cargarPlano(); renderTodo(); marcarSync(new Date(cache.t));
        abrirDesdeUrl();
        await actualizarDatos(false);
        return;
      }
      // 2) Primera vez: hay que esperar al servidor (mostrar que está pasando algo)
      mostrarCargando(API.modoDemo ? 'Cargando datos…' : 'Leyendo la planilla de Google… (la primera vez tarda unos segundos)');
      try {
        var resp = await API.cargarTodo();
        setDatos(resp.datos);
        mostrarDiagnostico(resp.diagnostico); recordarPlanilla(resp);
      } catch (e) {
        ocultarCargando();
        if (/PIN/i.test(e.message)) { mostrarPin(e.message); return; }
        $('mapa').innerHTML = '<div class="cargando">No se pudieron cargar los datos: ' + esc(e.message) + '<br><br><button class="btn btn-primario" onclick="location.reload()">Reintentar</button></div>';
        $('kpis').innerHTML = '';
        return;
      }
      await cargarPlano();
      renderTodo(); marcarSync(); ocultarCargando();
      abrirDesdeUrl();
    } finally { iniciando = false; }
  }
  // ?local=BOL-5 (lo usan los avisos de la App INGECO) abre esa ficha; #cobranzas abre la vista de cobranzas
  function abrirDesdeUrl() {
    var q = new URLSearchParams(location.search), id = q.get('local');
    if (id && D.locales.some(function (l) { return l.id_local === id; })) {
      abrirFicha(id, 'pagos');
      q.delete('local'); try { history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '') + location.hash); } catch (e) { }
    } else if (/cobranzas/.test(location.hash)) setVista('cobranzas');
  }
  function mostrarPin(msg) {
    $('app').hidden = true; $('pantalla-pin').hidden = false;
    $('pin-error').hidden = !msg; $('pin-error').textContent = msg || '';
    $('input-pin').value = ''; $('input-pin').focus();
  }

  document.addEventListener('DOMContentLoaded', function () {
    $('pin-nota').hidden = !API.modoDemo;
    $('form-pin').onsubmit = async function (ev) {
      ev.preventDefault();
      var btn = $('form-pin').querySelector('button'); btn.disabled = true;
      try { await API.validarPin($('input-pin').value.trim()); await iniciar(); }
      catch (e) { $('pin-error').textContent = e.message; $('pin-error').hidden = false; $('input-pin').value = ''; $('input-pin').focus(); }
      btn.disabled = false;
    };
    $('btn-mas').onclick = menuMas;
    $('btn-cargar').onclick = menuCargar;
    $('btn-actualizar').onclick = function () { if (D) actualizarDatos(true); };
    try { planillaUrl = localStorage.getItem('locales_planilla_url') || ''; } catch (e) { }
    if (window.INGECO_USUARIO && window.INGECO_USUARIO.nombre_visible) $('quien').textContent = window.INGECO_USUARIO.nombre_visible;
    $('alertas-cerrar').onclick = function () { $('panel-alertas').hidden = true; $('ficha-fondo').hidden = true; marcarNav(vistaActual); };
    $('alertas-volver').onclick = $('alertas-cerrar').onclick;
    $('ficha-cerrar').onclick = cerrarFicha;
    $('ficha-volver').onclick = cerrarFicha;
    $('ficha-fondo').onclick = function () { cerrarFicha(); $('panel-alertas').hidden = true; marcarNav(vistaActual); };
    $('nav-movil').querySelectorAll('button').forEach(function (b) { b.onclick = function () { setVista(b.dataset.vista); }; });
    $('pestanas').querySelectorAll('button').forEach(function (b) { b.onclick = function () { setVista(b.dataset.vista); }; });
    $('cob-anterior').onclick = function () { cobPeriodo = sumarMes(cobPeriodo, -1); renderCobranzas(); };
    $('cob-siguiente').onclick = function () { cobPeriodo = sumarMes(cobPeriodo, 1); renderCobranzas(); };
    $('cob-importar').onclick = formImportar;
    $('cob-generar').onclick = formCuotas;
    $('cob-buscador').oninput = function () { cobTexto = this.value.trim(); renderCobranzas(); };
    if (esMovil()) $('referencia').open = false;   // en el celular las referencias arrancan plegadas para dejar lugar al plano
    window.addEventListener('popstate', function () { if (!$('ficha').hidden) cerrarFicha(); });
    $('modal-cerrar').onclick = cerrarModal;
    $('modal').addEventListener('click', function (e) { if (e.target === $('modal')) cerrarModal(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { if (!$('modal').hidden) cerrarModal(); else if (!$('ficha').hidden) cerrarFicha(); else if (!$('panel-alertas').hidden) { $('panel-alertas').hidden = true; $('ficha-fondo').hidden = true; marcarNav(vistaActual); } } });
    $('ficha-tabs').querySelectorAll('button').forEach(function (b) { b.onclick = function () { tabFicha = b.dataset.tab; renderFicha(); }; });
    $('buscador').oninput = function () { textoBusqueda = $('buscador').value.trim(); renderLista(); pintarMapa(); };
    $('zoom-mas').onclick = function () { zoomEn(1.5); };
    $('zoom-menos').onclick = function () { zoomEn(1 / 1.5); };
    $('zoom-reset').onclick = function () { if (vistaSector) setViewBox(cajaSector(sectorActual)); };
    window.addEventListener('resize', function () { if (vistaBase) { vistaSector = cajaSector(sectorActual); setViewBox(vistaSector); } });
    // Vuelve a leer al volver a la pestaña (si pasaron más de 2 minutos): así nadie trabaja con datos viejos
    document.addEventListener('visibilitychange', function () { if (!document.hidden && D && ultimaSync && Date.now() - ultimaSync > 120000 && $('modal').hidden) actualizarDatos(false); });

    if (API.tienePin()) iniciar(); else mostrarPin('');
  });
})();
