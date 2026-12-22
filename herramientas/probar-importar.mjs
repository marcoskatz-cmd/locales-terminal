// Prueba el lector de cobranzas (importar.js) contra la planilla real ya volcada a JSON y mide cuántas filas
// asigna solo y si coinciden con la carga inicial (hecha a mano con importar-alquileres.py).
// Uso: node herramientas/probar-importar.mjs <cobranzas.json> [mock/datos.json]
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const ctx = { module: undefined, console };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(new URL('../reglas.js', import.meta.url), 'utf8') + ';this.REGLAS=REGLAS;', ctx);
vm.runInContext(fs.readFileSync(new URL('../importar.js', import.meta.url), 'utf8') + ';this.IMPORTAR=IMPORTAR;', ctx);
const { IMPORTAR: IMP0 } = ctx;
const IMPORTAR = Object.assign({}, IMP0, { tokens: s => JSON.parse(JSON.stringify(IMP0.tokens(s))) });

// tokens
assert.deepEqual(IMPORTAR.tokens('48- 49- 50- 51- 52- 53').sort(), ['48', '49', '50', '51', '52', '53'].sort());
assert.deepEqual(IMPORTAR.tokens('41 A - 41 B'), ['41A', '41B']);
assert.deepEqual(IMPORTAR.tokens('53 a 44').length, 10);
assert.deepEqual(IMPORTAR.tokens('10a&b'), ['10A', '10B']);
assert.equal(IMPORTAR.mesDeHoja('AGOSTO'), 8);
assert.equal(IMPORTAR.mesDeHoja('Set 2026'), 9);

const fix = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const datos = JSON.parse(fs.readFileSync(process.argv[3] || new URL('../mock/datos.json', import.meta.url), 'utf8'));
datos.alias = [];
let total = 0, solas = 0, bien = 0, mal = [], sin = [];
for (const [hoja, { aoa, merges }] of Object.entries(fix)) {
  const r = IMPORTAR.leerHoja(IMPORTAR.rellenarCombinadas(aoa, merges));
  assert.equal(r.ok, true, hoja + ': ' + r.error);
  const per = '2026-' + String(IMPORTAR.mesDeHoja(hoja)).padStart(2, '0');
  const prop = IMPORTAR.proponer(r.filas, datos);
  for (const f of prop) {
    if (f.omitir) continue;
    total++;
    // verdad: la cuota de ese mes cuyo monto es el total de la fila
    const q = datos.cuotas.filter(c => c.periodo === per && Math.abs(c.monto - f.total) < 0.01);
    const ids = [...new Set(q.map(c => c.id_local))];
    if (!f.id_local) { sin.push(`${hoja} · ${f.numero} · ${f.nombre} (${f.como}; candidatas ${(f.candidatas || []).join(',')})`); continue; }
    solas++;
    if (!ids.length || ids.includes(f.id_local)) bien++; else mal.push(`${hoja} · ${f.numero} · ${f.nombre} → ${f.id_local} (${f.como}); carga inicial: ${ids.join(',')}`);
  }
}
console.log(`filas ${total} · asignadas solas ${solas} · coinciden con la carga inicial ${bien} · distintas ${mal.length} · a elegir ${sin.length}`);
console.log('DISTINTAS:\n  ' + mal.slice(0, 30).join('\n  '));
console.log('A ELEGIR:\n  ' + sin.slice(0, 40).join('\n  '));
