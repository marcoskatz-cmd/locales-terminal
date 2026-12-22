// ============================================================
//  REGLAS DE NEGOCIO — compartidas por el frontend (modo demo) y por Apps Script.
//  Funciones puras: reciben `datos` (todas las hojas como arrays de objetos) y un payload,
//  y devuelven { upserts: [{hoja, fila}], historial: [...], mensaje }.
//  Nunca tocan Sheets ni el DOM. Lanzan Error con mensaje en español si algo no es válido.
//  Este archivo se carga en index.html y se pushea a Apps Script tal cual (sin export/import).
// ============================================================
var REGLAS = (function () {

  var CLAVES = { LOCALES: 'id_local', CONTRATOS: 'id_contrato', CUOTAS: 'id_cuota', PAGOS: 'id_pago', MANTENIMIENTO: 'id_mant', ALIAS_COBRANZAS: 'texto' };
  var HOJA_A_KEY = { LOCALES: 'locales', CONTRATOS: 'contratos', CUOTAS: 'cuotas', PAGOS: 'pagos', MANTENIMIENTO: 'mantenimiento', HISTORIAL: 'historial', ALIAS_COBRANZAS: 'alias' };

  var ESTADOS_LOCAL = ['LIBRE', 'ALQUILADO', 'REFACCION', 'JUDICIAL'];
  var ESTADOS_CONTRATO = ['VIGENTE', 'FINALIZADO', 'RESCINDIDO'];
  var CONCEPTOS = ['ALQUILER', 'EXPENSAS'];
  var ESTADOS_CUOTA = ['PENDIENTE', 'PARCIAL', 'PAGADA'];
  var PRIORIDADES = ['ALTA', 'MEDIA', 'BAJA'];
  var ESTADOS_MANT = ['PENDIENTE', 'EN CURSO', 'RESUELTO'];

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function hoyISO(fecha) {
    var d = fecha || new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function ahoraISO(fecha) {
    var d = fecha || new Date();
    return hoyISO(d) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  // Acepta números JS tal cual, y texto en formato es-AR ("1.200.000,50") o técnico ("1200000.5")
  function num(v) {
    if (typeof v === 'number') return isNaN(v) ? 0 : v;
    var s = String(v === undefined || v === null ? '' : v).trim().replace(/\$/g, '').replace(/\s/g, '');
    if (!s) return 0;
    if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s) || /^-?\d+,\d+$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
    var n = Number(s); return isNaN(n) ? 0 : n;
  }
  function txt(v) { return v === undefined || v === null ? '' : String(v).trim(); }
  function enLista(v, lista, nombre) {
    if (lista.indexOf(v) < 0) throw new Error(nombre + ' inválido: "' + v + '". Opciones: ' + lista.join(', '));
    return v;
  }
  function esFechaISO(v) { return /^\d{4}-\d{2}-\d{2}$/.test(v); }
  function exigirFecha(v, nombre) { v = txt(v); if (!esFechaISO(v)) throw new Error(nombre + ' tiene que ser una fecha (AAAA-MM-DD).'); return v; }
  function esPeriodo(v) { return /^\d{4}-(0[1-9]|1[0-2])$/.test(v); }

  function siguienteId(filas, campo, prefijo) {
    var max = 0, ancho = 3;
    filas.forEach(function (f) {
      var m = String(f[campo] || '').match(new RegExp('^' + prefijo + '-(\\d+)$'));
      if (m) { max = Math.max(max, parseInt(m[1], 10)); ancho = Math.max(ancho, m[1].length); }   // respeta el ancho ya usado (Q-0406 → Q-0407)
    });
    var n = String(max + 1);
    while (n.length < ancho) n = '0' + n;
    return prefijo + '-' + n;
  }

  function buscar(datos, hoja, id) {
    var key = HOJA_A_KEY[hoja], clave = CLAVES[hoja];
    var arr = datos[key] || [];
    for (var i = 0; i < arr.length; i++) if (arr[i][clave] === id) return arr[i];
    return null;
  }
  function contratoVigente(datos, idLocal) {
    return datos.contratos.filter(function (c) { return c.id_local === idLocal && c.estado_contrato === 'VIGENTE'; })[0] || null;
  }
  function clonar(o) { return JSON.parse(JSON.stringify(o)); }

  // Genera entradas de historial comparando campo a campo
  function diff(ctx, entidad, id, antes, despues, campos) {
    var out = [];
    campos.forEach(function (c) {
      var a = txt(antes ? antes[c] : ''), b = txt(despues[c]);
      if (a !== b) out.push({ fecha: ctx.ahora, usuario: ctx.usuario, entidad: entidad, id: id, campo: c, valor_anterior: a, valor_nuevo: b });
    });
    return out;
  }
  function alta(ctx, entidad, id, resumen) {
    return [{ fecha: ctx.ahora, usuario: ctx.usuario, entidad: entidad, id: id, campo: '(alta)', valor_anterior: '', valor_nuevo: resumen }];
  }

  // ---------- LOCALES ----------
  var CAMPOS_LOCAL = ['nombre', 'categoria', 'planta', 'sector', 'zonas', 'm2', 'rubro', 'estado', 'observaciones'];
  function guardarLocal(datos, p, ctx) {
    var actual = buscar(datos, 'LOCALES', txt(p.id_local));
    if (!actual) throw new Error('No existe el local ' + p.id_local + '.');
    var nuevo = clonar(actual);
    CAMPOS_LOCAL.forEach(function (c) { if (p[c] !== undefined) nuevo[c] = c === 'm2' ? num(p[c]) : txt(p[c]); });
    if (p.activo !== undefined) nuevo.activo = !(p.activo === false || p.activo === 'false' || p.activo === 'NO');
    if (!txt(nuevo.nombre)) throw new Error('El nombre no puede quedar vacío.');
    enLista(nuevo.estado, ESTADOS_LOCAL, 'Estado del local');
    var ez = zonasValidas(datos, nuevo.id_local, nuevo.zonas); if (ez) throw new Error(ez);
    if (datos.listas && datos.listas.categorias && txt(nuevo.categoria)) enLista(nuevo.categoria, datos.listas.categorias, 'Categoría');
    var vig = contratoVigente(datos, nuevo.id_local);
    if (nuevo.estado === 'LIBRE' && vig) throw new Error('El local tiene un contrato vigente con ' + vig.inquilino + '. Finalizalo antes de marcarlo LIBRE.');
    if (nuevo.estado === 'ALQUILADO' && !vig) throw new Error('No hay contrato vigente. Cargá el contrato primero: eso pone el local en ALQUILADO solo.');
    // JUDICIAL y REFACCION se pueden marcar con o sin contrato (un ocupante en litigio puede no tener contrato vigente)
    return { upserts: [{ hoja: 'LOCALES', fila: nuevo }], historial: diff(ctx, 'LOCALES', nuevo.id_local, actual, nuevo, CAMPOS_LOCAL.concat(['activo'])), mensaje: 'Unidad guardada.' };
  }

  // ---------- CONTRATOS ----------
  var CAMPOS_CONTRATO = ['inquilino', 'cuit', 'contacto', 'fecha_inicio', 'fecha_fin', 'monto_alquiler', 'indice_ajuste',
    'periodicidad_meses', 'proxima_fecha_ajuste', 'deposito', 'expensas_mensuales', 'estado_contrato', 'observaciones'];
  function guardarContrato(datos, p, ctx) {
    var upserts = [], hist = [], mensaje;
    var idLocal = txt(p.id_local);
    var local = buscar(datos, 'LOCALES', idLocal);
    if (!local) throw new Error('No existe el local ' + idLocal + '.');
    var actual = p.id_contrato ? buscar(datos, 'CONTRATOS', txt(p.id_contrato)) : null;
    if (p.id_contrato && !actual) throw new Error('No existe el contrato ' + p.id_contrato + '.');

    var nuevo = actual ? clonar(actual) : { id_contrato: siguienteId(datos.contratos, 'id_contrato', 'C'), id_local: idLocal, estado_contrato: 'VIGENTE' };
    CAMPOS_CONTRATO.forEach(function (c) {
      if (p[c] === undefined) return;
      if (['monto_alquiler', 'deposito', 'expensas_mensuales', 'periodicidad_meses'].indexOf(c) >= 0) nuevo[c] = num(p[c]);
      else nuevo[c] = txt(p[c]);
    });
    if (!txt(nuevo.inquilino)) throw new Error('Falta el nombre del inquilino.');
    exigirFecha(nuevo.fecha_inicio, 'Fecha de inicio');
    exigirFecha(nuevo.fecha_fin, 'Fecha de fin');
    if (nuevo.fecha_fin <= nuevo.fecha_inicio) throw new Error('La fecha de fin tiene que ser posterior al inicio.');
    if (!(num(nuevo.monto_alquiler) > 0)) throw new Error('El monto de alquiler tiene que ser mayor a cero.');
    if (txt(nuevo.proxima_fecha_ajuste) && !esFechaISO(nuevo.proxima_fecha_ajuste)) throw new Error('La próxima fecha de ajuste no es válida.');
    enLista(nuevo.estado_contrato, ESTADOS_CONTRATO, 'Estado del contrato');
    if (datos.listas && datos.listas.indices_ajuste && txt(nuevo.indice_ajuste)) enLista(nuevo.indice_ajuste, datos.listas.indices_ajuste, 'Índice de ajuste');

    var otroVigente = datos.contratos.filter(function (c) { return c.id_local === idLocal && c.estado_contrato === 'VIGENTE' && c.id_contrato !== nuevo.id_contrato; })[0];
    if (nuevo.estado_contrato === 'VIGENTE' && otroVigente) throw new Error('El local ya tiene un contrato vigente (' + otroVigente.id_contrato + ' · ' + otroVigente.inquilino + ').');

    upserts.push({ hoja: 'CONTRATOS', fila: nuevo });
    hist = actual ? diff(ctx, 'CONTRATOS', nuevo.id_contrato, actual, nuevo, CAMPOS_CONTRATO)
      : alta(ctx, 'CONTRATOS', nuevo.id_contrato, nuevo.inquilino + ' · ' + idLocal);

    // El estado del local sigue al contrato (POKAYOKE: nadie lo marca a mano)
    var estadoLocalNuevo = null;
    if (nuevo.estado_contrato === 'VIGENTE' && local.estado === 'LIBRE') estadoLocalNuevo = 'ALQUILADO';          // REFACCION / JUDICIAL se respetan
    if (nuevo.estado_contrato !== 'VIGENTE' && actual && actual.estado_contrato === 'VIGENTE' && (local.estado === 'ALQUILADO' || local.estado === 'JUDICIAL')) estadoLocalNuevo = 'LIBRE';
    if (estadoLocalNuevo) {
      var l2 = clonar(local); l2.estado = estadoLocalNuevo;
      upserts.push({ hoja: 'LOCALES', fila: l2 });
      hist = hist.concat(diff(ctx, 'LOCALES', idLocal, local, l2, ['estado']));
    }
    mensaje = actual ? 'Contrato actualizado.' : 'Contrato creado. El local pasó a ALQUILADO.';
    if (estadoLocalNuevo === 'LIBRE') mensaje = 'Contrato cerrado. El local pasó a LIBRE.';
    return { upserts: upserts, historial: hist, mensaje: mensaje };
  }

  // ---------- CUOTAS ----------
  function generarCuotas(datos, p, ctx) {
    var periodo = txt(p.periodo);
    if (!esPeriodo(periodo)) throw new Error('Período inválido. Formato AAAA-MM.');
    var inicioPer = periodo + '-01', finPer = periodo + '-31';
    var venc = periodo + '-10';
    var upserts = [], hist = [], creadas = 0;
    var existentes = {};
    datos.cuotas.forEach(function (q) { existentes[q.id_contrato + '|' + q.periodo + '|' + q.concepto] = true; });
    var nuevas = [];
    datos.contratos.forEach(function (c) {
      if (c.estado_contrato !== 'VIGENTE') return;
      if (c.fecha_inicio > finPer) return;
      if (c.fecha_fin && c.fecha_fin < inicioPer) return;
      [['ALQUILER', num(c.monto_alquiler)], ['EXPENSAS', num(c.expensas_mensuales)]].forEach(function (par) {
        if (!(par[1] > 0)) return;
        if (existentes[c.id_contrato + '|' + periodo + '|' + par[0]]) return;
        var q = { id_cuota: siguienteId(datos.cuotas.concat(nuevas), 'id_cuota', 'Q'), id_contrato: c.id_contrato, id_local: c.id_local,
          periodo: periodo, concepto: par[0], monto: par[1], vencimiento: venc, estado: 'PENDIENTE' };
        nuevas.push(q);
        upserts.push({ hoja: 'CUOTAS', fila: q });
        creadas++;
      });
    });
    if (creadas) hist = alta(ctx, 'CUOTAS', periodo, creadas + ' cuotas generadas');
    return { upserts: upserts, historial: hist, mensaje: creadas ? 'Se generaron ' + creadas + ' cuotas para ' + periodo + '.' : 'No había cuotas nuevas para generar en ' + periodo + '.' };
  }

  // ---------- PAGOS ----------
  function saldoCuota(datos, cuota) {
    var pagado = 0;
    datos.pagos.forEach(function (pg) { if (pg.id_cuota === cuota.id_cuota) pagado += num(pg.monto); });
    return Math.max(0, num(cuota.monto) - pagado);
  }
  function registrarPago(datos, p, ctx) {
    var cuota = buscar(datos, 'CUOTAS', txt(p.id_cuota));
    if (!cuota) throw new Error('No existe la cuota ' + p.id_cuota + '.');
    if (cuota.estado === 'PAGADA') throw new Error('Esa cuota ya está pagada.');
    var monto = num(p.monto), saldo = saldoCuota(datos, cuota);
    if (!(monto > 0)) throw new Error('El monto tiene que ser mayor a cero.');
    if (monto > saldo + 0.01) throw new Error('El monto supera el saldo de la cuota (' + saldo + ').');
    var medio = txt(p.medio);
    if (datos.listas && datos.listas.medios_pago) enLista(medio, datos.listas.medios_pago, 'Medio de pago');
    var pago = { id_pago: siguienteId(datos.pagos, 'id_pago', 'P'), id_cuota: cuota.id_cuota, id_local: cuota.id_local,
      fecha: exigirFecha(p.fecha || ctx.hoy, 'Fecha de pago'), monto: monto, medio: medio, comprobante: txt(p.comprobante), observaciones: txt(p.observaciones) };
    var q2 = clonar(cuota);
    q2.estado = (saldo - monto) <= 0.01 ? 'PAGADA' : 'PARCIAL';
    var hist = alta(ctx, 'PAGOS', pago.id_pago, cuota.id_local + ' · ' + cuota.concepto + ' ' + cuota.periodo + ' · $' + monto)
      .concat(diff(ctx, 'CUOTAS', cuota.id_cuota, cuota, q2, ['estado']));
    return { upserts: [{ hoja: 'PAGOS', fila: pago }, { hoja: 'CUOTAS', fila: q2 }], historial: hist,
      mensaje: q2.estado === 'PAGADA' ? 'Pago registrado. La cuota quedó PAGADA.' : 'Pago parcial registrado. Saldo: $' + (saldo - monto) + '.' };
  }

  // Anular una cuota generada por error. Solo si no tiene pagos imputados (si los tiene, primero hay que resolver eso).
  function anularCuota(datos, p, ctx) {
    var cuota = buscar(datos, 'CUOTAS', txt(p.id_cuota));
    if (!cuota) throw new Error('No existe la cuota ' + p.id_cuota + '.');
    var conPagos = datos.pagos.some(function (pg) { return pg.id_cuota === cuota.id_cuota; });
    if (conPagos) throw new Error('La cuota ' + cuota.id_cuota + ' tiene pagos imputados: no se puede anular.');
    return { upserts: [], borrados: [{ hoja: 'CUOTAS', id: cuota.id_cuota }],
      historial: [{ fecha: ctx.ahora, usuario: ctx.usuario, entidad: 'CUOTAS', id: cuota.id_cuota, campo: '(anulada)', valor_anterior: cuota.id_local + ' · ' + cuota.concepto + ' ' + cuota.periodo + ' · $' + cuota.monto, valor_nuevo: txt(p.motivo) }],
      mensaje: 'Cuota anulada.' };
  }

  // ---------- MANTENIMIENTO ----------
  var CAMPOS_MANT = ['id_local', 'planta', 'fecha_reporte', 'tipo_falla', 'descripcion', 'prioridad', 'estado', 'quien_intervino', 'fecha_resolucion', 'costo', 'fotos', 'observaciones'];
  function guardarMantenimiento(datos, p, ctx) {
    var actual = p.id_mant ? buscar(datos, 'MANTENIMIENTO', txt(p.id_mant)) : null;
    if (p.id_mant && !actual) throw new Error('No existe la falla ' + p.id_mant + '.');
    var nuevo = actual ? clonar(actual) : { id_mant: siguienteId(datos.mantenimiento, 'id_mant', 'M'), estado: 'PENDIENTE', fecha_reporte: ctx.hoy };
    CAMPOS_MANT.forEach(function (c) { if (p[c] !== undefined) nuevo[c] = c === 'costo' ? (txt(p[c]) === '' ? '' : num(p[c])) : txt(p[c]); });
    if (nuevo.id_local !== 'COMUN' && !buscar(datos, 'LOCALES', nuevo.id_local)) throw new Error('No existe el local ' + nuevo.id_local + '.');
    if (nuevo.id_local !== 'COMUN') nuevo.planta = buscar(datos, 'LOCALES', nuevo.id_local).planta;
    if (!txt(nuevo.descripcion)) throw new Error('Falta la descripción de la falla.');
    enLista(nuevo.prioridad, PRIORIDADES, 'Prioridad');
    enLista(nuevo.estado, ESTADOS_MANT, 'Estado de la falla');
    if (datos.listas && datos.listas.tipos_falla) enLista(nuevo.tipo_falla, datos.listas.tipos_falla, 'Tipo de falla');
    exigirFecha(nuevo.fecha_reporte, 'Fecha de reporte');
    if (nuevo.estado === 'RESUELTO') {
      if (!txt(nuevo.quien_intervino)) throw new Error('Para marcarla RESUELTA indicá quién intervino.');
      if (!txt(nuevo.fecha_resolucion)) nuevo.fecha_resolucion = ctx.hoy;
      exigirFecha(nuevo.fecha_resolucion, 'Fecha de resolución');
    } else {
      nuevo.fecha_resolucion = '';
    }
    var hist = actual ? diff(ctx, 'MANTENIMIENTO', nuevo.id_mant, actual, nuevo, CAMPOS_MANT)
      : alta(ctx, 'MANTENIMIENTO', nuevo.id_mant, nuevo.id_local + ' · ' + nuevo.tipo_falla + ' · ' + nuevo.prioridad);
    return { upserts: [{ hoja: 'MANTENIMIENTO', fila: nuevo }], historial: hist, mensaje: actual ? 'Falla actualizada.' : 'Falla registrada.' };
  }

  // ---------- ALTA DE UNIDADES (dic-2026: carga dentro de la app) ----------
  var PREFIJOS = { 'Boletería': 'BOL', 'Local comercial': 'LOC', 'Depósito': 'DEP', 'Góndola': 'GON', 'Oficina': 'OFI', 'Encomiendas': 'ENC', 'Corta distancia': 'CD', 'Otro': 'OTR' };
  var PLANTAS_OK = ['PB', 'PA', 'EXT'];
  function idDeUnidad(categoria, numero) {
    var pref = PREFIJOS[categoria] || 'OTR';
    var n = sinAcentos(numero).toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    return n ? pref + '-' + n : '';
  }
  // Una zona del plano es de una sola unidad. Devuelve el error o null.
  function zonasValidas(datos, idLocal, zonas) {
    var lista = String(zonas || '').split(';').map(function (z) { return z.trim(); }).filter(Boolean);
    for (var i = 0; i < lista.length; i++) {
      var otro = datos.locales.filter(function (l) { return l.id_local !== idLocal && String(l.zonas || '').split(';').map(function (z) { return z.trim(); }).indexOf(lista[i]) >= 0; })[0];
      if (otro) return 'La zona ' + lista[i] + ' del plano ya es de ' + otro.nombre + ' (' + otro.id_local + '). Sacala de esa unidad primero.';
    }
    return null;
  }
  function crearLocal(datos, p, ctx) {
    var categoria = txt(p.categoria), numero = txt(p.numero);
    if (!categoria) throw new Error('Elegí la categoría.');
    if (datos.listas && datos.listas.categorias) enLista(categoria, datos.listas.categorias, 'Categoría');
    if (!numero) throw new Error('Falta el número (el que figura en el plano o en la puerta).');
    var id = idDeUnidad(categoria, numero);
    if (!id) throw new Error('El número tiene que tener al menos una letra o un dígito.');
    if (buscar(datos, 'LOCALES', id)) throw new Error('Ya existe la unidad ' + id + '. Buscala en la lista y editala.');
    var planta = txt(p.planta) || 'PB';
    enLista(planta, PLANTAS_OK, 'Planta');
    var nuevo = { id_local: id, nombre: txt(p.nombre) || (categoria + ' ' + numero), categoria: categoria, planta: planta, sector: txt(p.sector),
      zonas: txt(p.zonas), m2: num(p.m2), rubro: txt(p.rubro), estado: 'LIBRE', observaciones: txt(p.observaciones), activo: p.activo === false || p.activo === 'false' ? false : true };
    var ez = zonasValidas(datos, id, nuevo.zonas); if (ez) throw new Error(ez);
    return { upserts: [{ hoja: 'LOCALES', fila: nuevo }], historial: alta(ctx, 'LOCALES', id, nuevo.nombre), mensaje: 'Unidad ' + id + ' creada. Ya podés cargarle el contrato.', id: id };
  }

  // ---------- CUOTAS A MANO ----------
  function estadoCuota(monto, pagado) { return pagado <= 0.01 ? 'PENDIENTE' : (num(monto) - pagado <= 0.01 ? 'PAGADA' : 'PARCIAL'); }
  function pagadoDe(datos, idCuota, sin) {
    var s = 0; datos.pagos.forEach(function (pg) { if (pg.id_cuota === idCuota && pg.id_pago !== sin) s += num(pg.monto); }); return s;
  }
  function cargarCuota(datos, p, ctx) {
    var local = buscar(datos, 'LOCALES', txt(p.id_local));
    if (!local) throw new Error('No existe la unidad ' + p.id_local + '.');
    var periodo = txt(p.periodo); if (!esPeriodo(periodo)) throw new Error('Elegí el mes.');
    var concepto = enLista(txt(p.concepto) || 'ALQUILER', CONCEPTOS, 'Concepto');
    var monto = num(p.monto); if (!(monto > 0)) throw new Error('El monto tiene que ser mayor a cero.');
    var ya = datos.cuotas.filter(function (q) { return q.id_local === local.id_local && q.periodo === periodo && q.concepto === concepto; })[0];
    if (ya) throw new Error('Esa unidad ya tiene ' + concepto.toLowerCase() + ' de ' + periodo + ' (' + ya.id_cuota + '). Corregí el monto de esa cuota en vez de cargar otra.');
    var vig = contratoVigente(datos, local.id_local);
    var q = { id_cuota: siguienteId(datos.cuotas, 'id_cuota', 'Q'), id_contrato: vig ? vig.id_contrato : '', id_local: local.id_local, periodo: periodo, concepto: concepto,
      monto: monto, vencimiento: txt(p.vencimiento) ? exigirFecha(p.vencimiento, 'Vencimiento') : periodo + '-10', estado: 'PENDIENTE' };
    return { upserts: [{ hoja: 'CUOTAS', fila: q }], historial: alta(ctx, 'CUOTAS', q.id_cuota, local.id_local + ' · ' + concepto + ' ' + periodo + ' · $' + monto), mensaje: 'Cuota cargada.' };
  }
  function editarCuota(datos, p, ctx) {
    var cuota = buscar(datos, 'CUOTAS', txt(p.id_cuota));
    if (!cuota) throw new Error('No existe la cuota ' + p.id_cuota + '.');
    var q2 = clonar(cuota);
    if (p.monto !== undefined) q2.monto = num(p.monto);
    if (p.vencimiento !== undefined) q2.vencimiento = exigirFecha(p.vencimiento, 'Vencimiento');
    if (!(num(q2.monto) > 0)) throw new Error('El monto tiene que ser mayor a cero.');
    var pagado = pagadoDe(datos, cuota.id_cuota);
    if (pagado - num(q2.monto) > 0.01) throw new Error('Ya se cobraron $' + pagado + ' de esta cuota: el monto no puede ser menor.');
    q2.estado = estadoCuota(q2.monto, pagado);
    return { upserts: [{ hoja: 'CUOTAS', fila: q2 }], historial: diff(ctx, 'CUOTAS', q2.id_cuota, cuota, q2, ['monto', 'vencimiento', 'estado']), mensaje: 'Cuota corregida.' };
  }

  // ---------- ANULAR UN PAGO CARGADO MAL ----------
  function anularPago(datos, p, ctx) {
    var pago = buscar(datos, 'PAGOS', txt(p.id_pago));
    if (!pago) throw new Error('No existe el pago ' + p.id_pago + '.');
    if (!txt(p.motivo)) throw new Error('Escribí por qué se anula (queda en el historial).');
    var upserts = [], hist = [{ fecha: ctx.ahora, usuario: ctx.usuario, entidad: 'PAGOS', id: pago.id_pago, campo: '(anulado)',
      valor_anterior: pago.id_local + ' · ' + pago.fecha + ' · $' + pago.monto + ' · ' + pago.medio, valor_nuevo: txt(p.motivo) }];
    var cuota = buscar(datos, 'CUOTAS', pago.id_cuota);
    if (cuota) {
      var q2 = clonar(cuota); q2.estado = estadoCuota(q2.monto, pagadoDe(datos, cuota.id_cuota, pago.id_pago));
      if (q2.estado !== cuota.estado) { upserts.push({ hoja: 'CUOTAS', fila: q2 }); hist = hist.concat(diff(ctx, 'CUOTAS', q2.id_cuota, cuota, q2, ['estado'])); }
    }
    return { upserts: upserts, borrados: [{ hoja: 'PAGOS', id: pago.id_pago }], historial: hist, mensaje: 'Pago anulado. La cuota volvió a quedar con saldo.' };
  }

  // ---------- IMPORTAR LA PLANILLA DE COBRANZAS DEL MES ----------
  // La app lee el Excel en el navegador, arma las filas y la persona confirma a qué unidad va cada una.
  // Acá se escribe: una cuota de ALQUILER ("todo concepto") por unidad y mes con el TOTAL facturado, y un pago por
  // cada medio con monto. Se puede volver a importar el mismo archivo: lo que ya está no se duplica.
  function sinAcentos(s) {
    var de = 'ÁÀÄÂáàäâÉÈËÊéèëêÍÌÏÎíìïîÓÒÖÔóòöôÚÙÜÛúùüûÑñ', a = 'AAAAaaaaEEEEeeeeIIIIiiiiOOOOooooUUUUuuuuNn';
    return String(s === undefined || s === null ? '' : s).replace(/[ÁÀÄÂáàäâÉÈËÊéèëêÍÌÏÎíìïîÓÒÖÔóòöôÚÙÜÛúùüûÑñ]/g, function (c) { return a.charAt(de.indexOf(c)); });
  }
  function normTexto(s) { return sinAcentos(s).toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim().replace(/\s+/g, ' '); }
  function claveAlias(numero, nombre) { return normTexto(numero) + '|' + normTexto(nombre); }
  function importarCobranzas(datos, p, ctx) {
    var periodo = txt(p.periodo); if (!esPeriodo(periodo)) throw new Error('Elegí el mes que corresponde a la planilla.');
    var filas = p.filas || [];
    if (!filas.length) throw new Error('No hay filas para importar.');
    var medios = datos.listas && datos.listas.medios_pago;
    var upserts = [], hist = [], avisos = [];
    var cuotasNuevas = [], pagosNuevos = [], aliasNuevos = {};
    var nCuotas = 0, nCuotasAct = 0, nPagos = 0, nRepetidos = 0;
    var tocadas = {};   // cuotas de meses anteriores que reciben un excedente
    var vistas = {};
    filas.forEach(function (f, i) {
      var ref = 'Fila ' + (i + 1) + (f.texto ? ' (' + f.texto + ')' : '');
      var local = buscar(datos, 'LOCALES', txt(f.id_local));
      if (!local) throw new Error(ref + ': no existe la unidad ' + f.id_local + '.');
      if (vistas[local.id_local]) throw new Error(ref + ': la unidad ' + local.id_local + ' aparece dos veces en el envío.');
      vistas[local.id_local] = true;
      var total = num(f.total);
      if (!(total > 0)) throw new Error(ref + ': el total facturado tiene que ser mayor a cero.');
      var todas = datos.cuotas.concat(cuotasNuevas);
      var cuota = todas.filter(function (q) { return q.id_local === local.id_local && q.periodo === periodo && q.concepto === 'ALQUILER'; })[0];
      var pagado = cuota ? pagadoDe(datos, cuota.id_cuota) : 0;
      var vig = contratoVigente(datos, local.id_local);
      var q2;
      if (!cuota) {
        q2 = { id_cuota: siguienteId(todas, 'id_cuota', 'Q'), id_contrato: vig ? vig.id_contrato : '', id_local: local.id_local, periodo: periodo, concepto: 'ALQUILER', monto: total, vencimiento: periodo + '-10', estado: 'PENDIENTE' };
        cuotasNuevas.push(q2); nCuotas++;
        hist = hist.concat(alta(ctx, 'CUOTAS', q2.id_cuota, local.id_local + ' · ALQUILER ' + periodo + ' · $' + total + ' (importada)'));
      } else {
        q2 = clonar(cuota);
        if (Math.abs(num(cuota.monto) - total) > 0.01) {
          q2.monto = Math.max(total, pagado);
          if (pagado > total + 0.01) avisos.push(local.id_local + ': ya tenía cobrados $' + pagado + ', más que el total de la planilla ($' + total + '). Se dejó el monto en lo cobrado.');
          nCuotasAct++;
        }
      }
      var cobradoAhora = pagado, yaUsados = {};
      // Otras cuotas de la unidad con saldo (de meses anteriores primero): ahí va lo que se paga de más (deuda vieja)
      var otras = datos.cuotas.filter(function (q) { return q.id_local === local.id_local && q.id_cuota !== q2.id_cuota && q.estado !== 'PAGADA'; })
        .sort(function (a, b) { return a.periodo < b.periodo ? -1 : a.periodo > b.periodo ? 1 : 0; });
      function saldoCon(q) { return num(q.monto) - pagadoDe(datos, q.id_cuota) - pagosNuevos.filter(function (x) { return x.id_cuota === q.id_cuota; }).reduce(function (s, x) { return s + num(x.monto); }, 0); }
      function nuevoPago(cuotaDestino, monto, fecha, medio, marca, nota) {
        var x = { id_pago: siguienteId(datos.pagos.concat(pagosNuevos), 'id_pago', 'P'), id_cuota: cuotaDestino.id_cuota, id_local: local.id_local, fecha: fecha, monto: Math.round(monto * 100) / 100, medio: medio,
          comprobante: '', observaciones: txt(f.texto) + nota + ' ' + marca };
        pagosNuevos.push(x); nPagos++;
        hist = hist.concat(alta(ctx, 'PAGOS', x.id_pago, local.id_local + ' · ' + cuotaDestino.concepto + ' ' + cuotaDestino.periodo + ' · $' + x.monto + ' (importado)'));
      }
      (f.pagos || []).forEach(function (pg) {
        var monto = num(pg.monto); if (!(monto > 0)) return;
        var medio = txt(pg.medio);
        if (medios) enLista(medio, medios, ref + ' · medio de pago');
        var fecha = txt(pg.fecha) || (periodo + '-10');
        exigirFecha(fecha, ref + ' · fecha de pago');
        // Reimportar no duplica. Cada pago importado lleva una marca [imp …] con su origen (mes, fecha, medio, monto y
        // número de repetición: dos empresas que comparten la boletería pueden pagar lo mismo el mismo día).
        var clave = fecha + '|' + monto.toFixed(2) + '|' + medio;
        yaUsados[clave] = (yaUsados[clave] || 0) + 1;
        var marca = '[imp ' + periodo + ' ' + fecha + ' ' + medio + ' ' + monto.toFixed(2) + ' #' + yaUsados[clave] + ']';
        var conMarca = datos.pagos.some(function (x) { return x.id_local === local.id_local && String(x.observaciones || '').indexOf(marca) >= 0; });
        // Pagos cargados antes de existir la marca (carga inicial): se reconocen por fecha, monto y medio en la cuota del mes
        var viejos = datos.pagos.filter(function (x) { return x.id_cuota === q2.id_cuota && x.fecha === fecha && Math.abs(num(x.monto) - monto) < 0.01 && x.medio === medio && String(x.observaciones || '').indexOf('[imp ') < 0; }).length;
        if (conMarca || yaUsados[clave] <= viejos) { nRepetidos++; return; }
        var disponible = Math.max(0, num(q2.monto) - cobradoAhora);
        var aEste = Math.min(monto, disponible), resto = Math.round((monto - aEste) * 100) / 100;
        if (aEste > 0.01) { nuevoPago(q2, aEste, fecha, medio, marca, ''); cobradoAhora += aEste; }
        for (var k = 0; k < otras.length && resto > 0.01; k++) {
          var sal = saldoCon(otras[k]); if (sal <= 0.01) continue;
          var parte = Math.min(resto, sal);
          nuevoPago(otras[k], parte, fecha, medio, marca, ' · a cuenta de ' + otras[k].periodo);
          resto = Math.round((resto - parte) * 100) / 100;
          var o2 = tocadas[otras[k].id_cuota] || (tocadas[otras[k].id_cuota] = clonar(otras[k]));
          o2.estado = estadoCuota(o2.monto, num(o2.monto) - saldoCon(otras[k]));
        }
        if (resto > 0.01) {
          avisos.push(local.id_local + ': pagó $' + monto + ' (' + medio + ') y no había más deuda donde imputarlo: quedan $' + resto + ' a favor sin cargar.');
        } else if (aEste < monto - 0.01) {
          avisos.push(local.id_local + ': pagó $' + monto + ' (' + medio + '), más que lo facturado en el mes; el excedente se imputó a cuotas anteriores impagas.');
        }
      });
      q2.estado = estadoCuota(q2.monto, cobradoAhora);
      if (!cuota || JSON.stringify(cuota) !== JSON.stringify(q2)) {
        var enNuevas = cuotasNuevas.indexOf(q2) >= 0;
        if (!enNuevas) { upserts.push({ hoja: 'CUOTAS', fila: q2 }); hist = hist.concat(diff(ctx, 'CUOTAS', q2.id_cuota, cuota, q2, ['monto', 'estado'])); }
      }
      [].concat(f.alias || []).forEach(function (k) { if (txt(k)) aliasNuevos[txt(k)] = local.id_local; });
    });
    Object.keys(tocadas).forEach(function (id) {
      var antes = buscar(datos, 'CUOTAS', id);
      if (antes && antes.estado !== tocadas[id].estado) { upserts.push({ hoja: 'CUOTAS', fila: tocadas[id] }); hist = hist.concat(diff(ctx, 'CUOTAS', id, antes, tocadas[id], ['estado'])); }
    });
    cuotasNuevas.forEach(function (q) { upserts.push({ hoja: 'CUOTAS', fila: q }); });
    pagosNuevos.forEach(function (x) { upserts.push({ hoja: 'PAGOS', fila: x }); });
    Object.keys(aliasNuevos).forEach(function (k) {
      var ya = buscar(datos, 'ALIAS_COBRANZAS', k);
      if (!ya || ya.id_local !== aliasNuevos[k]) upserts.push({ hoja: 'ALIAS_COBRANZAS', fila: { texto: k, id_local: aliasNuevos[k], fecha: ctx.hoy } });
    });
    var partes = [];
    if (nCuotas) partes.push(nCuotas + (nCuotas === 1 ? ' cuota nueva' : ' cuotas nuevas'));
    if (nCuotasAct) partes.push(nCuotasAct + (nCuotasAct === 1 ? ' cuota corregida' : ' cuotas corregidas'));
    partes.push(nPagos + (nPagos === 1 ? ' pago cargado' : ' pagos cargados'));
    if (nRepetidos) partes.push(nRepetidos + ' ya estaban (no se duplicaron)');
    return { upserts: upserts, historial: hist, avisos: avisos, mensaje: 'Cobranzas de ' + periodo + ': ' + partes.join(', ') + '.' + (avisos.length ? ' Revisá ' + avisos.length + ' aviso(s).' : '') };
  }

  // Aplica un resultado sobre `datos` en memoria (lo usa el modo demo y el backend antes de responder)
  function aplicar(datos, resultado) {
    (resultado.borrados || []).forEach(function (b) {
      var key = HOJA_A_KEY[b.hoja], clave = CLAVES[b.hoja];
      datos[key] = datos[key].filter(function (f) { return f[clave] !== b.id; });
    });
    resultado.upserts.forEach(function (u) {
      var key = HOJA_A_KEY[u.hoja], clave = CLAVES[u.hoja], arr = datos[key] || (datos[key] = []);
      var idx = -1;
      for (var i = 0; i < arr.length; i++) if (arr[i][clave] === u.fila[clave]) { idx = i; break; }
      if (idx >= 0) arr[idx] = u.fila; else arr.push(u.fila);
    });
    resultado.historial.forEach(function (h) { datos.historial.push(h); });
    return datos;
  }

  var ACCIONES = { guardarLocal: guardarLocal, crearLocal: crearLocal, guardarContrato: guardarContrato, generarCuotas: generarCuotas, cargarCuota: cargarCuota, editarCuota: editarCuota,
    registrarPago: registrarPago, anularPago: anularPago, anularCuota: anularCuota, importarCobranzas: importarCobranzas, guardarMantenimiento: guardarMantenimiento };

  return {
    CLAVES: CLAVES, HOJA_A_KEY: HOJA_A_KEY, ACCIONES: ACCIONES,
    ESTADOS_LOCAL: ESTADOS_LOCAL, ESTADOS_CONTRATO: ESTADOS_CONTRATO, ESTADOS_CUOTA: ESTADOS_CUOTA, PRIORIDADES: PRIORIDADES, ESTADOS_MANT: ESTADOS_MANT, CONCEPTOS: CONCEPTOS,
    hoyISO: hoyISO, ahoraISO: ahoraISO, PREFIJOS: PREFIJOS, idDeUnidad: idDeUnidad, normTexto: normTexto, claveAlias: claveAlias, estadoCuota: estadoCuota, num: num, txt: txt, siguienteId: siguienteId, contratoVigente: contratoVigente, saldoCuota: saldoCuota, aplicar: aplicar,
    ejecutar: function (accion, datos, payload, ctx) {
      if (!ACCIONES[accion]) throw new Error('Acción desconocida: ' + accion);
      return ACCIONES[accion](datos, payload || {}, ctx);
    }
  };
})();
