// Refaz os dados do Carbin a partir das fontes públicas. Uso: node atualizar.js [pasta com downloads já feitos]
// Nada pessoal é guardado: só o lugar, a contagem de dia e de noite e o período.
// Se uma fonte falhar ou vier estranha, o arquivo anterior fica como está e o programa termina com erro.
const { spawn, execFileSync } = require('child_process'), fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const CACHE = process.argv[2], TMP = CACHE || fs.mkdtempSync(path.join(os.tmpdir(), 'carbin-')), SAIDA = path.join(__dirname, 'dados');
const hoje = new Date().toISOString().slice(0, 10), base = f => JSON.parse(fs.readFileSync(path.join(__dirname, 'base', f)));
const antes = fs.existsSync(SAIDA + '/versao.json') ? JSON.parse(fs.readFileSync(SAIDA + '/versao.json')) : { arquivos: {}, periodos: {} };

/// Site fora do ar ou que não respondeu: a próxima rodada tenta de novo, sem alarme.
class ForaDoAr extends Error {}
const curl = (args, url) => {
  try { return execFileSync('curl', ['-fsSL', '--connect-timeout', '20', '--retry', '2', '--retry-delay', '10', '-A', 'carbin-dados/1.0', ...args, url], { stdio: ['ignore', 'pipe', 'ignore'] }).toString() }
  catch (e) { throw Object.assign(new ForaDoAr(`${new URL(url).host} não respondeu (curl ${e.status})`), { http: e.status === 22 }) }
};
function baixar(nome, url, extra = []) {
  const f = path.join(TMP, nome);
  if (fs.existsSync(f)) return f;
  curl(['-m', '400', '-o', f, ...extra], url);
  return f;
}

/// Tamanho e data do arquivo no site, para saber se mudou sem baixar.
const cabecalho = url => {
  const h = curl(['-I', '-m', '40'], url).toLowerCase(), g = n => [...h.matchAll(new RegExp(`^${n}: *(.+?)\\s*$`, 'gm'))].pop()?.[1];
  return { bytes: +g('content-length'), data: g('last-modified') || g('etag') || '' };
};
/// O site da SSP-SP é lento para quem está fora do Brasil: baixa em pedaços ao mesmo tempo.
async function baixarGrande(nome, url, bytes) {
  const f = path.join(TMP, nome); if (CACHE && fs.existsSync(f)) return f;
  if (!(bytes > 1e6)) throw Error(`${nome}: tamanho desconhecido`);
  const n = 6, passo = Math.ceil(bytes / n), t = Date.now();
  await Promise.all([...Array(n).keys()].map(i => new Promise((ok, no) => {
    const fim = Math.min(bytes, (i + 1) * passo) - 1;
    spawn('curl', ['-fsSL', '--connect-timeout', '20', '--retry', '3', '--retry-delay', '5', '--retry-all-errors', '-m', '240', '-A', 'carbin-dados/1.0', '-r', `${i * passo}-${fim}`, '-o', `${f}.${i}`, url], { stdio: 'ignore' })
      .on('close', c => c || !fs.existsSync(`${f}.${i}`) || fs.statSync(`${f}.${i}`).size !== fim - i * passo + 1 ? no(new ForaDoAr(`${nome}: pedaço ${i} falhou (curl ${c})`)) : ok()).on('error', no);
  })));
  const s = fs.openSync(f, 'w'); for (let i = 0; i < n; i++) { fs.writeSync(s, fs.readFileSync(`${f}.${i}`)); fs.rmSync(`${f}.${i}`) } fs.closeSync(s);
  console.log(nome, Math.round(bytes / 1e6), 'MB em', Math.round((Date.now() - t) / 1000), 's');
  return f;
}

