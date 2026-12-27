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
function conferir(fonte, total, j, min, max, oque = 'roubos') {
  const a = antes.periodos[fonte];
  if (a) {
    if (mesTexto(j.fim) < a.fim) throw Error(`${fonte}: o período voltou de ${a.fim} para ${mesTexto(j.fim)}`);
    if (total < a.total * min || total > a.total * max) throw Error(`${fonte}: ${total} ${oque}, contra ${a.total} antes`);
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

// ---- Outros estados: roubos registro a registro, já com coordenada, reunidos das secretarias em github.com/felipe-software/crime-livre (MIT).
const CL = 'https://raw.githubusercontent.com/felipe-software/crime-livre/main/data/';
/// CSV com aspas.
function tabela(texto, sep) {
  const q = l => [...l.matchAll(new RegExp(`(?:^|${sep})(?:"((?:[^"]|"")*)"|([^${sep}]*))`, 'g'))].map(m => m[1] ?? m[2]), L = texto.replace(/^\uFEFF/, '').split(/\r?\n/), H = q(L[0]);
  return L.slice(1).filter(Boolean).map(l => { const v = q(l); return Object.fromEntries(H.map((h, i) => [h, v[i] ?? ''])) });
}
const mesDe = d => +d.slice(0, 4) * 12 + +d.slice(5, 7) - 1;
/// Os dois últimos anos publicados do estado.
function registros(uf) {
  const ano = +hoje.slice(0, 4), out = [];
  for (let a = ano; a > ano - 3 && out.length < 2; a--) try { out.push(tabela(fs.readFileSync(baixar(`cl-${uf}-${a}.csv`, `${CL}${uf}/roubos-${a}.csv`), 'utf8'), ',')) } catch (e) { if (!e.http) throw e }
  if (!out.length) throw Error(`${uf}: nenhum arquivo de roubos`);
  return out.flat();
}
/// Muitos registros exatamente no mesmo ponto: é o centro do bairro ou o lugar padrão de quando faltou o endereço, e criaria uma área crítica falsa.
function semPadrao(P, max, nome) {
  const k = p => p[0].toFixed(5) + p[1].toFixed(5), n = new Map(); for (const p of P) n.set(k(p), (n.get(k(p)) || 0) + 1);
  const bons = P.filter(p => n.get(k(p)) < max); console.log(`${nome}: ${P.length - bons.length} de ${P.length} em pontos repetidos, descartados`); return bons;
}
const comPonto = x => /^(ponto|rua)$/.test(x.precisao) && +x.latitude < 6 && +x.latitude > -34 && +x.longitude < -32 && +x.longitude > -74;
function para() {
  const { j, itens } = recorte(registros('PA').filter(x => /^\d{4}-\d\d-/.test(x.data)), x => mesDe(x.data)), p = itens.filter(comPonto);
  if (p.length < itens.length * 0.8) throw Error(`pa: só ${p.length} de ${itens.length} com o ponto`);
  return { periodo: conferir('pa', p.length, j, 0.6, 1.6), pontos: semPadrao(p.map(x => [+x.latitude, +x.longitude, parseInt(x.hora) >= 0 ? parseInt(x.hora) : 21]), 30, 'pa') };
}
/// Manaus publica só o ano, sem a hora: metade conta de dia e metade de noite.
function manaus() {
  const L = registros('AM').filter(comPonto), ano = Math.max(...L.map(x => +x.data.slice(0, 4))), p = L.filter(x => +x.data.slice(0, 4) === ano);
  return { periodo: conferir('am', p.length, { ini: ano * 12, fim: ano * 12 + 11 }, 0.6, 1.6), pontos: semPadrao(p.map((x, i) => [+x.latitude, +x.longitude, i % 2 ? 12 : 21]), 30, 'am') };
}
const dentro = (aneis, la, lo) => { let d = false; for (const r of aneis) for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > la) !== (r[j][1] > la) && lo < (r[j][0] - r[i][0]) * (la - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) d = !d; return d };
/// RS e MG informam o bairro: o total vai para o bairro do IBGE com o mesmo nome ou onde o ponto central cai.
function porBairro(uf) {
  const B = base('bairros.json').bairros.filter(b => b.uf === uf), chave = new Map(B.map(b => [norm(b.municipio) + '|' + norm(b.nome), b])), S = new Map();
  const { j, itens } = recorte(registros(uf), x => mesDe(x.data)), achado = new Map(); let n = 0;
  for (const x of itens) {
    if (x.precisao === 'cidade') continue; n++;
    const k = norm(x.cidade) + '|' + norm(x.bairro);
    if (!achado.has(k)) achado.set(k, chave.get(k) || B.find(b => norm(b.municipio) === norm(x.cidade) && dentro(b.aneis, +x.latitude, +x.longitude)));
    const b = achado.get(k); if (b) S.set(b, (S.get(b) || 0) + 1);
  }
  const total = [...S.values()].reduce((a, b) => a + b, 0); console.log(uf, itens.length, 'roubos,', n, 'com bairro,', total, 'no mapa');
  // Abaixo de 50 por km² o app não destaca, então nem vai no arquivo.
  return { periodo: conferir(uf.toLowerCase(), total, j, 0.6, 1.6), regioes: [...S].filter(([b, n]) => n / Math.max(b.km2, 0.1) >= 50 && n >= 20).map(([b, n]) => ({ nome: `${b.nome}, ${b.municipio}`, roubos: n, km2: b.km2, aneis: b.aneis })) };
}

// ---- Acidentes com feridos ou mortos: PRF (rodovias federais, fora de SP) e Infosiga (SP inteiro). Só ficam os trechos em que eles se repetem.
function focos(P, raio, min) {
  const C = 0.01, G = new Map(), k = (a, b) => a * 1e5 + b, cel = x => Math.floor(x / C);
  P.forEach((p, i) => { const c = k(cel(p[0]), cel(p[1])); (G.get(c) || G.set(c, []).get(c)).push(i) });
  const perto = (p, r) => { const o = [], kx = 111200 * Math.cos(p[0] * Math.PI / 180); for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const q of G.get(k(cel(p[0]) + i, cel(p[1]) + j)) || []) if (Math.hypot((P[q][0] - p[0]) * 111200, (P[q][1] - p[1]) * kx) <= r) o.push(q); return o };
  const n = P.map(p => perto(p, raio).length), usado = new Uint8Array(P.length), out = [];
  for (const i of [...n.keys()].filter(i => n[i] >= min).sort((a, b) => n[b] - n[a] || a - b)) {
    if (usado[i]) continue;
    const v = perto(P[i], raio).filter(q => !usado[q]); if (v.length < min) continue;
    out.push([+P[i][0].toFixed(5), +P[i][1].toFixed(5), v.length, v.reduce((t, q) => t + P[q][2], 0)]); for (const q of perto(P[i], raio * 2)) usado[q] = 1;
  }
  return out;
}
const numero = s => +String(s).replace(',', '.');
function acidentesPRF() {
  const pag = fs.readFileSync(baixar('prf.html', 'https://www.gov.br/prf/pt-br/acesso-a-informacao/dados-abertos/dados-abertos-da-prf'), 'utf8'), ids = new Map();
  for (const m of pag.matchAll(/Documento CSV de Acidentes (\d{4}) \(Agrupados por ocorr/g)) { const id = /file\/d\/([\w-]+)/.exec(pag.slice(m.index, m.index + 1500))?.[1]; if (id && !ids.has(m[1])) ids.set(m[1], id) }
  const anos = [...ids.keys()].sort().slice(-2); if (anos.length < 2) throw Error('prf: não achei os arquivos na página');
  const L = anos.flatMap(a => tabela(execFileSync('unzip', ['-p', baixar(`prf-${a}.zip`, `https://drive.usercontent.google.com/download?id=${ids.get(a)}&export=download&confirm=t`)], { maxBuffer: 1 << 28 }).toString('latin1'), ';'));
  const { j, itens } = recorte(L.filter(x => /Feridas|Fatais/.test(x.classificacao_acidente)), x => mesDe(x.data_inversa));
  return { periodo: conferir('prf', itens.length, j, 0.6, 1.6, 'acidentes'), trechos: focos(itens.filter(x => x.uf !== 'SP').map(x => [numero(x.latitude), numero(x.longitude), +x.mortos]).filter(p => p[0] < 6 && p[0] > -34 && p[1] < -32 && p[1] > -74), 400, 12) };
}
function acidentesSP() {
  const z = baixar('infosiga.zip', 'https://infosiga.detran.sp.gov.br/painel/download/file/dados_infosiga.zip');
  const arq = execFileSync('unzip', ['-Z1', z]).toString().split(/\s+/).filter(x => /^sinistros_.*csv$/.test(x)).sort().slice(-2);
  const tudo = arq.flatMap(a => tabela(execFileSync('unzip', ['-p', z, a], { maxBuffer: 1 << 30 }).toString('latin1'), ';').filter(x => /^SINISTRO/.test(x.tipo_registro)).map(x => [numero(x.latitude), numero(x.longitude), +x.qtd_gravidade_fatal || 0, mesDe(x.ano_mes_sinistro), /RODOV/.test(x.tipo_via)]));
  const { j, itens } = recorte(tudo, x => x[3]), bons = semPadrao(itens.filter(p => p[0] < -19.7 && p[0] > -25.4 && p[1] < -44 && p[1] > -53.2), 10, 'infosiga');
  return { periodo: conferir('infosiga', itens.length, j, 0.6, 1.6, 'acidentes'), trechos: [...focos(bons.filter(p => p[4]), 400, 12), ...focos(bons.filter(p => !p[4]), 120, 12)] };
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
  const regioes = base('rj.json').filter(d => d.dp in S).map(d => ({ nome: `${d.dp}ª DP, ${d.municipio}`, roubos: S[d.dp], km2: d.km2, aneis: d.aneis }));
  const periodo = conferir('rj', regioes.reduce((t, d) => t + d.roubos, 0), j, 0.6, 1.6);
  if (regioes.length < 130) throw Error(`rj: só ${regioes.length} delegacias`);
  return { periodo, regioes };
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
  const v = { formato: 2, gerado: antes.gerado || hoje, arquivos: { ...antes.arquivos }, periodos: { ...antes.periodos }, radares: antes.radares }; let falhas = 0, mudou = antes.formato !== 2;
  const gravar = (nome, conteudo) => {
    const b = Buffer.from(conteudo), sha256 = crypto.createHash('sha256').update(b).digest('hex'); if (v.arquivos[nome]?.sha256 === sha256) return console.log(nome, 'igual');
    fs.writeFileSync(path.join(SAIDA, nome), b); v.arquivos[nome] = { sha256, bytes: b.length }; mudou = true; console.log(nome, 'novo:', b.length, 'bytes');
  };
  const parte = async (nome, f) => { try { await f() } catch (e) { const fora = e instanceof ForaDoAr; if (!fora) falhas++; console.log(`::${fora ? 'warning' : 'error'}::${nome}: ${e.message.split('\n')[0]}`) } };
  await parte('roubos', async () => {
    const planilhas = planilhasSP(), pa = para(), am = manaus(), marca = o => crypto.createHash('sha256').update(JSON.stringify(o.pontos)).digest('hex').slice(0, 16);
    const fontes = JSON.stringify([planilhas, await resumosES(), marca(pa), marca(am)]), f = SAIDA + '/fontes.json';
    if (fs.existsSync(f) && fs.readFileSync(f, 'utf8') === fontes) return console.log('roubos.bin: nada novo em SP, ES, PA e AM');
    const es = espiritoSanto(), sp = await saoPaulo(planilhas);
    gravar('roubos.bin', binario([...sp.pontos, ...es.pontos, ...pa.pontos, ...am.pontos])); Object.assign(v.periodos, { sp: sp.periodo, es: es.periodo, pa: pa.periodo, am: am.periodo });
    fs.writeFileSync(f, fontes);
  });
  await parte('regiões', () => {
    const r = rio(), rs = porBairro('RS'), mg = porBairro('MG');
    gravar('regioes.json', JSON.stringify({ cobertura: base('cobertura.json'), regioes: [...r.regioes, ...rs.regioes, ...mg.regioes] })); Object.assign(v.periodos, { rj: r.periodo, rs: rs.periodo, mg: mg.periodo });
  });
  await parte('acidentes', () => {
    const p = acidentesPRF(), s = acidentesSP(), trechos = [...p.trechos, ...s.trechos]; if (trechos.length < 500) throw Error(`acidentes: só ${trechos.length} trechos`);
    gravar('acidentes.json', JSON.stringify({ trechos })); Object.assign(v.periodos, { prf: p.periodo, infosiga: s.periodo }); console.log('trechos com acidentes:', trechos.length);
  });
  await parte('radares', () => {
    const r = radares(), f = SAIDA + '/radares.json', lista = t => JSON.stringify(JSON.parse(t).radares);
    // A data só muda quando algum radar mudou.
    if (fs.existsSync(f) && lista(fs.readFileSync(f)) === lista(r.texto)) return console.log('radares.json igual');
    gravar('radares.json', r.texto); v.radares = r.total;
  });
  // Dado velho demais é sinal de que uma fonte parou ou mudou de endereço.
  const agora = +hoje.slice(0, 4) * 12 + +hoje.slice(5, 7) - 1, idade = t => agora - (+t.slice(0, 4) * 12 + +t.slice(5, 7) - 1);
  for (const [f, max] of [['sp', 4], ['rj', 4], ['pa', 5], ['rs', 5], ['mg', 5], ['prf', 5], ['infosiga', 5], ['es', 30], ['am', 30]]) if (v.periodos[f] && idade(v.periodos[f].fim) > max) { falhas++; console.log(`::error::${f}: os dados param em ${v.periodos[f].fim}`) }
  if (mudou) { v.gerado = hoje; fs.writeFileSync(SAIDA + '/versao.json', JSON.stringify(v, null, 1) + '\n') }
  console.log(JSON.stringify(v.periodos), 'radares', v.radares, 'falhas', falhas);
  if (!CACHE) fs.rmSync(TMP, { recursive: true });
  process.exitCode = falhas ? 1 : 0;
})();
