// ============================================================
//  IMPORTAR COBRANZAS — lee la planilla mensual de cobranzas (Excel) en el navegador
//  y propone a qué unidad va cada fila. Funciones puras (se prueban en node con
//  herramientas/probar-importar.mjs); la pantalla está en app.js.
//
//  Formato esperado (el de administración): una hoja por mes, una fila de encabezado con
//  NUMERO LOCAL · SUBCONCESIONARIO · TOTAL · TRANS… · (fecha) · EFECTIVO · (fecha) · CHE… · (fecha)
//  · RETENC… · RECIBIDO. El número puede venir en celdas combinadas.
// ============================================================
var IMPORTAR = (function () {
  var N = function (s) { return REGLAS.normTexto(s); };

  function num(v) {
    if (typeof v === 'number') return isNaN(v) ? 0 : v;
    return REGLAS.num(v);
  }
  function fechaISO(v) {
    if (v instanceof Date && !isNaN(v)) {
      // SheetJS entrega la fecha a medianoche local: se toma la fecha del calendario
      return v.getFullYear() + '-' + ('0' + (v.getMonth() + 1)).slice(-2) + '-' + ('0' + v.getDate()).slice(-2);
    }
    if (typeof v === 'number' && v > 30000 && v < 80000) {   // número de serie de Excel
      var d = new Date(Math.round((v - 25569) * 86400000));
      return d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2);
    }
    var s = String(v || '').trim(), m;
    if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})/))) return m[1] + '-' + m[2] + '-' + m[3];
    if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/))) return (m[3].length === 2 ? '20' + m[3] : m[3]) + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2);
    return '';
  }

  // Rellena las celdas combinadas con el valor de la celda ancla (un "5" que abarca tres filas)
  function rellenarCombinadas(aoa, merges) {
    (merges || []).forEach(function (m) {
      var v = (aoa[m.s.r] || [])[m.s.c];
      for (var r = m.s.r; r <= m.e.r; r++) {
        aoa[r] = aoa[r] || [];
        for (var c = m.s.c; c <= m.e.c; c++) if (aoa[r][c] === undefined || aoa[r][c] === null || aoa[r][c] === '') aoa[r][c] = v;
      }
    });
    return aoa;
  }

  function filaEncabezado(aoa) {
    for (var i = 0; i < Math.min(aoa.length, 40); i++) {
      if ((aoa[i] || []).some(function (c) { return /^NUMERO LOCAL/.test(N(c)); })) return i;
    }
    return -1;
  }

  var MEDIOS = [['TRANS', 'TRANSFERENCIA'], ['EFECTIVO', 'EFECTIVO'], ['CHE', 'CHEQUE']];
  var OMITIR = ['TRANSF', 'EFECT', 'CHEQ', 'RET', 'SALDO A COBRAR', 'TOTAL', 'TOTALES'];

  // aoa = filas de la hoja (array de arrays). Devuelve { ok, error, filas: [{numero, nombre, total, pagos:[{medio,monto,fecha}], recibido}] }
  function leerHoja(aoa) {
    var ih = filaEncabezado(aoa);
    if (ih < 0) return { ok: false, error: 'No encuentro la fila de encabezados (la que dice NUMERO LOCAL). ¿Es la planilla de cobranzas?' };
    var enc = (aoa[ih] || []).map(function (c) { return N(c); });
    function col(pref) { for (var j = 0; j < enc.length; j++) if (enc[j].indexOf(pref) === 0) return j; return -1; }
    var cId = col('NUMERO'), cNom = col('SUBCON'), cTot = col('TOTAL'), cRet = col('RETENC'), cRec = col('RECIBIDO');
    var cMedios = MEDIOS.map(function (m) { return { col: col(m[0]), medio: m[1], pref: m[0] }; });
    var faltan = [];
    if (cNom < 0) faltan.push('SUBCONCESIONARIO');
    if (cTot < 0) faltan.push('TOTAL');
    cMedios.forEach(function (m) { if (m.col < 0) faltan.push(m.pref === 'TRANS' ? 'TRANSFERENCIA' : m.pref === 'CHE' ? 'CHEQUE' : m.pref); });
    if (faltan.length) return { ok: false, error: 'A la planilla le faltan columnas: ' + faltan.join(', ') + '. No se importa nada para no cargar datos a medias.' };
    var filas = [];
    for (var i = ih + 1; i < aoa.length; i++) {
      var f = aoa[i] || [];
      var nombre = String(f[cNom] === undefined || f[cNom] === null ? '' : f[cNom]).trim();
      var numero = cId >= 0 ? String(f[cId] === undefined || f[cId] === null ? '' : f[cId]).trim().replace(/\.0$/, '') : '';
      if (!nombre || OMITIR.indexOf(N(nombre)) >= 0) continue;
      var pagos = [];
      cMedios.forEach(function (m) {
        var monto = num(f[m.col]);
        if (monto) pagos.push({ medio: m.medio, monto: Math.round(monto * 100) / 100, fecha: fechaISO(f[m.col + 1]) });
      });
      var ret = cRet >= 0 ? num(f[cRet]) : 0;
      if (ret) pagos.push({ medio: 'RETENCIÓN', monto: Math.round(ret * 100) / 100, fecha: (pagos.filter(function (p) { return p.fecha; })[0] || {}).fecha || '' });
      filas.push({ fila: i + 1, numero: numero, nombre: nombre, total: Math.round(num(f[cTot]) * 100) / 100, pagos: pagos, recibido: cRec >= 0 ? num(f[cRec]) : 0 });
    }
    if (!filas.length) return { ok: false, error: 'La hoja no tiene filas de cobranzas debajo del encabezado.' };
    return { ok: true, filas: filas };
  }

  // "48- 49- 50" → 48,49,50 · "41 A - 41 B" → 41A,41B · "53 a 44" → 44..53 · "10a&b" → 10A,10B
  function tokens(texto) {
    var t = String(texto === undefined || texto === null ? '' : texto).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
      .replace(/[^A-Z0-9\-\/&]+/g, ' ').replace(/\b(LOCAL|LOCALES|OFICINA|BOLETERIA|BOL|LOC|GON|OFI|DEP|ENC|CD|OTR|COB)\b/g, ' ');
    t = t.replace(/(\d+)\s*([A-D])\s*(?:&|Y)\s*([A-D])\b/g, '$1$2 $1$3');
    t = t.replace(/(\d+)\s+([A-D])\b(?!\s*\d)/g, '$1$2');
    var re = /[A-Z]{0,2}\d+[A-D]?/g, m, prev = null, out = [];
    while ((m = re.exec(t))) {
      var tok = m[0];
      if (prev) {
        var sep = t.slice(prev.index + prev[0].length, m.index);
        if (/^\d+$/.test(prev[0]) && /^\d+$/.test(tok) && /^\s*(-|\/|A|AL)\s*$/.test(sep)) {
          var lo = Math.min(+prev[0], +tok), hi = Math.max(+prev[0], +tok);
          if (hi - lo >= 1 && hi - lo <= 10) for (var x = lo; x <= hi; x++) if (out.indexOf(String(x)) < 0) out.push(String(x));
        }
      }
      if (out.indexOf(tok) < 0) out.push(tok);
      prev = m;
    }
    return out;
  }
  var RUIDO = /\b(S R L|SRL|S A S|SAS|S A|SA|SACIFI|LTDA|SOCIEDAD ANONIMA|HNOS|HERMANOS|DE|DEL|LA|EL|LOS|LAS|Y|E)\b/g;
  function palabras(s) { return N(s).replace(RUIDO, ' ').split(' ').filter(function (w) { return w.length > 1; }); }
  function similitud(a, b) {
    var wa = palabras(a), wb = palabras(b);
    if (!wa.length || !wb.length) return 0;
    var inter = wa.filter(function (w) { return wb.indexOf(w) >= 0; }).length;
    var union = wa.length + wb.length - inter;
    return union ? inter / union : 0;
  }

  // Propone una unidad por fila. datos = lo que devuelve cargarTodo. Devuelve filas con {id_local, como}
  function proponer(filas, datos) {
    var alias = {}; (datos.alias || []).forEach(function (a) { alias[a.texto] = a.id_local; });
    var existe = {}; datos.locales.forEach(function (l) { existe[l.id_local] = l; });
    var vigentes = datos.contratos.filter(function (c) { return c.estado_contrato === 'VIGENTE'; });
    var tokUnidad = {};
    datos.locales.forEach(function (l) { tokUnidad[l.id_local] = tokens(l.id_local.replace(/^[A-Z]+-/, '').replace(/-/g, ' ')); });
    return filas.map(function (f) {
      var r = Object.assign({}, f, { alias: REGLAS.claveAlias(f.numero, f.nombre), id_local: '', como: '' });
      if (!(f.total > 0)) { r.omitir = true; r.como = f.total < 0 ? 'ajuste negativo: no se importa' : 'sin total facturado: no se importa'; return r; }
      if (alias[r.alias] && existe[alias[r.alias]]) { r.id_local = alias[r.alias]; r.como = 'aprendido'; return r; }
      var tk = tokens(f.numero);
      var esOficina = /OFICINA|\bPA\b/.test(N(f.numero));
      var porNumero = datos.locales.filter(function (l) {
        if (!tk.length) return false;
        if (esOficina !== (l.id_local.indexOf('OFI-') === 0)) return false;
        return tokUnidad[l.id_local].some(function (x) { return tk.indexOf(x) >= 0; });
      });
      var conSim = vigentes.map(function (c) { return { c: c, s: similitud(f.nombre, c.inquilino) }; }).filter(function (x) { return x.s >= 0.5; })
        .sort(function (a, b) { return b.s - a.s; });
      // 1) inquilino que coincide y además el número cierra
      var ambos = conSim.filter(function (x) { return porNumero.some(function (l) { return l.id_local === x.c.id_local; }); });
      if (ambos.length) { r.id_local = ambos[0].c.id_local; r.como = 'número e inquilino'; return r; }
      // 2) un solo inquilino con ese nombre
      if (conSim.length === 1 || (conSim.length > 1 && conSim[0].s - conSim[1].s >= 0.25)) { r.id_local = conSim[0].c.id_local; r.como = 'inquilino'; r.revisar = true; return r; }
      // 3) una sola unidad con ese número
      if (porNumero.length === 1) { r.id_local = porNumero[0].id_local; r.como = 'número'; r.revisar = true; return r; }
      r.como = porNumero.length ? 'varias unidades con ese número' : 'sin coincidencia';
      r.candidatas = porNumero.map(function (l) { return l.id_local; });
      return r;
    });
  }

  // Nombre de la hoja → mes (MAYO → 05). El año se elige en pantalla.
  var MESES = ['ENERO', 'FEBRERO', 'MARZO', 'ABRIL', 'MAYO', 'JUNIO', 'JULIO', 'AGOSTO', 'SEPTIEMBRE', 'OCTUBRE', 'NOVIEMBRE', 'DICIEMBRE'];
  function mesDeHoja(nombre) {
    var n = N(nombre).replace('SETIEMBRE', 'SEPTIEMBRE').replace(/\bSET\b/, 'SEP');
    for (var i = 0; i < 12; i++) if (n.indexOf(MESES[i]) >= 0 || n.indexOf(MESES[i].slice(0, 3) + ' ') === 0 || n === MESES[i].slice(0, 3)) return i + 1;
    return 0;
  }

  // Varias filas pueden ir a la misma unidad (una boletería compartida por tres empresas): se suman en una cuota.
  function agrupar(filas) {
    var por = {}, orden = [];
    filas.forEach(function (f) {
      if (f.omitir || !f.id_local) return;
      var g = por[f.id_local];
      if (!g) { g = por[f.id_local] = { id_local: f.id_local, nombres: [], total: 0, pagos: [], alias: [] }; orden.push(f.id_local); }
      g.nombres.push(f.nombre); g.total = Math.round((g.total + f.total) * 100) / 100;
      g.pagos = g.pagos.concat(f.pagos || []); g.alias.push(f.alias);
    });
    return orden.map(function (id) {
      var g = por[id];
      return { id_local: id, texto: g.nombres.join(' + '), total: g.total, pagos: g.pagos, alias: g.alias };
    });
  }

  return { agrupar: agrupar, leerHoja: leerHoja, rellenarCombinadas: rellenarCombinadas, proponer: proponer, tokens: tokens, similitud: similitud, mesDeHoja: mesDeHoja, fechaISO: fechaISO };
})();
if (typeof module !== 'undefined') module.exports = IMPORTAR;