// ---- Períodos: meses contados desde o ano 0; a janela é sempre de 12 meses completos.
const mesTexto = m => `${Math.floor(m / 12)}-${String(m % 12 + 1).padStart(2, '0')}`;
function janela(porMes) {
  const agora = +hoje.slice(0, 4) * 12 + +hoje.slice(5, 7) - 1;
  const meses = [...porMes.keys()].filter(m => m < agora).sort((a, b) => b - a);
  // Datas soltas ou um mês ainda incompleto não contam como último mês.
  const comuns = meses.slice(0, 14).map(m => porMes.get(m)).sort((a, b) => a - b), mediana = comuns[comuns.length >> 1];
  const fim = meses.find(m => porMes.get(m) >= mediana * 0.5);
  for (let m = fim - 11; m <= fim; m++) if (!porMes.get(m)) throw Error(`falta o mês ${mesTexto(m)}`);
  return { ini: fim - 11, fim };
}
const recorte = (lista, mes) => {
  const n = new Map(); for (const x of lista) n.set(mes(x), (n.get(mes(x)) || 0) + 1);
  const j = janela(n); return { j, itens: lista.filter(x => mes(x) >= j.ini && mes(x) <= j.fim) };
};
function conferir(fonte, total, j, min, max) {
  const a = antes.periodos[fonte];
  if (a) {
    if (mesTexto(j.fim) < a.fim) throw Error(`${fonte}: o período voltou de ${a.fim} para ${mesTexto(j.fim)}`);
    if (total < a.total * min || total > a.total * max) throw Error(`${fonte}: ${total} roubos, contra ${a.total} antes`);
  }
  return { inicio: mesTexto(j.ini), fim: mesTexto(j.fim), total };
}

// ---- São Paulo: planilhas da SSP-SP, com a coordenada de cada boletim.
const dec = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const ler = (f, p, tag, cb) => new Promise((ok, no) => {
  const u = spawn('unzip', ['-p', f, p]), fim = `</${tag}>`; let b = ''; u.stdout.setEncoding('utf8');
  u.stdout.on('data', d => { b += d; let i = 0, j; while ((j = b.indexOf(fim, i)) >= 0) { cb(b.slice(i, j)); i = j + fim.length } b = b.slice(i) });
  u.on('close', c => c ? no(Error(`unzip ${p}: ${c}`)) : ok()); u.on('error', no);
});
const col = r => { let n = 0; for (const c of r) { const k = c.charCodeAt(0); if (k < 65) break; n = n * 26 + k - 64 } return n - 1 };
async function planilha(f) {
  const ss = [], out = [], vistos = new Set();
  await ler(f, 'xl/sharedStrings.xml', 'si', s => { ss.push(dec([...s.matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map(m => m[1]).join(''))) });
  const abas = execFileSync('unzip', ['-Z1', f]).toString().split(/\s+/).filter(x => /worksheets\/sheet/.test(x));
  for (const aba of abas) {
    let H = null;
    await ler(f, aba, 'row', r => {
      const v = [], re = /<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>(.*?)<\/c>)/gs; let m;
      while (m = re.exec(r)) { const x = /<v>([^<]*)<\/v>/.exec(m[3] || ''); if (x) v[col(m[1])] = /t="s"/.test(m[2]) ? ss[+x[1]] : x[1] }
      if (!H) { if (v.includes('LATITUDE')) { H = {}; v.forEach((n, i) => H[n] = i) } return }
      const g = n => v[H[n]], nat = (g('NATUREZA_APURADA') || '').toUpperCase();
      const t = /LATROC/.test(nat) ? 3 : /^ROUBO/.test(nat) ? (/VE[IÍ]CULO/.test(nat) ? 2 : 1) : 0; if (!t) return;
      const la = +String(g('LATITUDE')).replace(',', '.'), lo = +String(g('LONGITUDE')).replace(',', '.');
      if (!(la < -19.7 && la > -25.4 && lo < -44 && lo > -53.2)) return;
      const id = g('NOME_DELEGACIA') + g('NUM_BO') + g('ANO_BO') + t; if (vistos.has(id)) return; vistos.add(id);
      const dia = +g('DATA_OCORRENCIA_BO'), h = g('HORA_OCORRENCIA_BO'); let hora = -1; if (!dia) return;
      if (h !== undefined && !isNaN(+h)) hora = Math.floor((+h % 1) * 24 + 1e-6); else if (/^\d\d?:/.test(h || '')) hora = parseInt(h);
      else { const p = g('DESC_PERIODO') || ''; hora = /madrug/i.test(p) ? 3 : /noite/i.test(p) ? 21 : /tarde/i.test(p) ? 15 : /manh/i.test(p) ? 9 : -1 }
      const d = new Date((dia - 25569) * 864e5);
      out.push([la, lo, hora, d.getUTCFullYear() * 12 + d.getUTCMonth()]);
    });
    if (!H && !out.length) continue;
  }
  if (!out.length) throw Error('planilha sem roubos: ' + f);
  return out;
}
const urlSP = a => `https://www.ssp.sp.gov.br/assets/estatistica/transparencia/spDados/SPDadosCriminais_${a}.xlsx`;
/// As duas planilhas mais novas; em janeiro a do ano novo ainda não existe.
function planilhasSP() {
  const ano = +hoje.slice(0, 4), ver = a => ({ ano: a, ...cabecalho(urlSP(a)) });
  try { return [ver(ano - 1), ver(ano)] } catch (e) { if (!e.http) throw e; return [ver(ano - 2), ver(ano - 1)] }
}
async function saoPaulo(planilhas) {
  const partes = [];
  for (const p of planilhas) partes.push(await planilha(await baixarGrande(`ssp${p.ano}.xlsx`, urlSP(p.ano), p.bytes)));
  const { j, itens } = recorte(partes.flat(), x => x[3]);
  return { periodo: conferir('sp', itens.length, j, 0.7, 1.4), pontos: itens.map(x => [x[0], x[1], x[2]]) };
}

