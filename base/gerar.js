// Gera base/es.json e base/rj.json (mudam raramente). Uso: node gerar.js <pasta com es/bairros.json e es/ruas.json do OpenStreetMap> <regioes.json atual>
const fs = require('fs'), [, , B, R] = process.argv, fonte = fs.readFileSync(__dirname + '/../atualizar.js', 'utf8');
const { norm, rua } = eval('(()=>{' + fonte.match(/const norm = .*\nconst rua = .*\n/)[0] + 'return{norm,rua}})()');
const rd = f => JSON.parse(fs.readFileSync(`${B}/es/${f}.json`)).elements, pos = e => (e.center ? [e.center.lat, e.center.lon] : [e.lat, e.lon]);
const bairros = {}, cidades = {}, ruas = {};
for (const e of rd('bairros')) {
  const t = e.tags, n = norm(t.name), city = /city|town/.test(t.place || '') || t.admin_level === '8';
  if (city) { if (!(n in cidades) || e.type === 'node') cidades[n] = pos(e) } else (bairros[n] ??= []).push(pos(e));
}
for (const e of rd('ruas')) { const n = rua(e.tags.name); (Object.hasOwn(ruas, n) ? ruas[n] : ruas[n] = []).push(pos(e)) }
fs.writeFileSync(__dirname + '/es.json', JSON.stringify({ fonte: '© colaboradores do OpenStreetMap (ODbL)', bairros, cidades, ruas }));
fs.writeFileSync(__dirname + '/rj.json', JSON.stringify(JSON.parse(fs.readFileSync(R)).regioes.map(({ roubos, ...d }) => d)));
