# Dados do Carbin

Arquivos que o app Carbin baixa para avisar de radares e de áreas com muitos roubos. Um robô confere as fontes às segundas, quartas e sextas.

| Arquivo | O que é | Fonte |
|---|---|---|
| `dados/radares.json` | Radares fixos do Brasil: latitude, longitude, limite, direção | © colaboradores do OpenStreetMap (ODbL) |
| `dados/roubos.bin` | Roubos dos últimos 12 meses publicados, por lugar, de dia e de noite | SSP-SP, SESP-ES, SEGUP-PA e SSP-AM (Manaus) |
| `dados/regioes.json` | Roubos por delegacia do Rio e nos bairros com mais roubos do RS e de MG; limites de onde há dado | ISP-RJ, SSP-RS, SEJUSP-MG e IBGE |
| `dados/acidentes.json` | Trechos com acidentes repetidos: latitude, longitude, acidentes com feridos ou mortos em 12 meses, mortes | PRF (rodovias federais) e Infosiga-SP (Detran-SP, CC BY 4.0) |
| `dados/estados.json` | Mapa, rotas e busca de cada estado, para usar sem internet: lista com tamanho e soma SHA-256; os arquivos ficam nas [versões](https://github.com/rafael-figueredo/carbin-dados/releases) | © colaboradores do OpenStreetMap (ODbL), mapa no esquema do OpenMapTiles |
| `dados/versao.json` | Período de cada fonte e a soma SHA-256 de cada arquivo | |

`roubos.bin` tem 10 bytes por lugar: latitude e longitude × 100.000 (Int32, little-endian) e as contagens de dia e de noite (UInt8).

PA, Manaus, RS e MG vêm dos registros das secretarias reunidos em [crime-livre](https://github.com/felipe-software/crime-livre) (licença MIT). Registros empilhados num mesmo ponto padrão são descartados.

São só contagens: não há nome, número de boletim nem endereço. Lugares movimentados têm mais registros, e isso não diz nada sobre quem mora lá.

Se uma fonte falha ou vem muito diferente da anterior, o robô mantém o arquivo antigo. `radares.json` e `base/es.json` derivam do OpenStreetMap e seguem a licença ODbL.