// ---- Espírito Santo: o boletim só traz rua e bairro, que viram um trecho daquela rua no bairro.
const norm = s => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const rua = s => norm(s).replace(/^(AVENIDA|AV|RUA|R|RODOVIA|ROD|TRAVESSA|TV|ALAMEDA|AL|PRACA|PCA|ESTRADA|EST|BECO|LADEIRA|ESCADARIA|VIA)\b\.? */, '').replace(/^(DR|DOUTOR|PROF|PROFESSOR|PROFESSORA|GOV|GOVERNADOR|PRES|PRESIDENTE|CEL|CORONEL) /, '');
const km = (a, b) => Math.hypot((a[0] - b[0]) * 111.2, (a[1] - b[1]) * 104.5);
const arquivosES = [
  ['pessoa', '9815cc60-37c1-49c7-8be0-d72f54a456e6/resource/c16c37b7-6b3e-4bd0-8462-eb39a4a0f24a/download/roubo-a-pessoa.csv'],
  ['veiculo', 'd3f44a72-d901-4f80-820e-56f47aaa474e/resource/1e1e7861-c433-4e86-9e18-64250776b22b/download/roubo-de-veiculo.csv'],
  ['celular', '356fa62d-7aa9-49a4-bc3c-62d46f078f92/resource/1625ba2d-8020-4d65-b982-a28c65806e18/download/roubo-celular.csv'],
].map(([f, u]) => [f, 'https://dados.es.gov.br/dataset/' + u]);
/// O site do ES não informa a data do arquivo e pede 10 s entre os acessos.
async function resumosES() {
  const out = [];
  for (const [f, url] of arquivosES) {
    if (out.length && !CACHE) await new Promise(ok => setTimeout(ok, 10_000));
    out.push(crypto.createHash('sha256').update(fs.readFileSync(baixar(`es-${f}.csv`, url))).digest('hex').slice(0, 16));
  }
  return out;
}
function espiritoSanto() {
  const { bairros, cidades, ruas } = base('es.json'), vistos = new Set(), linhas = [];
  for (const [f, url] of arquivosES) {
    const L = fs.readFileSync(baixar(`es-${f}.csv`, url)).toString('latin1').split(/\r?\n/), H = L[0].split(';').map(norm);
    const c = ['DATA DO FATO', 'HORA DO FATO', 'MUNICIPIO', 'BAIRRO', 'LOGRADOURO'].map(n => { const i = H.indexOf(n); if (i < 0) throw Error(`es: sem a coluna ${n} em ${f}`); return i });
    for (const x of L.slice(1)) {
      const v = x.split(';'), d = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec((v[c[0]] || '').trim());
      if (!d || vistos.has(v[0])) continue; vistos.add(v[0]);
      linhas.push([+d[3] * 12 + +d[2] - 1, v[c[1]], v[c[2]], v[c[3]], v[c[4]]]);
    }
  }
  const { j, itens } = recorte(linhas, x => x[0]), pontos = []; let vez = 0;
  for (const [, h, m, b, l] of itens) {
    const cc = cidades[norm(m)], bb = (bairros[norm(b)] || []).filter(p => cc && km(p, cc) < 30).sort((p, q) => km(p, cc) - km(q, cc))[0]; if (!bb) continue;
    const w = (ruas[rua(l)] || []).filter(p => km(p, bb) < 2); if (!w.length) continue;
    const p = w[vez++ % w.length]; pontos.push([p[0], p[1], parseInt(h) >= 0 ? parseInt(h) : 21]);
  }
  return { periodo: conferir('es', pontos.length, j, 0.5, 2), pontos };
}

