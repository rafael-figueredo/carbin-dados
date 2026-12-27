// Gera base/bairros.json (bairros do IBGE, Censo 2022) e base/cobertura.json (onde há dado de roubo).
// Uso: node bairros.js <pasta com RS/, MG/ (shapefiles) e uf/ (limites em GeoJSON, servicodados.ibge.gov.br)>
const fs = require('fs'), ler = require('./shp.js'), P = process.argv[2];
const area = r => { let a = 0; const k = 111.32 * Math.cos(r[0][1] * Math.PI / 180); for (let i = 1; i < r.length; i++) a += (r[i - 1][0] * r[i][1] - r[i][0] * r[i - 1][1]) * k * 110.6; return Math.abs(a / 2) };
/// Douglas-Peucker com tolerância em graus.
const simples = (r, t) => {
  const usa = new Uint8Array(r.length), pilha = [[0, r.length - 1]]; usa[0] = usa[r.length - 1] = 1;
  // O anel começa e termina no mesmo ponto: divide no ponto mais longe.
  let m = 0, d = -1; r.forEach((p, i) => { const x = Math.hypot(p[0] - r[0][0], p[1] - r[0][1]); if (x > d) { d = x; m = i } }); usa[m] = 1; pilha.splice(0, 1, [0, m], [m, r.length - 1]);
  while (pilha.length) {
    const [a, b] = pilha.pop(), dx = r[b][0] - r[a][0], dy = r[b][1] - r[a][1], L = Math.hypot(dx, dy); let k = -1, mx = t;
    for (let i = a + 1; i < b; i++) { const e = L ? Math.abs(dy * (r[i][0] - r[a][0]) - dx * (r[i][1] - r[a][1])) / L : Math.hypot(r[i][0] - r[a][0], r[i][1] - r[a][1]); if (e > mx) { mx = e; k = i } }
    if (k >= 0) { usa[k] = 1; pilha.push([a, k], [k, b]) }
  }
  return r.filter((_, i) => usa[i]);
};
const arred = (r, c) => r.map(p => p.map(x => +x.toFixed(c)));
const bairros = [];
for (const uf of ['RS', 'MG']) {
  const f = fs.readdirSync(`${P}/${uf}`).find(x => x.endsWith('.shp')).slice(0, -4);
  for (const { campos: c, aneis } of ler(`${P}/${uf}/${f}`)) bairros.push({
    uf, municipio: c.NM_MUN, nome: c.NM_BAIRRO, km2: +aneis.reduce((t, r) => t + area(r), 0).toFixed(2),
    aneis: aneis.filter(r => area(r) > 0.02).map(r => arred(simples(r, 0.0001), 5)) });
}
fs.writeFileSync(__dirname + '/bairros.json', JSON.stringify({ fonte: 'IBGE, Censo 2022', bairros: bairros.filter(b => b.aneis.length) }));
const cobertura = [];
for (const f of ['35', '32', '33', '15', '31', '43', 'manaus']) for (const x of JSON.parse(fs.readFileSync(`${P}/uf/${f}.json`)).features) {
  const g = x.geometry; for (const p of g.type === 'Polygon' ? [g.coordinates] : g.coordinates) cobertura.push(arred(p[0], 3));
}
fs.writeFileSync(__dirname + '/cobertura.json', JSON.stringify(cobertura));
console.log('bairros', bairros.length, 'cobertura', cobertura.map(r => r.length).join());
