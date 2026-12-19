# 🌐 CotacoesPro API & SDK Oficial

[![Cloudflare Workers](https://img.shields.io/badge/Runtime-Cloudflare%20Edge%20Anycast-F38020.svg)](https://workers.cloudflare.com)
[![Versão](https://img.shields.io/badge/Versão-1.0.0-informational.svg)](package.json)

API de Alta Frequência e SDK Oficial de **Cotações Globais em Tempo Real: 64 Moedas Fiduciárias, 48 Criptomoedas e Bitcoins, 32 Commodities Agropecuárias e Mineração, e 26 Indicadores Econômicos Oficiais**.

Host público conferido em 2026-12-15: `https://cotacoes-pro-api.ssharlatublin.workers.dev` (`GET /api/cotacoes/health` 200 sem chave; `DELETE` 405). Cotações podem vir de cache/baseline (sinalizado como degradado quando a fonte falha; fiat tem fallback Frankfurter/BCE) e **não são garantia de preço em tempo real** para decisão financeira.

Linguagem/stack: JavaScript em Cloudflare Worker (`worker.js`) + SDK JS (`cotacoes-pro.js`).

---

## ⚡ 1. Destaques da Infraestrutura

* **170 Ativos Consolidados**: 64 moedas mundiais (Américas, Europa, Ásia, África, CPLP, Oriente Médio), 48 criptoativos (BTC, ETH, SOL, BNB, etc.), 32 commodities agropecuárias (Cepea/Esalq/B3) e 26 índices oficiais (Bacen, IBGE, FGV, B3, S&P, Nasdaq).
* **Limite público antiabuso**: 30 req/min e 500 req/dia por IP, sem chave (ver seção 2).
* **Ranking de Mercado em Tempo Real**: Endpoint com as maiores altas (Top Gainers), maiores baixas (Top Losers) e ativos mais populares.
* **Simulador de Investimentos com IR Regressivo**: Cálculo financeiro comparativo entre Tesouro Selic, CDI 100%, Poupança e Inflação (IPCA), com alíquota regressiva oficial de IR.
* **Cotações Cruzadas Diretas REST**: `GET /api/cotacoes/:de/:para` (ex: `/USD/BRL`, `/EUR/USD`, `/BTC/BRL`).
* **Multi-Formato**: Saída nativa em **JSON**, **CSV** (integração direta com Excel e Google Sheets via `=IMPORTDATA`), **XML** e gráficos vetoriais **SVG**.
* **Cache**: respostas públicas de cotação podem ter `Cache-Control` curto (conferido `max-age=30` em USD/BRL em 2026-12-15); health vai `no-store`.

---

## ⏱️ 2. Acesso e limites (antiabuso)

Sem chave de API: nenhuma chave é exigida, aceita por query ou eleva o limite — prefixo de token não dá plano. Leitura pública com limite por IP de **30 req/min e 500 req/dia** (janelas em memória por isolate; `429` com `Retry-After` ao exceder). Métodos diferentes de GET/HEAD/OPTIONS retornam `405`.

---

## 📊 4. Catálogo Geral de Ativos (170 Ativos em Tempo Real)

### 🪙 A. 64 Moedas Fiduciárias Globais (Câmbio Comercial & Turismo)
Rota especializada: `GET /api/cotacoes/fiat` (suporta `?formato=csv`)

* **Américas (16)**: `USD` (Dólar Comercial), `USDTUR` (Dólar Turismo), `CAD` (Dólar Canadense), `MXN` (Peso Mexicano), `ARS` (Peso Argentino), `CLP` (Peso Chileno), `COP` (Peso Colombiano), `UYU` (Peso Uruguaio), `PYG` (Guarani Paraguaio), `PEN` (Sol Peruano), `BOB` (Boliviano), `CRC` (Colón Costa-Riquenho), `DOP` (Peso Dominicano), `GTQ` (Quetzal Guatemala), `HNL` (Lempira Honduras), `VEF` (Bolívar Venezuelano).
* **Europa (17)**: `EUR` (Euro Comercial), `EURTUR` (Euro Turismo), `GBP` (Libra Esterlina), `CHF` (Franco Suíço), `SEK` (Coroa Sueca), `NOK` (Coroa Norueguesa), `DKK` (Coroa Dinamarquesa), `PLN` (Zlóti Polonês), `CZK` (Coroa Tcheca), `HUF` (Florim Húngaro), `RON` (Leu Romeno), `RSD` (Dinar Sérvio), `RUB` (Rublo Russo), `ISK` (Coroa Islandesa), `BGN` (Lev Búlgaro), `ALL` (Lek Albanês), `BAM` (Marco da Bósnia).
* **Ásia & Oceania (16)**: `JPY` (Iene Japonês), `CNY` (Yuan Chinês), `INR` (Rúpia Indiana), `KRW` (Won Sul-Coreano), `SGD` (Dólar de Cingapura), `HKD` (Dólar de Hong Kong), `TWD` (Dólar de Taiwan), `THB` (Baht Tailandês), `PHP` (Peso Filipino), `AUD` (Dólar Australiano), `NZD` (Dólar Neozelandês), `IDR` (Rúpia Indonésia), `VND` (Dong Vietnamita), `MYR` (Ringgit Malásia), `PKR` (Rúpia Paquistanesa), `BDT` (Taka Bangladesh).
* **Oriente Médio (8)**: `ILS` (Novo Shekel Israelense), `AED` (Dirham dos Emirados), `SAR` (Riyal Saudita), `TRY` (Nova Lira Turca), `QAR` (Rial do Catar), `KWD` (Dinar do Kuwait - maior valor global), `BHD` (Dinar do Bahrein), `OMR` (Rial de Omã).
* **África & CPLP (7)**: `ZAR` (Rand Sul-Africano), `EGP` (Libra Egípcia), `KES` (Xelim Queniano), `AOA` (Kwanza Angolano), `MZN` (Metical Moçambicano), `CVE` (Escudo Cabo-Verdiano), `MAD` (Dirham Marroquino).

---

### ⚡ B. 48 Criptomoedas e Criptoativos
Rota especializada: `GET /api/cotacoes/crypto` (suporta `?formato=csv`)

* **Layer 1 & Principais**: `BTC` (Bitcoin), `ETH` (Ethereum), `SOL` (Solana), `BNB` (Binance Coin), `ADA` (Cardano), `AVAX` (Avalanche), `DOT` (Polkadot), `SUI` (Sui), `APT` (Aptos), `NEAR` (Near), `TON` (Toncoin), `ATOM` (Cosmos), `KAS` (Kaspa), `TRX` (Tron), `FTM` (Fantom), `ALGO` (Algorand), `SEI` (Sei), `TIA` (Celestia).
* **Pagamentos & Privacidade**: `LTC` (Litecoin), `BCH` (Bitcoin Cash), `XRP` (Ripple), `XLM` (Stellar), `HBAR` (Hedera), `XMR` (Monero).
* **DeFi, Oráculos & IA**: `LINK` (Chainlink), `UNI` (Uniswap), `AAVE` (Aave), `MKR` (Maker), `CRV` (Curve), `LDO` (Lido), `INJ` (Injective), `RUNE` (THORChain), `RENDER` (Render Token), `FET` (Artificial Superintelligence Alliance), `GRT` (The Graph), `STX` (Stacks Bitcoin L2).
* **Stablecoins Pegadas**: `USDT` (Tether USD), `USDC` (USD Coin), `DAI` (Dai Stablecoin).
* **Gaming & Metaverso**: `SAND` (The Sandbox), `MANA` (Decentraland).
* **Memecoins**: `DOGE` (Dogecoin), `SHIB` (Shiba Inu), `PEPE` (Pepe Coin), `WIF` (dogwifhat), `BONK` (Bonk), `BRETT` (Brett).

---

### 🌾 C. 32 Commodities Agropecuárias, Mineração, Metais & Energia
Rota especializada: `GET /api/cotacoes/agro` (suporta `?formato=csv`)

* **Grãos, Fibras & Hortifrúti (12)**: `SOJA` (Saca 60kg - Cepea), `MILHO` (Saca 60kg - Cepea), `TRIGO` (Tonelada - Cepea), `ARROZ` (Saca 50kg - Cepea), `ALGODAO` (Libra-peso - Cepea), `SORGO` (Saca 60kg - Cepea), `BATATA` (Saca 50kg - Ceagesp), `CEBOLA` (Saca 20kg - Ceagesp), `TOMATE` (Caixa 20kg - Ceagesp), `ETANOL` (Hidratado $m^3$ - Cepea), `ETANOL_ANIDRO` (Anidro $m^3$ - Cepea), `MANDIOCA` (Fécula Tonelada - Cepea).
* **Pecuária, Proteína & Avicultura (6)**: `BOI_GORDO` (Arroba 15kg - Cepea/B3), `BEZERRO` (Cabeça Nelore - Cepea), `SUINO` (Quilo vivo - Cepea), `FRANGO` (Quilo congelado - Cepea), `LEITE` (Litro cru - Cepea), `OVOS` (Caixa 30 dúzias - Cepea).
* **Café, Açúcar & Fertilizantes (4)**: `CAFE` (Arábica Tipo 6 saca 60kg - Cepea/B3), `CAFE_CONILON` (Conilon Tipo 7 saca 60kg - Cepea), `ACUCAR` (Cristal saca 50kg - Cepea), `UREIA` (Fertilizante Granulado Tonelada).
* **Metais Preciosos, Industriais & Mineração (7)**: `OURO_G` (Ouro 24K Grama - B3 Spot), `PRATA_G` (Prata 999 Grama), `PLATINA` (Onça Troy - NYMEX), `PALADIO` (Onça Troy - NYMEX), `COBRE` (Libra-peso - Comex), `MINERIO_FERRO` (Minério 62% Fe CFR Qingdao Tonelada), `LITIO` (Carbonato de Lítio Tonelada).
* **Energia & Combustíveis (3)**: `BRENT` (Petróleo Barril - ICE Londres), `WTI` (Petróleo Barril - NYMEX Nova York), `GAS_NATURAL` (Henry Hub MMBtu).

---

### 📈 D. 26 Indicadores Econômicos Oficiais, Juros & Bolsas
Rota especializada: `GET /api/cotacoes/indices` (suporta `?formato=csv`)

* **Taxas de Juros & Crédito**: `SELIC` (Taxa Selic Over % a.a. - Bacen - aceita alias `CELIC`), `SELIC_META` (Meta Copom), `CDI` (Taxa CDI Anualizada B3), `JUROS_REAIS` (Juros Reais ex-ante), `TR` (Taxa Referencial Diária), `TLP` (Taxa Longo Prazo BNDES), `TJLP` (Taxa Juros Longo Prazo).
* **Inflação & Custos**: `IPCA` (Inflação Oficial IBGE % acum. 12m), `IPCA15` (Prévia IPCA-15 IBGE), `IGPM` (Reajuste Aluguéis FGV), `IGPDI` (IGP-DI FGV), `INCC` (Custo Construção FGV), `IPCFIPE` (Inflação Fipe São Paulo).
* **Indicadores Sociais & Macroeconomia**: `POUPANCA` (Rendimento Poupança % a.m.), `SALARIO_MINIMO` (Salário Mínimo R$ 1.412), `PIB_BR` (Crescimento Anual PIB), `DIVIDA_PIB` (Dívida Bruta/PIB %), `RISCO_BRASIL` (CDS 5 Anos Brasil Pontos).
* **Bolsa de Valores B3**: `IBOVESPA` (Ibovespa Pontos), `IFIX` (Fundos Imobiliários), `SMLL` (Small Caps), `IDIV` (Dividendos), `BDRX` (BDRs Não Patrocinados).
* **Bolsas Globais**: `SP500` (S&P 500 EUA), `NASDAQ` (Nasdaq Composite EUA), `DOWJONES` (Dow Jones Industrial EUA).

---

## 🔌 5. Guia Completo de Endpoints Catalogados

### 1. Healthcheck do Cluster Anycast
```bash
curl -X GET "https://cotacoes-pro-api.ssharlatublin.workers.dev/api/cotacoes/health"
```

### 2. Ranking de Mercado (Top Gainers & Losers)
```bash
curl -X GET "https://cotacoes-pro-api.ssharlatublin.workers.dev/api/cotacoes/ranking"
```

### 3. Simulador de Investimentos (Selic vs CDI vs Poupança com IR)
```bash
# Simula R$ 10.000 investidos por 12 meses
curl -X GET "https://cotacoes-pro-api.ssharlatublin.workers.dev/api/cotacoes/simulador?valor=10000&meses=12"
```

### 4. Cotação Cruzada Direta REST
```bash
# Dólar para Real
curl -X GET "https://cotacoes-pro-api.ssharlatublin.workers.dev/api/cotacoes/USD/BRL"

# Euro para Dólar Americano
curl -X GET "https://cotacoes-pro-api.ssharlatublin.workers.dev/api/cotacoes/EUR/USD"

# Bitcoin para Real
curl -X GET "https://cotacoes-pro-api.ssharlatublin.workers.dev/api/cotacoes/BTC/BRL"
```

### 5. Catálogo Completo Estruturado
```bash
# JSON
curl -X GET "https://cotacoes-pro-api.ssharlatublin.workers.dev/api/cotacoes/catalogo"

# Exportar direto em CSV para Excel
curl -X GET "https://cotacoes-pro-api.ssharlatublin.workers.dev/api/cotacoes/catalogo?formato=csv"
```

### 6. Busca em Tempo Real
```bash
curl -X GET "https://cotacoes-pro-api.ssharlatublin.workers.dev/api/cotacoes/busca?q=ouro"
curl -X GET "https://cotacoes-pro-api.ssharlatublin.workers.dev/api/cotacoes/busca?q=celic"
```

### 7. Consulta Múltipla em Lote
```bash
curl -X GET "https://cotacoes-pro-api.ssharlatublin.workers.dev/api/cotacao/atual?pares=USD-BRL,BTC-BRL,SELIC,SOJA,OURO_G"
```

### 8. Conversor Universal com Cálculo Fiscal de IOF
```bash
curl -X GET "https://cotacoes-pro-api.ssharlatublin.workers.dev/api/cotacao/conversao?de=USD&para=BRL&valor=250&iof=4.38"
```

### 9. Gráficos Vetoriais SVG Anycast com Temas e Paletas
```html
<!-- Tema escuro padrão com paleta emerald -->
<img src="https://cotacoes-pro-api.ssharlatublin.workers.dev/api/cotacoes/BTC?formato=svg&periodo=30d" width="580" height="240" />

<!-- Tema claro com paleta azul para sites claros -->
<img src="https://cotacoes-pro-api.ssharlatublin.workers.dev/api/cotacoes/USD?formato=svg&tema=light&paleta=blue" width="580" height="240" />
```

---

## 📊 6. Integração com Google Sheets & Excel

Você pode sincronizar as cotações em tempo real nas suas planilhas usando a fórmula nativa:

### Google Sheets
Coloque na célula `A1`:
```excel
=IMPORTDATA("https://cotacoes-pro-api.ssharlatublin.workers.dev/api/cotacoes/fiat?formato=csv")
```

Para consultar o Dólar diretamente em uma célula:
```excel
=INDEX(IMPORTDATA("https://cotacoes-pro-api.ssharlatublin.workers.dev/api/cotacoes/USD?formato=csv"), 2, 4)
```

---

## 💻 7. Exemplos de Uso em Código

### 🔹 Node.js / TypeScript (SDK Oficial)
```javascript
import { CotacoesPro } from 'cotacoes-pro';

// Sem chave: nao configure apiKey.

// 1. Simular investimento de R$ 50.000 por 24 meses
const sim = await CotacoesPro.simularInvestimento({ valor: 50000, meses: 24 });
console.log('Lucro Líquido Selic:', sim.resultados.tesouroSelic.montanteLiquido);

// 2. Ranking de mercado
const rank = await CotacoesPro.getRanking();
console.log('Maiores altas:', rank.maioresAltas);

// 3. Cotação cruzada direta
const par = await CotacoesPro.par('EUR', 'USD');
console.log(`1 EUR = ${par.cotacao} USD`);

// 4. Exportar CSV
const csv = await CotacoesPro.exportarCsv('agro');
```

### 🔹 Python (requests)
```python
import requests
# Ranking em tempo real
rank = requests.get("https://cotacoes-pro-api.ssharlatublin.workers.dev/api/cotacoes/ranking").json()
print("Top Gainers:", [a['codigo'] + ' (' + a['var24h'] + ')' for a in rank['maioresAltas']])

# Conversão com IOF
conv = requests.get("https://cotacoes-pro-api.ssharlatublin.workers.dev/api/cotacao/conversao?de=EUR&para=BRL&valor=1000&iof=4.38").json()
print(f"Total: R$ {conv['conversao']['totalFinalComIof']}")
```

---

## 🧪 8. Testes Nativos Automatizados

Execute a suíte nativa completa:
```bash
node test.js
```

Resultado:
```text
========================================
🎉 TODOS OS 200 TESTES PASSARAM COM 100% DE SUCESSO!
   Falhas: 0
========================================
```

---

## 📄 9. Licença

Proprietária — todos os direitos reservados. Veja [LICENSE](LICENSE). Copyright (c) 2026 clepta2.