/// 10 bytes por lugar: latitude e longitude × 100.000 (Int32), roubos de dia e de noite (UInt8), em ordem de latitude.
function binario(pontos) {
  const pts = new Map();
  for (const [la, lo, h] of pontos) { const k = la.toFixed(4) + ',' + lo.toFixed(4), c = pts.get(k) || [la, lo, 0, 0]; c[h >= 6 && h < 18 ? 2 : 3]++; pts.set(k, c) }
  const P = [...pts.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]), bin = Buffer.alloc(P.length * 10);
  P.forEach((p, i) => { bin.writeInt32LE(Math.round(p[0] * 1e5), i * 10); bin.writeInt32LE(Math.round(p[1] * 1e5), i * 10 + 4); bin[i * 10 + 8] = Math.min(255, p[2]); bin[i * 10 + 9] = Math.min(255, p[3]) });
  return bin;
}

// ---- Rio de Janeiro: total de roubos de rua e de veículo por delegacia (ISP-RJ).
function rio() {
  const L = fs.readFileSync(baixar('rj_cisp.csv', 'https://www.ispdados.rj.gov.br/Arquivos/BaseDPEvolucaoMensalCisp.csv')).toString('latin1').split(/\r?\n/).map(l => l.replace(/"/g, '').split(';'));
  const I = n => { const i = L[0].indexOf(n); if (i < 0) throw Error('rj: sem a coluna ' + n); return i }, [a, m, r, v] = ['ano', 'mes', 'roubo_rua', 'roubo_veiculo'].map(I);
  const { j, itens } = recorte(L.slice(1).filter(x => +x[a]), x => +x[a] * 12 + +x[m] - 1), S = {};
  for (const x of itens) S[x[0]] = (S[x[0]] || 0) + +x[r] + +x[v];
  const regioes = base('rj.json').filter(d => d.dp in S).map(d => ({ dp: d.dp, municipio: d.municipio, roubos: S[d.dp], km2: d.km2, aneis: d.aneis }));
  const periodo = conferir('rj', regioes.reduce((t, d) => t + d.roubos, 0), j, 0.6, 1.6);
  if (regioes.length < 130) throw Error(`rj: só ${regioes.length} delegacias`);
  return { periodo, texto: JSON.stringify({ fonte: 'ISP-RJ', inicio: periodo.inicio, fim: periodo.fim, regioes }) };
}

// ---- Radares do OpenStreetMap.
function radares() {
  const q = '[out:json][timeout:180];area["ISO3166-1"="BR"][admin_level=2]->.b;node["highway"="speed_camera"](area.b);out body;';
  let e; for (const s of ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter']) {
    try { e = JSON.parse(fs.readFileSync(baixar('osm_radares.json', s, ['--data-urlencode', 'data=' + q]))).elements; if (e.length) break } catch (x) { if (!CACHE) fs.rmSync(TMP + '/osm_radares.json', { force: true }); console.log('radares:', s, x.message.split('\n')[0]) }
  }
  const n = antes.radares; if (!e) throw new ForaDoAr('OpenStreetMap não respondeu');
  if (e.length < 5000 || n && (e.length < n * 0.9 || e.length > n * 1.4)) throw Error(`radares: ${e.length}, contra ${n} antes`);
  const m = { N: 0, NNE: 22, NE: 45, ENE: 67, E: 90, ESE: 112, SE: 135, SSE: 157, S: 180, SSW: 202, SW: 225, WSW: 247, W: 270, WNW: 292, NW: 315, NNW: 337 };
  const dir = s => { if (!s) return -1; const n = parseFloat(s); return isNaN(n) ? (m[s.toUpperCase()] ?? -1) : Math.round(n) % 360 };
  const lista = e.map(x => [+x.lat.toFixed(6), +x.lon.toFixed(6), parseInt(x.tags.maxspeed) || 0, dir(x.tags.direction)]);
  return { total: lista.length, texto: JSON.stringify({ fonte: '© colaboradores do OpenStreetMap (ODbL)', data: hoje, radares: lista }) };
}

(async () => {
  const v = { formato: 1, gerado: antes.gerado || hoje, arquivos: { ...antes.arquivos }, periodos: { ...antes.periodos }, radares: antes.radares }; let falhas = 0, mudou = false;
  const gravar = (nome, conteudo) => {
    const b = Buffer.from(conteudo), sha256 = crypto.createHash('sha256').update(b).digest('hex'); if (v.arquivos[nome]?.sha256 === sha256) return console.log(nome, 'igual');
    fs.writeFileSync(path.join(SAIDA, nome), b); v.arquivos[nome] = { sha256, bytes: b.length }; mudou = true; console.log(nome, 'novo:', b.length, 'bytes');
  };
  const parte = async (nome, f) => { try { await f() } catch (e) { const fora = e instanceof ForaDoAr; if (!fora) falhas++; console.log(`::${fora ? 'warning' : 'error'}::${nome}: ${e.message.split('\n')[0]}`) } };
  await parte('roubos', async () => {
    const planilhas = planilhasSP(), fontes = JSON.stringify([planilhas, await resumosES()]), f = SAIDA + '/fontes.json';
    if (fs.existsSync(f) && fs.readFileSync(f, 'utf8') === fontes) return console.log('roubos.bin: SP e ES não publicaram nada novo');
    const es = espiritoSanto(), sp = await saoPaulo(planilhas);
    gravar('roubos.bin', binario([...sp.pontos, ...es.pontos])); v.periodos.sp = sp.periodo; v.periodos.es = es.periodo;
    fs.writeFileSync(f, fontes);
  });
  await parte('rio', () => { const r = rio(); gravar('regioes.json', r.texto); v.periodos.rj = r.periodo });
  await parte('radares', () => {
    const r = radares(), f = SAIDA + '/radares.json', lista = t => JSON.stringify(JSON.parse(t).radares);
    // A data só muda quando algum radar mudou.
    if (fs.existsSync(f) && lista(fs.readFileSync(f)) === lista(r.texto)) return console.log('radares.json igual');
    gravar('radares.json', r.texto); v.radares = r.total;
  });
  // Dado velho demais é sinal de que uma fonte parou ou mudou de endereço.
  const agora = +hoje.slice(0, 4) * 12 + +hoje.slice(5, 7) - 1, idade = t => agora - (+t.slice(0, 4) * 12 + +t.slice(5, 7) - 1);
  for (const [f, max] of [['sp', 4], ['rj', 4], ['es', 30]]) if (idade(v.periodos[f].fim) > max) { falhas++; console.log(`::error::${f}: os dados param em ${v.periodos[f].fim}`) }
  if (mudou) { v.gerado = hoje; fs.writeFileSync(SAIDA + '/versao.json', JSON.stringify(v, null, 1) + '\n') }
  console.log(JSON.stringify(v.periodos), 'radares', v.radares, 'falhas', falhas);
  if (!CACHE) fs.rmSync(TMP, { recursive: true });
  process.exitCode = falhas ? 1 : 0;
})();
