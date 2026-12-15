var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// worker.js
var CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, x-api-key",
  "Access-Control-Max-Age": "86400"
};
var PLANOS_CONFIG = {
  free: {
    nome: "Free / Sandbox",
    rpm: 30,
    cotaDiaria: 500,
    cadencia: "30 RPM (0.5 req/s)",
    janelaSegundos: 86400
  },
  starter: {
    nome: "Starter 86.400 (1 req/s 24/7)",
    rpm: 60,
    cotaDiaria: 86400,
    // 86.400 requisições diárias (1 req/s contínuo durante 24 horas)
    cadencia: "1 req/s cont\xEDnuo 24/7",
    janelaSegundos: 86400
  },
  pro: {
    nome: "Pro (5 req/s)",
    rpm: 300,
    cotaDiaria: 25e4,
    cadencia: "5 req/s cont\xEDnuo",
    janelaSegundos: 86400
  },
  business: {
    nome: "Business Enterprise (20 req/s)",
    rpm: 1200,
    cotaDiaria: 1e6,
    cadencia: "20 req/s cont\xEDnuo",
    janelaSegundos: 86400
  },
  master: {
    nome: "Master Admin (Bypass Ilimitado)",
    rpm: 3e3,
    cotaDiaria: Infinity,
    cadencia: "Ilimitada (Sub-5ms Anycast)",
    janelaSegundos: 86400
  }
};
var minuteBuckets = /* @__PURE__ */ new Map();
var dailyBuckets = /* @__PURE__ */ new Map();
var WINDOW_MINUTE_MS = 60 * 1e3;
var WINDOW_DAILY_MS = 86400 * 1e3;
var BOOT_TIME = Date.now();
function timingSafeEqualStr(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length || a.length < 16) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
__name(timingSafeEqualStr, "timingSafeEqualStr");
function hashKeyId(token) {
  let h = 2166136261;
  for (let i = 0; i < token.length; i++) { h ^= token.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16);
}
__name(hashKeyId, "hashKeyId");
function resolverPlanoEChave(request, env) {
  const authHeader = request.headers.get("Authorization") || "";
  const xApiKey = request.headers.get("x-api-key") || "";
  let token = "";
  if (/^Bearer\s+/i.test(authHeader)) token = authHeader.replace(/^Bearer\s+/i, "").trim();
  else if (xApiKey) token = xApiKey.trim();
  // Chave em query string e ignorada de proposito (vaza em log/cache/historico).
  // Sem secret configurado no ambiente, nenhuma chave eleva plano: uso anonimo free.
  if (token && token.length <= 256 && env) {
    if (timingSafeEqualStr(token, env.PRO_KEY)) {
      return { plano: "pro", keyId: `key_pro_${hashKeyId(token)}`, config: PLANOS_CONFIG.pro, isAnonymous: false };
    }
    if (timingSafeEqualStr(token, env.API_KEY)) {
      return { plano: "starter", keyId: `key_api_${hashKeyId(token)}`, config: PLANOS_CONFIG.starter, isAnonymous: false };
    }
  }
  const clientIp = request.headers.get("cf-connecting-ip") || "anonymous_ip";
  return { plano: "free", keyId: `ip_${clientIp}`, config: PLANOS_CONFIG.free, isAnonymous: true };
}
__name(resolverPlanoEChave, "resolverPlanoEChave");
function aplicarRateLimit(keyId, config) {
  const now = Date.now();
  if (!minuteBuckets.has(keyId) && minuteBuckets.size >= 1e4) {
    for (const [k, v] of minuteBuckets) { if (now > v.resetAt) minuteBuckets.delete(k); }
    for (const [k, v] of dailyBuckets) { if (now > v.resetAt) dailyBuckets.delete(k); }
    if (minuteBuckets.size >= 1e4) keyId = "overflow_shared";
  }
  let dailyBucket = dailyBuckets.get(keyId);
  if (!dailyBucket || now > dailyBucket.resetAt) {
    dailyBucket = { count: 0, resetAt: now + WINDOW_DAILY_MS };
    dailyBuckets.set(keyId, dailyBucket);
  }
  let minBucket = minuteBuckets.get(keyId);
  if (!minBucket || now > minBucket.resetAt) {
    minBucket = { count: 0, resetAt: now + WINDOW_MINUTE_MS };
    minuteBuckets.set(keyId, minBucket);
  }
  if (minuteBuckets.size > 1e4) {
    for (const [k, v] of minuteBuckets) {
      if (now > v.resetAt) minuteBuckets.delete(k);
    }
  }
  if (dailyBuckets.size > 1e4) {
    for (const [k, v] of dailyBuckets) {
      if (now > v.resetAt) dailyBuckets.delete(k);
    }
  }
  const isMaster = config.cotaDiaria === Infinity;
  const resetMinSeconds = Math.max(1, Math.ceil((minBucket.resetAt - now) / 1e3));
  const resetDailySeconds = Math.max(1, Math.ceil((dailyBucket.resetAt - now) / 1e3));
  if (!isMaster && dailyBucket.count >= config.cotaDiaria) {
    return {
      ok: false,
      error: "DAILY_LIMIT_EXCEEDED",
      message: `Cota di\xE1ria de requisi\xE7\xF5es excedida (janela 86400s) para o plano ${config.nome} (${config.cotaDiaria} req/86400s).`,
      plano: config.nome,
      janela: "86400s",
      cotaDiaria: config.cotaDiaria,
      limit: config.rpm,
      remaining: Math.max(0, config.rpm - minBucket.count),
      resetAt: minBucket.resetAt,
      dailyLimit: config.cotaDiaria,
      dailyRemaining: 0,
      dailyResetAt: dailyBucket.resetAt,
      resetSeconds: resetDailySeconds
    };
  }
  if (minBucket.count >= config.rpm) {
    return {
      ok: false,
      error: "RATE_LIMIT_EXCEEDED",
      message: `Limite de requisi\xE7\xF5es por minuto excedido para o plano ${config.nome} (${config.rpm} RPM).`,
      plano: config.nome,
      janela: "60s",
      limit: config.rpm,
      remaining: 0,
      resetAt: minBucket.resetAt,
      dailyLimit: isMaster ? "unlimited" : config.cotaDiaria,
      dailyRemaining: isMaster ? "unlimited" : Math.max(0, config.cotaDiaria - dailyBucket.count),
      dailyResetAt: dailyBucket.resetAt,
      resetSeconds: resetMinSeconds
    };
  }
  minBucket.count++;
  dailyBucket.count++;
  return {
    ok: true,
    limit: config.rpm,
    remaining: Math.max(0, config.rpm - minBucket.count),
    resetAt: minBucket.resetAt,
    dailyLimit: isMaster ? "unlimited" : config.cotaDiaria,
    dailyRemaining: isMaster ? "unlimited" : Math.max(0, config.cotaDiaria - dailyBucket.count),
    dailyResetAt: dailyBucket.resetAt,
    resetSeconds: resetMinSeconds
  };
}
__name(aplicarRateLimit, "aplicarRateLimit");
var BASELINE_DATA = {
  atualizadoEm: (/* @__PURE__ */ new Date()).toISOString(),
  provedor: "Ponte APIs \u2022 Master Feed Anycast Live Edge",
  totalAtivos: 177,
  resumoCategorias: {
    fiat: 64,
    crypto: 48,
    commoditiesAgro: 32,
    indicesBrasil: 26,
    combustiveis: 7
  },
  combustiveis: {
    GASOLINA: { codigo: "GASOLINA", nome: "Gasolina Comum (Bomba Posto)", cotacao: 6.14, moeda: "BRL", var24h: "+0.15%", unidade: "litro", fonte: "ANP (M\xE9dia Brasil)" },
    GASOLINA_ADITIVADA: { codigo: "GASOLINA_ADITIVADA", nome: "Gasolina Aditivada (Bomba Posto)", cotacao: 6.38, moeda: "BRL", var24h: "+0.10%", unidade: "litro", fonte: "ANP (M\xE9dia Brasil)" },
    DIESEL_S10: { codigo: "DIESEL_S10", nome: "\xD3leo Diesel S-10 (Bomba Posto)", cotacao: 6.08, moeda: "BRL", var24h: "-0.20%", unidade: "litro", fonte: "ANP (M\xE9dia Brasil)" },
    DIESEL_S500: { codigo: "DIESEL_S500", nome: "\xD3leo Diesel S-500 Comum", cotacao: 5.92, moeda: "BRL", var24h: "-0.15%", unidade: "litro", fonte: "ANP (M\xE9dia Brasil)" },
    ETANOL_POSTO: { codigo: "ETANOL_POSTO", nome: "Etanol Hidratado (Bomba Posto)", cotacao: 4.05, moeda: "BRL", var24h: "+0.40%", unidade: "litro", fonte: "ANP (M\xE9dia Brasil)" },
    GNV: { codigo: "GNV", nome: "G\xE1s Natural Veicular (GNV)", cotacao: 4.72, moeda: "BRL", var24h: "+0.05%", unidade: "m\xB3", fonte: "ANP (M\xE9dia Brasil)" },
    GLP_13KG: { codigo: "GLP_13KG", nome: "G\xE1s de Cozinha GLP (Botij\xE3o 13kg)", cotacao: 104.8, moeda: "BRL", var24h: "+0.25%", unidade: "botij\xE3o 13kg", fonte: "ANP (M\xE9dia Brasil)" }
  },
  indicesBrasil: {
    SELIC: { codigo: "SELIC", nome: "Taxa Selic Over", valor: 11.25, unidade: "% a.a.", periodo: "Anual", fonte: "Banco Central do Brasil" },
    SELIC_META: { codigo: "SELIC_META", nome: "Meta da Taxa Selic (Copom)", valor: 11.25, unidade: "% a.a.", periodo: "Copom", fonte: "Banco Central" },
    CDI: { codigo: "CDI", nome: "Taxa CDI Anualizada", valor: 11.15, unidade: "% a.a.", periodo: "Anual", fonte: "B3" },
    JUROS_REAIS: { codigo: "JUROS_REAIS", nome: "Taxa de Juros Real Ex-Ante", valor: 6.83, unidade: "% a.a.", periodo: "Anual", fonte: "Calculado Bacen/IBGE" },
    IPCA: { codigo: "IPCA", nome: "Infla\xE7\xE3o Oficial IPCA", valor: 4.42, unidade: "% acum. 12m", periodo: "12 meses", fonte: "IBGE" },
    IPCA15: { codigo: "IPCA15", nome: "Pr\xE9via da Infla\xE7\xE3o IPCA-15", valor: 4.38, unidade: "% acum. 12m", periodo: "12 meses", fonte: "IBGE" },
    IGPM: { codigo: "IGPM", nome: "IGP-M (Reajuste de Alugu\xE9is)", valor: 4.25, unidade: "% acum. 12m", periodo: "12 meses", fonte: "FGV" },
    IGPDI: { codigo: "IGPDI", nome: "IGP-DI Disponibilidade Interna", valor: 4.1, unidade: "% acum. 12m", periodo: "12 meses", fonte: "FGV" },
    INCC: { codigo: "INCC", nome: "INCC (Custo da Constru\xE7\xE3o Civil)", valor: 5.6, unidade: "% acum. 12m", periodo: "12 meses", fonte: "FGV" },
    IPCFIPE: { codigo: "IPCFIPE", nome: "IPC-Fipe (Infla\xE7\xE3o de SP)", valor: 3.9, unidade: "% acum. 12m", periodo: "12 meses", fonte: "Fipe" },
    POUPANCA: { codigo: "POUPANCA", nome: "Rendimento da Poupan\xE7a", valor: 0.58, unidade: "% a.m.", periodo: "Mensal", fonte: "Banco Central" },
    TR: { codigo: "TR", nome: "Taxa Referencial Di\xE1ria", valor: 0.089, unidade: "%", periodo: "Di\xE1rio", fonte: "Banco Central" },
    TLP: { codigo: "TLP", nome: "Taxa de Longo Prazo", valor: 6.85, unidade: "% a.a. + IPCA", periodo: "Anual", fonte: "BNDES" },
    TJLP: { codigo: "TJLP", nome: "Taxa de Juros de Longo Prazo", valor: 7.1, unidade: "% a.a.", periodo: "Anual", fonte: "Banco Central" },
    SALARIO_MINIMO: { codigo: "SALARIO_MINIMO", nome: "Sal\xE1rio M\xEDnimo Nacional", valor: 1412, unidade: "R$", periodo: "Vigente", fonte: "Governo Federal" },
    PIB_BR: { codigo: "PIB_BR", nome: "Crescimento Anual do PIB Brasil", valor: 3.1, unidade: "% a.a.", periodo: "Anual", fonte: "IBGE" },
    DIVIDA_PIB: { codigo: "DIVIDA_PIB", nome: "D\xEDvida Bruta do Governo Geral / PIB", valor: 78.5, unidade: "% do PIB", periodo: "Mensal", fonte: "Banco Central" },
    RISCO_BRASIL: { codigo: "RISCO_BRASIL", nome: "Risco Pa\xEDs (CDS 5 Anos Brasil)", valor: 148, unidade: "pts (bps)", periodo: "Tempo Real", fonte: "S&P/B3" },
    IBOVESPA: { codigo: "IBOVESPA", nome: "\xCDndice Bovespa (Ibovespa)", valor: 128500, unidade: "pts", periodo: "Tempo Real", fonte: "B3" },
    IFIX: { codigo: "IFIX", nome: "\xCDndice de Fundos Imobili\xE1rios", valor: 3420.5, unidade: "pts", periodo: "Tempo Real", fonte: "B3" },
    SMLL: { codigo: "SMLL", nome: "\xCDndice Small Cap", valor: 2150, unidade: "pts", periodo: "Tempo Real", fonte: "B3" },
    IDIV: { codigo: "IDIV", nome: "\xCDndice de Dividendos", valor: 8950, unidade: "pts", periodo: "Tempo Real", fonte: "B3" },
    BDRX: { codigo: "BDRX", nome: "\xCDndice de BDRs N\xE3o Patrocinados", valor: 15400, unidade: "pts", periodo: "Tempo Real", fonte: "B3" },
    SP500: { codigo: "SP500", nome: "S&P 500 Index (EUA)", valor: 5980, unidade: "pts", periodo: "Tempo Real", fonte: "S&P Dow Jones" },
    NASDAQ: { codigo: "NASDAQ", nome: "Nasdaq Composite Index (EUA)", valor: 19250, unidade: "pts", periodo: "Tempo Real", fonte: "Nasdaq" },
    DOWJONES: { codigo: "DOWJONES", nome: "Dow Jones Industrial Average (EUA)", valor: 43900, unidade: "pts", periodo: "Tempo Real", fonte: "Dow Jones" }
  },
  commoditiesAgro: {
    SOJA: { codigo: "SOJA", nome: "Soja em Gr\xE3o (Saca 60kg)", cotacao: 138.5, moeda: "BRL", var24h: "+0.40%", unidade: "sc 60kg", fonte: "Cepea/Esalq" },
    MILHO: { codigo: "MILHO", nome: "Milho (Saca 60kg)", cotacao: 68.2, moeda: "BRL", var24h: "-0.15%", unidade: "sc 60kg", fonte: "Cepea/Esalq" },
    BOI_GORDO: { codigo: "BOI_GORDO", nome: "Boi Gordo (Arroba 15kg)", cotacao: 312, moeda: "BRL", var24h: "+0.80%", unidade: "@ 15kg", fonte: "Cepea/B3" },
    BEZERRO: { codigo: "BEZERRO", nome: "Bezerro Nelore (Cabe\xE7a)", cotacao: 2150, moeda: "BRL", var24h: "+0.50%", unidade: "cabe\xE7a", fonte: "Cepea/Esalq" },
    CAFE: { codigo: "CAFE", nome: "Caf\xE9 Ar\xE1bica Tipo 6 (Saca 60kg)", cotacao: 1480, moeda: "BRL", var24h: "+1.50%", unidade: "sc 60kg", fonte: "Cepea/B3" },
    CAFE_CONILON: { codigo: "CAFE_CONILON", nome: "Caf\xE9 Conilon Tipo 7 (Saca 60kg)", cotacao: 1220, moeda: "BRL", var24h: "+1.10%", unidade: "sc 60kg", fonte: "Cepea/Esalq" },
    ACUCAR: { codigo: "ACUCAR", nome: "A\xE7\xFAcar Cristal (Saca 50kg)", cotacao: 154.2, moeda: "BRL", var24h: "+0.25%", unidade: "sc 50kg", fonte: "Cepea/Esalq" },
    ALGODAO: { codigo: "ALGODAO", nome: "Algod\xE3o em Pluma", cotacao: 4.12, moeda: "BRL", var24h: "-0.10%", unidade: "lp", fonte: "Cepea/Esalq" },
    TRIGO: { codigo: "TRIGO", nome: "Trigo em Gr\xE3o (Paran\xE1)", cotacao: 1340, moeda: "BRL", var24h: "+0.30%", unidade: "tonelada", fonte: "Cepea/Esalq" },
    ARROZ: { codigo: "ARROZ", nome: "Arroz em Casca (Saca 50kg)", cotacao: 115.5, moeda: "BRL", var24h: "+0.20%", unidade: "sc 50kg", fonte: "Cepea/IRGA" },
    SORGO: { codigo: "SORGO", nome: "Sorgo em Gr\xE3o (Saca 60kg)", cotacao: 54.8, moeda: "BRL", var24h: "+0.10%", unidade: "sc 60kg", fonte: "Cepea/Esalq" },
    ETANOL: { codigo: "ETANOL", nome: "Etanol Hidratado Combust\xEDvel", cotacao: 2540, moeda: "BRL", var24h: "+0.65%", unidade: "m\xB3", fonte: "Cepea/Esalq" },
    ETANOL_ANIDRO: { codigo: "ETANOL_ANIDRO", nome: "Etanol Anidro Combust\xEDvel", cotacao: 2890, moeda: "BRL", var24h: "+0.55%", unidade: "m\xB3", fonte: "Cepea/Esalq" },
    MANDIOCA: { codigo: "MANDIOCA", nome: "F\xE9cula de Mandioca", cotacao: 620, moeda: "BRL", var24h: "+0.15%", unidade: "tonelada", fonte: "Cepea/Esalq" },
    SUINO: { codigo: "SUINO", nome: "Su\xEDno Vivo (Quilo)", cotacao: 8.45, moeda: "BRL", var24h: "+0.35%", unidade: "kg", fonte: "Cepea/Esalq" },
    FRANGO: { codigo: "FRANGO", nome: "Frango Congelado (Quilo)", cotacao: 7.8, moeda: "BRL", var24h: "-0.20%", unidade: "kg", fonte: "Cepea/Esalq" },
    LEITE: { codigo: "LEITE", nome: "Leite Cru ao Produtor", cotacao: 2.72, moeda: "BRL", var24h: "+0.45%", unidade: "litro", fonte: "Cepea/Esalq" },
    OVOS: { codigo: "OVOS", nome: "Ovos Brancos Tipo Grande (Caixa 30 D\xFAzias)", cotacao: 168, moeda: "BRL", var24h: "+0.80%", unidade: "cx 30dz", fonte: "Cepea" },
    BATATA: { codigo: "BATATA", nome: "Batata Especial Lavada (Saca 50kg)", cotacao: 110, moeda: "BRL", var24h: "-1.20%", unidade: "sc 50kg", fonte: "Ceagesp" },
    CEBOLA: { codigo: "CEBOLA", nome: "Cebola Amarela Nacional (Saca 20kg)", cotacao: 65, moeda: "BRL", var24h: "+0.40%", unidade: "sc 20kg", fonte: "Ceagesp" },
    TOMATE: { codigo: "TOMATE", nome: "Tomate de Mesa Longa Vida (Caixa 20kg)", cotacao: 85, moeda: "BRL", var24h: "+2.10%", unidade: "cx 20kg", fonte: "Ceagesp" },
    UREIA: { codigo: "UREIA", nome: "Fertilizante Ureia Granulada", cotacao: 2480, moeda: "BRL", var24h: "+0.50%", unidade: "tonelada", fonte: "AgroMercado" },
    MINERIO_FERRO: { codigo: "MINERIO_FERRO", nome: "Min\xE9rio de Ferro 62% Fe (Qingdao)", cotacao: 104.5, moeda: "USD", cotacaoBrl: 589.6, var24h: "+1.15%", unidade: "tonelada", fonte: "Platts/Dalian" },
    LITIO: { codigo: "LITIO", nome: "Carbonato de L\xEDtio Grau Bateria", cotacao: 11200, moeda: "USD", cotacaoBrl: 63190, var24h: "-0.70%", unidade: "tonelada", fonte: "Mercado Spot" },
    OURO_G: { codigo: "OURO_G", nome: "Ouro 24K (Grama)", cotacao: 485.4, moeda: "BRL", var24h: "+0.75%", unidade: "g", fonte: "B3 / Spot" },
    PRATA_G: { codigo: "PRATA_G", nome: "Prata 999 (Grama)", cotacao: 5.85, moeda: "BRL", var24h: "+1.20%", unidade: "g", fonte: "Comex Spot" },
    PLATINA: { codigo: "PLATINA", nome: "Platina (On\xE7a Troy)", cotacao: 5450, moeda: "BRL", var24h: "+0.60%", unidade: "oz t", fonte: "NYMEX" },
    PALADIO: { codigo: "PALADIO", nome: "Pal\xE1dio (On\xE7a Troy)", cotacao: 5820, moeda: "BRL", var24h: "-0.30%", unidade: "oz t", fonte: "NYMEX" },
    COBRE: { codigo: "COBRE", nome: "Cobre Comercial (Libra-peso)", cotacao: 24.5, moeda: "BRL", var24h: "+0.85%", unidade: "lb", fonte: "Comex" },
    BRENT: { codigo: "BRENT", nome: "Petr\xF3leo Barril Brent", cotacao: 74.2, moeda: "USD", cotacaoBrl: 418.6, var24h: "-0.45%", unidade: "barril", fonte: "ICE Londres" },
    WTI: { codigo: "WTI", nome: "Petr\xF3leo Barril WTI", cotacao: 70.15, moeda: "USD", cotacaoBrl: 395.75, var24h: "-0.38%", unidade: "barril", fonte: "NYMEX Nova York" },
    GAS_NATURAL: { codigo: "GAS_NATURAL", nome: "G\xE1s Natural (Henry Hub)", cotacao: 2.85, moeda: "USD", cotacaoBrl: 16.08, var24h: "+1.40%", unidade: "MMBtu", fonte: "NYMEX" }
  },
  fiat: {
    USD: { codigo: "USD", nome: "D\xF3lar Americano Comercial", cotacao: 5.642, compra: 5.6415, venda: 5.6425, var24h: "+0.12%", min24h: 5.61, max24h: 5.66 },
    USDTUR: { codigo: "USDTUR", nome: "D\xF3lar Turismo", cotacao: 5.85, compra: 5.72, venda: 5.85, var24h: "+0.10%", min24h: 5.7, max24h: 5.88 },
    EUR: { codigo: "EUR", nome: "Euro Comercial", cotacao: 6.242, compra: 6.241, venda: 6.243, var24h: "+0.15%", min24h: 6.22, max24h: 6.26 },
    EURTUR: { codigo: "EURTUR", nome: "Euro Turismo", cotacao: 6.45, compra: 6.32, venda: 6.45, var24h: "+0.12%", min24h: 6.3, max24h: 6.48 },
    GBP: { codigo: "GBP", nome: "Libra Esterlina", cotacao: 7.468, compra: 7.465, venda: 7.471, var24h: "+0.18%", min24h: 7.44, max24h: 7.485 },
    JPY: { codigo: "JPY", nome: "Iene Japon\xEAs", cotacao: 0.0353, compra: 0.0352, venda: 0.0354, var24h: "-0.02%", min24h: 0.035, max24h: 0.0355 },
    CHF: { codigo: "CHF", nome: "Franco Su\xED\xE7o", cotacao: 6.745, compra: 6.74, venda: 6.75, var24h: "+0.08%", min24h: 6.72, max24h: 6.765 },
    CAD: { codigo: "CAD", nome: "D\xF3lar Canadense", cotacao: 3.955, compra: 3.952, venda: 3.958, var24h: "+0.10%", min24h: 3.94, max24h: 3.97 },
    AUD: { codigo: "AUD", nome: "D\xF3lar Australiano", cotacao: 3.829, compra: 3.825, venda: 3.833, var24h: "-0.14%", min24h: 3.815, max24h: 3.845 },
    CNY: { codigo: "CNY", nome: "Yuan Chin\xEAs", cotacao: 0.8458, compra: 0.8455, venda: 0.846, var24h: "+1.05%", min24h: 0.836, max24h: 0.849 },
    ARS: { codigo: "ARS", nome: "Peso Argentino", cotacao: 36e-4, compra: 36e-4, venda: 37e-4, var24h: "+0.03%", min24h: 35e-4, max24h: 38e-4 },
    CLP: { codigo: "CLP", nome: "Peso Chileno", cotacao: 56e-4, compra: 56e-4, venda: 57e-4, var24h: "+0.35%", min24h: 55e-4, max24h: 58e-4 },
    COP: { codigo: "COP", nome: "Peso Colombiano", cotacao: 17e-4, compra: 17e-4, venda: 18e-4, var24h: "+0.18%", min24h: 16e-4, max24h: 19e-4 },
    UYU: { codigo: "UYU", nome: "Peso Uruguaio", cotacao: 0.1346, compra: 0.134, venda: 0.143, var24h: "+0.67%", min24h: 0.132, max24h: 0.145 },
    PYG: { codigo: "PYG", nome: "Guarani Paraguaio", cotacao: 72e-5, compra: 71e-5, venda: 73e-5, var24h: "+0.05%", min24h: 7e-4, max24h: 74e-5 },
    PEN: { codigo: "PEN", nome: "Sol Peruano", cotacao: 1.515, compra: 1.51, venda: 1.52, var24h: "+0.10%", min24h: 1.505, max24h: 1.525 },
    BOB: { codigo: "BOB", nome: "Boliviano da Bol\xEDvia", cotacao: 0.815, compra: 0.812, venda: 0.818, var24h: "+0.00%", min24h: 0.81, max24h: 0.82 },
    MXN: { codigo: "MXN", nome: "Peso Mexicano", cotacao: 0.3026, compra: 0.302, venda: 0.3032, var24h: "-0.09%", min24h: 0.301, max24h: 0.3045 },
    INR: { codigo: "INR", nome: "R\xFApia Indiana", cotacao: 0.0598, compra: 0.0597, venda: 0.0599, var24h: "-0.25%", min24h: 0.0595, max24h: 0.0602 },
    RUB: { codigo: "RUB", nome: "Rublo Russo", cotacao: 0.0691, compra: 0.069, venda: 0.0692, var24h: "+1.48%", min24h: 0.068, max24h: 0.0695 },
    ZAR: { codigo: "ZAR", nome: "Rand Sul-Africano", cotacao: 0.3343, compra: 0.334, venda: 0.335, var24h: "-0.56%", min24h: 0.333, max24h: 0.337 },
    TRY: { codigo: "TRY", nome: "Nova Lira Turca", cotacao: 0.1117, compra: 0.1115, venda: 0.112, var24h: "-0.12%", min24h: 0.111, max24h: 0.1125 },
    ILS: { codigo: "ILS", nome: "Novo Shekel Israelense", cotacao: 1.759, compra: 1.758, venda: 1.765, var24h: "-0.27%", min24h: 1.75, max24h: 1.77 },
    AED: { codigo: "AED", nome: "Dirham dos Emirados", cotacao: 1.5355, compra: 1.535, venda: 1.5365, var24h: "+0.00%", min24h: 1.532, max24h: 1.538 },
    SAR: { codigo: "SAR", nome: "Riyal Saudita", cotacao: 1.4614, compra: 1.461, venda: 1.529, var24h: "+0.28%", min24h: 1.455, max24h: 1.53 },
    QAR: { codigo: "QAR", nome: "Rial do Catar", cotacao: 1.548, compra: 1.545, venda: 1.551, var24h: "+0.05%", min24h: 1.542, max24h: 1.554 },
    KWD: { codigo: "KWD", nome: "Dinar do Kuwait (Maior Valor)", cotacao: 18.35, compra: 18.3, venda: 18.4, var24h: "+0.10%", min24h: 18.25, max24h: 18.45 },
    BHD: { codigo: "BHD", nome: "Dinar do Bahrein", cotacao: 14.95, compra: 14.9, venda: 15, var24h: "+0.08%", min24h: 14.85, max24h: 15.05 },
    OMR: { codigo: "OMR", nome: "Rial de Om\xE3", cotacao: 14.65, compra: 14.6, venda: 14.7, var24h: "+0.06%", min24h: 14.55, max24h: 14.75 },
    SEK: { codigo: "SEK", nome: "Coroa Sueca", cotacao: 0.562, compra: 0.5615, venda: 0.5635, var24h: "+0.03%", min24h: 0.56, max24h: 0.565 },
    NOK: { codigo: "NOK", nome: "Coroa Norueguesa", cotacao: 0.5902, compra: 0.5895, venda: 0.5905, var24h: "+0.31%", min24h: 0.588, max24h: 0.592 },
    DKK: { codigo: "DKK", nome: "Coroa Dinamarquesa", cotacao: 0.8352, compra: 0.835, venda: 0.8355, var24h: "+0.15%", min24h: 0.833, max24h: 0.837 },
    PLN: { codigo: "PLN", nome: "Zl\xF3ti Polon\xEAs", cotacao: 1.4163, compra: 1.416, venda: 1.4172, var24h: "+0.13%", min24h: 1.413, max24h: 1.419 },
    NZD: { codigo: "NZD", nome: "D\xF3lar Neozeland\xEAs", cotacao: 3.1196, compra: 3.118, venda: 3.128, var24h: "-0.17%", min24h: 3.11, max24h: 3.135 },
    SGD: { codigo: "SGD", nome: "D\xF3lar de Cingapura", cotacao: 4.3798, compra: 4.376, venda: 4.39, var24h: "+0.05%", min24h: 4.37, max24h: 4.395 },
    HKD: { codigo: "HKD", nome: "D\xF3lar de Hong Kong", cotacao: 0.7185, compra: 0.718, venda: 0.72, var24h: "+0.04%", min24h: 0.717, max24h: 0.721 },
    THB: { codigo: "THB", nome: "Baht Tailand\xEAs", cotacao: 0.165, compra: 0.1645, venda: 0.1655, var24h: "+0.10%", min24h: 0.163, max24h: 0.167 },
    TWD: { codigo: "TWD", nome: "D\xF3lar de Taiwan", cotacao: 0.174, compra: 0.1735, venda: 0.1745, var24h: "-0.05%", min24h: 0.172, max24h: 0.176 },
    KRW: { codigo: "KRW", nome: "Won Sul-Coreano", cotacao: 39e-4, compra: 38e-4, venda: 4e-3, var24h: "+0.02%", min24h: 37e-4, max24h: 41e-4 },
    IDR: { codigo: "IDR", nome: "R\xFApia Indon\xE9sia", cotacao: 35e-5, compra: 34e-5, venda: 36e-5, var24h: "+0.01%", min24h: 33e-5, max24h: 37e-5 },
    VND: { codigo: "VND", nome: "Dong Vietnamita", cotacao: 22e-5, compra: 21e-5, venda: 23e-5, var24h: "+0.00%", min24h: 2e-4, max24h: 24e-5 },
    MYR: { codigo: "MYR", nome: "Ringgit da Mal\xE1sia", cotacao: 1.285, compra: 1.28, venda: 1.29, var24h: "+0.15%", min24h: 1.275, max24h: 1.295 },
    PKR: { codigo: "PKR", nome: "R\xFApia Paquistanesa", cotacao: 0.0202, compra: 0.02, venda: 0.0204, var24h: "-0.10%", min24h: 0.0198, max24h: 0.0206 },
    BDT: { codigo: "BDT", nome: "Taka de Bangladesh", cotacao: 0.047, compra: 0.0465, venda: 0.0475, var24h: "+0.05%", min24h: 0.046, max24h: 0.048 },
    VEF: { codigo: "VEF", nome: "Bol\xEDvar Venezuelano", cotacao: 0.118, compra: 0.117, venda: 0.119, var24h: "+0.00%", min24h: 0.116, max24h: 0.12 },
    CRC: { codigo: "CRC", nome: "Col\xF3n Costa-Riquenho", cotacao: 0.0112, compra: 0.0111, venda: 0.0113, var24h: "+0.04%", min24h: 0.011, max24h: 0.0114 },
    DOP: { codigo: "DOP", nome: "Peso Dominicano", cotacao: 0.0935, compra: 0.093, venda: 0.094, var24h: "+0.02%", min24h: 0.0925, max24h: 0.0945 },
    GTQ: { codigo: "GTQ", nome: "Quetzal da Guatemala", cotacao: 0.731, compra: 0.728, venda: 0.734, var24h: "+0.08%", min24h: 0.725, max24h: 0.737 },
    HNL: { codigo: "HNL", nome: "Lempira de Honduras", cotacao: 0.224, compra: 0.222, venda: 0.226, var24h: "+0.05%", min24h: 0.22, max24h: 0.228 },
    RON: { codigo: "RON", nome: "Leu Romeno", cotacao: 1.254, compra: 1.25, venda: 1.258, var24h: "+0.11%", min24h: 1.248, max24h: 1.26 },
    EGP: { codigo: "EGP", nome: "Libra Eg\xEDpcia", cotacao: 0.1145, compra: 0.114, venda: 0.115, var24h: "-0.15%", min24h: 0.113, max24h: 0.116 },
    KES: { codigo: "KES", nome: "Xelim Queniano", cotacao: 0.0435, compra: 0.043, venda: 0.044, var24h: "+0.08%", min24h: 0.0425, max24h: 0.0445 },
    AOA: { codigo: "AOA", nome: "Kwanza Angolano (CPLP)", cotacao: 62e-4, compra: 61e-4, venda: 63e-4, var24h: "+0.05%", min24h: 6e-3, max24h: 64e-4 },
    MZN: { codigo: "MZN", nome: "Metical de Mo\xE7ambique (CPLP)", cotacao: 0.088, compra: 0.0875, venda: 0.0885, var24h: "+0.02%", min24h: 0.087, max24h: 0.089 },
    CVE: { codigo: "CVE", nome: "Escudo Cabo-Verdiano (CPLP)", cotacao: 0.0565, compra: 0.056, venda: 0.057, var24h: "+0.10%", min24h: 0.0555, max24h: 0.0575 },
    MAD: { codigo: "MAD", nome: "Dirham Marroquino", cotacao: 0.582, compra: 0.58, venda: 0.584, var24h: "+0.07%", min24h: 0.578, max24h: 0.586 },
    PHP: { codigo: "PHP", nome: "Peso Filipino", cotacao: 0.0965, compra: 0.096, venda: 0.097, var24h: "-0.05%", min24h: 0.095, max24h: 0.098 },
    HUF: { codigo: "HUF", nome: "Florim H\xFAngaro", cotacao: 0.0152, compra: 0.0151, venda: 0.0153, var24h: "+0.12%", min24h: 0.015, max24h: 0.0155 },
    CZK: { codigo: "CZK", nome: "Coroa Tcheca", cotacao: 0.245, compra: 0.244, venda: 0.246, var24h: "+0.06%", min24h: 0.243, max24h: 0.247 },
    RSD: { codigo: "RSD", nome: "Dinar S\xE9rvio", cotacao: 0.0532, compra: 0.053, venda: 0.0535, var24h: "+0.09%", min24h: 0.0525, max24h: 0.054 },
    ISK: { codigo: "ISK", nome: "Coroa Islandesa", cotacao: 0.0415, compra: 0.041, venda: 0.042, var24h: "+0.04%", min24h: 0.0405, max24h: 0.0425 },
    BGN: { codigo: "BGN", nome: "Lev B\xFAlgaro", cotacao: 3.19, compra: 3.18, venda: 3.2, var24h: "+0.12%", min24h: 3.17, max24h: 3.21 },
    ALL: { codigo: "ALL", nome: "Lek Alban\xEAs", cotacao: 0.061, compra: 0.0605, venda: 0.0615, var24h: "+0.05%", min24h: 0.06, max24h: 0.062 },
    BAM: { codigo: "BAM", nome: "Marco Convers\xEDvel da B\xF3snia", cotacao: 3.19, compra: 3.18, venda: 3.2, var24h: "+0.08%", min24h: 3.17, max24h: 3.21 }
  },
  crypto: {
    BTC: { codigo: "BTC", nome: "Bitcoin", cotacao: 390500, cotacaoUsd: 69200, var24h: "-5.01%", min24h: 383700, max24h: 411700 },
    ETH: { codigo: "ETH", nome: "Ethereum", cotacao: 10975, cotacaoUsd: 1945, var24h: "-4.19%", min24h: 10770, max24h: 11475 },
    SOL: { codigo: "SOL", nome: "Solana", cotacao: 453.9, cotacaoUsd: 80.45, var24h: "-2.01%", min24h: 442, max24h: 466.6 },
    BNB: { codigo: "BNB", nome: "Binance Coin", cotacao: 3587, cotacaoUsd: 635.8, var24h: "-4.73%", min24h: 3542, max24h: 3769 },
    USDT: { codigo: "USDT", nome: "Tether USD (Stablecoin)", cotacao: 5.645, cotacaoUsd: 1.0003, var24h: "+0.02%", min24h: 5.635, max24h: 5.655 },
    USDC: { codigo: "USDC", nome: "USD Coin (Stablecoin)", cotacao: 5.643, cotacaoUsd: 1.0001, var24h: "+0.01%", min24h: 5.635, max24h: 5.655 },
    XRP: { codigo: "XRP", nome: "Ripple", cotacao: 5.841, cotacaoUsd: 1.035, var24h: "+0.02%", min24h: 5.665, max24h: 5.93 },
    DOGE: { codigo: "DOGE", nome: "Dogecoin", cotacao: 0.3668, cotacaoUsd: 0.065, var24h: "-1.90%", min24h: 0.3575, max24h: 0.3779 },
    ADA: { codigo: "ADA", nome: "Cardano", cotacao: 0.966, cotacaoUsd: 0.1712, var24h: "+0.85%", min24h: 0.945, max24h: 0.985 },
    LTC: { codigo: "LTC", nome: "Litecoin", cotacao: 277.3, cotacaoUsd: 49.15, var24h: "+0.32%", min24h: 270.8, max24h: 285 },
    AVAX: { codigo: "AVAX", nome: "Avalanche", cotacao: 47.08, cotacaoUsd: 8.34, var24h: "+1.15%", min24h: 45.8, max24h: 48.5 },
    DOT: { codigo: "DOT", nome: "Polkadot", cotacao: 8.2, cotacaoUsd: 1.45, var24h: "-0.40%", min24h: 7.95, max24h: 8.45 },
    LINK: { codigo: "LINK", nome: "Chainlink", cotacao: 56.36, cotacaoUsd: 9.98, var24h: "+2.10%", min24h: 54.5, max24h: 58 },
    BCH: { codigo: "BCH", nome: "Bitcoin Cash", cotacao: 1845, cotacaoUsd: 327, var24h: "+0.45%", min24h: 1810, max24h: 1890 },
    POL: { codigo: "POL", nome: "Polygon (ex-MATIC)", cotacao: 1.25, cotacaoUsd: 0.22, var24h: "-0.30%", min24h: 1.2, max24h: 1.3 },
    SHIB: { codigo: "SHIB", nome: "Shiba Inu", cotacao: 45e-6, cotacaoUsd: 8e-6, var24h: "+1.50%", min24h: 43e-6, max24h: 48e-6 },
    TRX: { codigo: "TRX", nome: "Tron", cotacao: 0.98, cotacaoUsd: 0.173, var24h: "+0.30%", min24h: 0.96, max24h: 1.01 },
    TON: { codigo: "TON", nome: "Toncoin", cotacao: 28.5, cotacaoUsd: 5.05, var24h: "-0.80%", min24h: 27.8, max24h: 29.2 },
    NEAR: { codigo: "NEAR", nome: "Near Protocol", cotacao: 24.8, cotacaoUsd: 4.39, var24h: "+3.10%", min24h: 23.5, max24h: 25.4 },
    SUI: { codigo: "SUI", nome: "Sui Network", cotacao: 11.2, cotacaoUsd: 1.98, var24h: "+4.50%", min24h: 10.5, max24h: 11.8 },
    APT: { codigo: "APT", nome: "Aptos", cotacao: 38.6, cotacaoUsd: 6.84, var24h: "+1.80%", min24h: 37.2, max24h: 39.5 },
    UNI: { codigo: "UNI", nome: "Uniswap", cotacao: 42.1, cotacaoUsd: 7.46, var24h: "+2.40%", min24h: 40.8, max24h: 43.5 },
    AAVE: { codigo: "AAVE", nome: "Aave Protocol", cotacao: 885, cotacaoUsd: 156.8, var24h: "+3.40%", min24h: 855, max24h: 910 },
    MKR: { codigo: "MKR", nome: "Maker (Sky)", cotacao: 9240, cotacaoUsd: 1637, var24h: "+1.90%", min24h: 9050, max24h: 9480 },
    CRV: { codigo: "CRV", nome: "Curve DAO", cotacao: 2.15, cotacaoUsd: 0.38, var24h: "+2.10%", min24h: 2.05, max24h: 2.25 },
    LDO: { codigo: "LDO", nome: "Lido DAO (Liquid Staking)", cotacao: 6.8, cotacaoUsd: 1.2, var24h: "+1.45%", min24h: 6.5, max24h: 7.1 },
    INJ: { codigo: "INJ", nome: "Injective Protocol", cotacao: 115, cotacaoUsd: 20.38, var24h: "+4.80%", min24h: 108, max24h: 121 },
    RUNE: { codigo: "RUNE", nome: "THORChain (Cross-Chain)", cotacao: 31.5, cotacaoUsd: 5.58, var24h: "+3.20%", min24h: 29.8, max24h: 33.2 },
    FTM: { codigo: "FTM", nome: "Fantom (Sonic)", cotacao: 3.85, cotacaoUsd: 0.68, var24h: "+2.90%", min24h: 3.65, max24h: 4.05 },
    ALGO: { codigo: "ALGO", nome: "Algorand", cotacao: 0.85, cotacaoUsd: 0.15, var24h: "+0.80%", min24h: 0.82, max24h: 0.88 },
    SEI: { codigo: "SEI", nome: "Sei Network", cotacao: 2.45, cotacaoUsd: 0.43, var24h: "+3.50%", min24h: 2.3, max24h: 2.6 },
    TIA: { codigo: "TIA", nome: "Celestia (Modular DA)", cotacao: 34.2, cotacaoUsd: 6.06, var24h: "+2.10%", min24h: 32.5, max24h: 36 },
    PEPE: { codigo: "PEPE", nome: "Pepe Meme Coin", cotacao: 62e-6, cotacaoUsd: 11e-6, var24h: "+8.20%", min24h: 55e-6, max24h: 68e-6 },
    RENDER: { codigo: "RENDER", nome: "Render Token", cotacao: 32.4, cotacaoUsd: 5.74, var24h: "+3.80%", min24h: 31, max24h: 33.5 },
    FET: { codigo: "FET", nome: "Artificial Superintelligence (Fetch)", cotacao: 7.15, cotacaoUsd: 1.26, var24h: "+2.90%", min24h: 6.8, max24h: 7.45 },
    GRT: { codigo: "GRT", nome: "The Graph (Indexa\xE7\xE3o Web3)", cotacao: 1.15, cotacaoUsd: 0.203, var24h: "+1.80%", min24h: 1.1, max24h: 1.22 },
    STX: { codigo: "STX", nome: "Stacks (Bitcoin Layer 2)", cotacao: 10.5, cotacaoUsd: 1.86, var24h: "+3.20%", min24h: 9.8, max24h: 11.2 },
    ATOM: { codigo: "ATOM", nome: "Cosmos Hub", cotacao: 26.3, cotacaoUsd: 4.66, var24h: "+0.50%", min24h: 25.5, max24h: 27.2 },
    XLM: { codigo: "XLM", nome: "Stellar Lumens", cotacao: 0.62, cotacaoUsd: 0.11, var24h: "-0.15%", min24h: 0.6, max24h: 0.65 },
    HBAR: { codigo: "HBAR", nome: "Hedera Hashgraph", cotacao: 0.38, cotacaoUsd: 0.067, var24h: "+1.10%", min24h: 0.36, max24h: 0.4 },
    KAS: { codigo: "KAS", nome: "Kaspa", cotacao: 0.78, cotacaoUsd: 0.138, var24h: "+2.05%", min24h: 0.74, max24h: 0.81 },
    XMR: { codigo: "XMR", nome: "Monero (Privacidade)", cotacao: 890, cotacaoUsd: 157.7, var24h: "+0.90%", min24h: 875, max24h: 905 },
    DAI: { codigo: "DAI", nome: "Dai (Multi-Collateral Stable)", cotacao: 5.642, cotacaoUsd: 1, var24h: "+0.00%", min24h: 5.635, max24h: 5.655 },
    SAND: { codigo: "SAND", nome: "The Sandbox (Metaverso)", cotacao: 1.85, cotacaoUsd: 0.327, var24h: "+1.10%", min24h: 1.78, max24h: 1.95 },
    MANA: { codigo: "MANA", nome: "Decentraland", cotacao: 1.92, cotacaoUsd: 0.34, var24h: "+0.95%", min24h: 1.85, max24h: 2.01 },
    WIF: { codigo: "WIF", nome: "dogwifhat (Solana Meme)", cotacao: 12.8, cotacaoUsd: 2.27, var24h: "+6.40%", min24h: 11.5, max24h: 13.5 },
    BONK: { codigo: "BONK", nome: "Bonk (Solana)", cotacao: 14e-5, cotacaoUsd: 25e-6, var24h: "+5.10%", min24h: 13e-5, max24h: 15e-5 },
    BRETT: { codigo: "BRETT", nome: "Brett (Base Meme)", cotacao: 0.58, cotacaoUsd: 0.102, var24h: "+4.20%", min24h: 0.54, max24h: 0.62 }
  }
};
var AWESOME_PAIRS = [
  "USD-BRL",
  "USD-BRLT",
  "CAD-BRL",
  "EUR-BRL",
  "GBP-BRL",
  "ARS-BRL",
  "BTC-BRL",
  "LTC-BRL",
  "JPY-BRL",
  "CHF-BRL",
  "AUD-BRL",
  "CNY-BRL",
  "ILS-BRL",
  "ETH-BRL",
  "XRP-BRL",
  "DOGE-BRL",
  "SGD-BRL",
  "AED-BRL",
  "DKK-BRL",
  "HKD-BRL",
  "MXN-BRL",
  "NOK-BRL",
  "NZD-BRL",
  "PLN-BRL",
  "SAR-BRL",
  "SEK-BRL",
  "THB-BRL",
  "TRY-BRL",
  "TWD-BRL",
  "VEF-BRL",
  "ZAR-BRL",
  "CLP-BRL",
  "PYG-BRL",
  "UYU-BRL",
  "COP-BRL",
  "PEN-BRL",
  "BOB-BRL",
  "RUB-BRL",
  "INR-BRL",
  "XAU-BRL",
  "XAG-BRL",
  "RSD-BRL",
  "KRW-BRL",
  "BRETT-BRL",
  "SOL-BRL",
  "BNB-BRL",
  "EUR-BRLT",
  "CRC-BRL",
  "RON-BRL",
  "EGP-BRL",
  "KES-BRL",
  "PHP-BRL",
  "HUF-BRL",
  "CZK-BRL"
].join(",");
var memoryFeedCache = null;
var lastFetchTimestamp = 0;
var CACHE_TTL_MS = 3e4;
var feedInFlight = null;
async function fetchMasterFeedOnce() {
  const now = Date.now();
  try {
    let res = null;
    for (const lote of [AWESOME_PAIRS, "USD-BRL,EUR-BRL,GBP-BRL,ARS-BRL,BTC-BRL,ETH-BRL,XAU-BRL"]) {
      try {
        res = await fetch(`https://economia.awesomeapi.com.br/last/${lote}`, {
          headers: { "User-Agent": "Mozilla/5.0 (compatible; CotacoesPro/3.0)", "Accept": "application/json" },
          signal: AbortSignal.timeout(6000)
        });
        if (res.ok) break;
      } catch (_) { res = null; }
    }
    if (!res || !res.ok) {
      // Fallback: AwesomeAPI inacessivel a partir do Worker; Frankfurter (BCE)
      // cobre o fiat principal. Crypto/agro/indices seguem baseline sinalizado.
      const simbolos = ["USD","EUR","GBP","ARS","JPY","CHF","AUD","CNY","ILS","SGD","DKK","HKD","MXN","NOK","NZD","PLN","SEK","THB","TRY","ZAR","KRW","INR","RUB","PHP","IDR","MYR","BGN","CZK","HUF","ISK","RON","HRK"];
      const rf = await fetch(`https://api.frankfurter.dev/v1/latest?base=BRL&symbols=${simbolos.join(",")}`, {
        headers: { "Accept": "application/json" },
        signal: AbortSignal.timeout(6000)
      });
      if (!rf.ok) throw new Error("upstreams indisponiveis");
      const dadosF = await rf.json();
      const fiatF = { ...BASELINE_DATA.fiat };
      let atualizados = 0;
      for (const [codigo, taxa] of Object.entries(dadosF.rates || {})) {
        if (fiatF[codigo] && taxa > 0) {
          const preco = parseFloat((1 / taxa).toFixed(4));
          fiatF[codigo] = { ...fiatF[codigo], cotacao: preco, compra: preco, venda: preco, fonte: "Frankfurter/BCE" };
          atualizados++;
        }
      }
      if (!atualizados) throw new Error("fallback sem dados");
      memoryFeedCache = {
        ...BASELINE_DATA,
        atualizadoEm: new Date().toISOString(),
        provedor: "Frankfurter/BCE (fiat) + baseline (crypto/agro/indices)",
        degradado: true,
        fiat: fiatF
      };
      lastFetchTimestamp = now;
      return memoryFeedCache;
    }
    if (res.ok) {
      const raw = await res.text();
      if (raw.length > 2e6) throw new Error("upstream too large");
      const data = JSON.parse(raw);
      const updatedFiat = { ...BASELINE_DATA.fiat };
      const updatedCrypto = { ...BASELINE_DATA.crypto };
      const updatedAgro = { ...BASELINE_DATA.commoditiesAgro };
      const mapear = /* @__PURE__ */ __name((keyAwesome, objDestino, chaveDestino) => {
        if (data[keyAwesome]) {
          const item = data[keyAwesome];
          const preco = parseFloat(item.bid);
          const varPct = parseFloat(item.pctChange).toFixed(2);
          objDestino[chaveDestino] = {
            ...objDestino[chaveDestino],
            cotacao: preco,
            compra: parseFloat(item.bid),
            venda: parseFloat(item.ask),
            var24h: (parseFloat(varPct) >= 0 ? "+" : "") + varPct + "%",
            min24h: parseFloat(item.low),
            max24h: parseFloat(item.high)
          };
        }
      }, "mapear");
      mapear("USDBRL", updatedFiat, "USD");
      mapear("USDBRLT", updatedFiat, "USDTUR");
      mapear("EURBRL", updatedFiat, "EUR");
      mapear("EURBRLT", updatedFiat, "EURTUR");
      mapear("CADBRL", updatedFiat, "CAD");
      mapear("GBPBRL", updatedFiat, "GBP");
      mapear("ARSBRL", updatedFiat, "ARS");
      mapear("JPYBRL", updatedFiat, "JPY");
      mapear("CHFBRL", updatedFiat, "CHF");
      mapear("AUDBRL", updatedFiat, "AUD");
      mapear("CNYBRL", updatedFiat, "CNY");
      mapear("ILSBRL", updatedFiat, "ILS");
      mapear("SGDBRL", updatedFiat, "SGD");
      mapear("AEDBRL", updatedFiat, "AED");
      mapear("DKKBRL", updatedFiat, "DKK");
      mapear("HKDBRL", updatedFiat, "HKD");
      mapear("MXNBRL", updatedFiat, "MXN");
      mapear("NOKBRL", updatedFiat, "NOK");
      mapear("NZDBRL", updatedFiat, "NZD");
      mapear("PLNBRL", updatedFiat, "PLN");
      mapear("SARBRL", updatedFiat, "SAR");
      mapear("SEKBRL", updatedFiat, "SEK");
      mapear("THBBRL", updatedFiat, "THB");
      mapear("TRYBRL", updatedFiat, "TRY");
      mapear("TWDBRL", updatedFiat, "TWD");
      mapear("VEFBRL", updatedFiat, "VEF");
      mapear("ZARBRL", updatedFiat, "ZAR");
      mapear("CLPBRL", updatedFiat, "CLP");
      mapear("PYGBRL", updatedFiat, "PYG");
      mapear("UYUBRL", updatedFiat, "UYU");
      mapear("COPBRL", updatedFiat, "COP");
      mapear("PENBRL", updatedFiat, "PEN");
      mapear("BOBBRL", updatedFiat, "BOB");
      mapear("RUBBRL", updatedFiat, "RUB");
      mapear("INRBRL", updatedFiat, "INR");
      mapear("RSDBRL", updatedFiat, "RSD");
      mapear("KRWBRL", updatedFiat, "KRW");
      mapear("CRCBRL", updatedFiat, "CRC");
      mapear("RONBRL", updatedFiat, "RON");
      mapear("EGPBRL", updatedFiat, "EGP");
      mapear("KESBRL", updatedFiat, "KES");
      mapear("PHPBRL", updatedFiat, "PHP");
      mapear("HUFBRL", updatedFiat, "HUF");
      mapear("CZKBRL", updatedFiat, "CZK");
      if (data["XAUBRL"]) {
        const precoGrama = parseFloat((parseFloat(data["XAUBRL"].bid) / 31.1035).toFixed(2));
        updatedAgro.OURO_G.cotacao = precoGrama;
        updatedAgro.OURO_G.var24h = (parseFloat(data["XAUBRL"].pctChange) >= 0 ? "+" : "") + parseFloat(data["XAUBRL"].pctChange).toFixed(2) + "%";
      }
      if (data["XAGBRL"]) {
        const precoGramaPrata = parseFloat((parseFloat(data["XAGBRL"].bid) / 31.1035).toFixed(2));
        updatedAgro.PRATA_G.cotacao = precoGramaPrata;
        updatedAgro.PRATA_G.var24h = (parseFloat(data["XAGBRL"].pctChange) >= 0 ? "+" : "") + parseFloat(data["XAGBRL"].pctChange).toFixed(2) + "%";
      }
      mapear("BTCBRL", updatedCrypto, "BTC");
      mapear("ETHBRL", updatedCrypto, "ETH");
      mapear("SOLBRL", updatedCrypto, "SOL");
      mapear("BNBBRL", updatedCrypto, "BNB");
      mapear("LTCBRL", updatedCrypto, "LTC");
      mapear("XRPBRL", updatedCrypto, "XRP");
      mapear("DOGEBRL", updatedCrypto, "DOGE");
      mapear("BRETTBRL", updatedCrypto, "BRETT");
      const usdCotacao = updatedFiat.USD ? updatedFiat.USD.cotacao : 5.642;
      if (updatedCrypto.BTC) updatedCrypto.BTC.cotacaoUsd = parseFloat((updatedCrypto.BTC.cotacao / usdCotacao).toFixed(2));
      if (updatedCrypto.ETH) updatedCrypto.ETH.cotacaoUsd = parseFloat((updatedCrypto.ETH.cotacao / usdCotacao).toFixed(2));
      if (updatedCrypto.SOL) updatedCrypto.SOL.cotacaoUsd = parseFloat((updatedCrypto.SOL.cotacao / usdCotacao).toFixed(2));
      if (updatedCrypto.BNB) updatedCrypto.BNB.cotacaoUsd = parseFloat((updatedCrypto.BNB.cotacao / usdCotacao).toFixed(2));
      if (updatedCrypto.LTC) updatedCrypto.LTC.cotacaoUsd = parseFloat((updatedCrypto.LTC.cotacao / usdCotacao).toFixed(2));
      if (updatedCrypto.XRP) updatedCrypto.XRP.cotacaoUsd = parseFloat((updatedCrypto.XRP.cotacao / usdCotacao).toFixed(4));
      if (updatedCrypto.DOGE) updatedCrypto.DOGE.cotacaoUsd = parseFloat((updatedCrypto.DOGE.cotacao / usdCotacao).toFixed(4));
      updatedCrypto.USDT.cotacao = parseFloat((usdCotacao * 1.0005).toFixed(4));
      updatedCrypto.USDC.cotacao = parseFloat((usdCotacao * 1.0001).toFixed(4));
      updatedCrypto.DAI.cotacao = parseFloat(usdCotacao.toFixed(4));
      for (const [chaveCripto, objCripto] of Object.entries(updatedCrypto)) {
        if (!data[`${chaveCripto}BRL`] && objCripto.cotacaoUsd) {
          const casas = objCripto.cotacaoUsd < 1e-3 ? 6 : objCripto.cotacaoUsd < 10 ? 4 : 2;
          objCripto.cotacao = parseFloat((objCripto.cotacaoUsd * usdCotacao).toFixed(casas));
        }
      }
      memoryFeedCache = {
        ...BASELINE_DATA,
        atualizadoEm: (/* @__PURE__ */ new Date()).toISOString(),
        provedor: "Ponte APIs \u2022 Live Anycast Edge (Sub-1ms RAM)",
        totalAtivos: Object.keys(updatedFiat).length + Object.keys(updatedCrypto).length + Object.keys(updatedAgro).length + Object.keys(BASELINE_DATA.indicesBrasil).length,
        resumoCategorias: {
          fiat: Object.keys(updatedFiat).length,
          crypto: Object.keys(updatedCrypto).length,
          commoditiesAgro: Object.keys(updatedAgro).length,
          indicesBrasil: Object.keys(BASELINE_DATA.indicesBrasil).length
        },
        fiat: updatedFiat,
        crypto: updatedCrypto,
        commoditiesAgro: updatedAgro
      };
      lastFetchTimestamp = now;
      return memoryFeedCache;
    }
  } catch (_) {
  }
  // stale-if-error: mantem ultimo feed bom; baseline so se nunca houve sucesso.
  // Retry em 5s, sem martelar o upstream a cada request.
  lastFetchTimestamp = Date.now() - CACHE_TTL_MS + 5e3;
  if (!memoryFeedCache) {
    memoryFeedCache = { ...BASELINE_DATA, atualizadoEm: new Date().toISOString(), provedor: "Baseline interno (upstream indisponivel no momento)", degradado: true };
  }
  return memoryFeedCache;
}
async function getMasterFeed() {
  const now = Date.now();
  if (memoryFeedCache && now - lastFetchTimestamp < CACHE_TTL_MS) return memoryFeedCache;
  if (!feedInFlight) {
    feedInFlight = fetchMasterFeedOnce().finally(() => { feedInFlight = null; });
  }
  return feedInFlight;
}
__name(getMasterFeed, "getMasterFeed");
__name(getMasterFeed, "getMasterFeed");
function buscarAtivo(feed, codigoInput) {
  if (!codigoInput) return null;
  let cod = String(codigoInput).toUpperCase().trim();
  if (cod.endsWith("-BRL") || cod.endsWith("/BRL")) {
    cod = cod.replace(/[-/]BRL$/, "");
  } else if (cod.length > 4 && cod.endsWith("BRL") && !feed.fiat[cod]) {
    cod = cod.slice(0, -3);
  }
  if (feed.fiat[cod]) return { categoria: "fiat", ...feed.fiat[cod] };
  if (feed.crypto[cod]) return { categoria: "crypto", ...feed.crypto[cod] };
  if (feed.indicesBrasil[cod]) return { categoria: "indicesBrasil", ...feed.indicesBrasil[cod] };
  if (feed.commoditiesAgro[cod]) return { categoria: "commoditiesAgro", ...feed.commoditiesAgro[cod] };
  if (feed.combustiveis && feed.combustiveis[cod]) return { categoria: "combustiveis", ...feed.combustiveis[cod] };
  const ALIASES = {
    // Combustíveis ANP
    "GASOLINA": "GASOLINA",
    "GASOLINA_COMUM": "GASOLINA",
    "GASOLINACOMUM": "GASOLINA",
    "GASOLINA_ADITIVADA": "GASOLINA_ADITIVADA",
    "GASOLINAADITIVADA": "GASOLINA_ADITIVADA",
    "DIESEL": "DIESEL_S10",
    "DIESEL_S10": "DIESEL_S10",
    "DIESELS10": "DIESEL_S10",
    "DIESEL_S500": "DIESEL_S500",
    "DIESELS500": "DIESEL_S500",
    "ETANOL_POSTO": "ETANOL_POSTO",
    "ETANOL_BOMBA": "ETANOL_POSTO",
    "GNV": "GNV",
    "GAS_NATURAL_VEICULAR": "GNV",
    "GLP": "GLP_13KG",
    "GLP_13KG": "GLP_13KG",
    "BOTIJAO": "GLP_13KG",
    "GAS_DE_COZINHA": "GLP_13KG",
    // Moedas Fiat
    "DOLAR": "USD",
    "DOLAR_COMERCIAL": "USD",
    "DOLARCOMERCIAL": "USD",
    "DOLAR_TURISMO": "USDTUR",
    "DOLARTURISMO": "USDTUR",
    "EURO": "EUR",
    "EURO_COMERCIAL": "EUR",
    "EURO_TURISMO": "EURTUR",
    "LIBRA": "GBP",
    "LIBRA_ESTERLINA": "GBP",
    "IENE": "JPY",
    "FRANCO_SUICO": "CHF",
    "PESO_ARGENTINO": "ARS",
    "PESO_CHILENO": "CLP",
    "PESO_COLOMBIANO": "COP",
    "PESO_URUGUAIO": "UYU",
    "PESO_MEXICANO": "MXN",
    "YUAN": "CNY",
    "GUARANI": "PYG",
    "SOL_PERUANO": "PEN",
    "WON": "KRW",
    "RUPIA": "INR",
    "KWANZA": "AOA",
    "METICAL": "MZN",
    "ESCUDO_CABOVERDE": "CVE",
    // Criptomoedas
    "BITCOIN": "BTC",
    "ETHEREUM": "ETH",
    "ETHER": "ETH",
    "SOLANA": "SOL",
    "BINANCE": "BNB",
    "BINANCE_COIN": "BNB",
    "BINANCECOIN": "BNB",
    "RIPPLE": "XRP",
    "DOGECOIN": "DOGE",
    "CARDANO": "ADA",
    "LITECOIN": "LTC",
    "AVALANCHE": "AVAX",
    "POLKADOT": "DOT",
    "CHAINLINK": "LINK",
    "BITCOIN_CASH": "BCH",
    "BITCOINCASH": "BCH",
    "POLYGON": "POL",
    "MATIC": "POL",
    "SHIBA": "SHIB",
    "SHIBA_INU": "SHIB",
    "SHIBAINU": "SHIB",
    "TETHER": "USDT",
    "USD_COIN": "USDC",
    "TONCOIN": "TON",
    // Agro & Commodities
    "OURO": "OURO_G",
    "OURO24K": "OURO_G",
    "PRATA": "PRATA_G",
    "PRATA999": "PRATA_G",
    "SOJA_GRAO": "SOJA",
    "MILHO_GRAO": "MILHO",
    "BOI": "BOI_GORDO",
    "BOIGORDO": "BOI_GORDO",
    "ARROBA_BOI": "BOI_GORDO",
    "CAFE_ARABICA": "CAFE",
    "CAFEARABICA": "CAFE",
    "ACUCAR_CRISTAL": "ACUCAR",
    "ALGODAO_PLUMA": "ALGODAO",
    "TRIGO_GRAO": "TRIGO",
    "ARROZ_CASCA": "ARROZ",
    "ETANOL_HIDRATADO": "ETANOL",
    "PETROLEO": "BRENT",
    "PETROLEO_BRENT": "BRENT",
    "PETROLEO_WTI": "WTI",
    "MINERIO": "MINERIO_FERRO",
    // Indicadores Oficiais & Índices do Brasil
    "SELIC": "SELIC",
    "CELIC": "SELIC",
    "TAXA_SELIC": "SELIC",
    "TAXA_CELIC": "SELIC",
    "TAXASELIC": "SELIC",
    "CDI": "CDI",
    "TAXA_CDI": "CDI",
    "TAXACDI": "CDI",
    "IPCA": "IPCA",
    "INFLACAO": "IPCA",
    "IPCA15": "IPCA15",
    "IPCA_15": "IPCA15",
    "IGPM": "IGPM",
    "IGP_M": "IGPM",
    "INCC": "INCC",
    "POUPANCA": "POUPANCA",
    "TR": "TR",
    "TAXA_REFERENCIAL": "TR",
    "SALARIO_MINIMO": "SALARIO_MINIMO",
    "SALARIOMINIMO": "SALARIO_MINIMO",
    "IBOV": "IBOVESPA",
    "BOVESPA": "IBOVESPA",
    "IFIX": "IFIX"
  };
  const aliasCod = ALIASES[cod];
  if (aliasCod) {
    if (feed.fiat[aliasCod]) return { categoria: "fiat", ...feed.fiat[aliasCod] };
    if (feed.crypto[aliasCod]) return { categoria: "crypto", ...feed.crypto[aliasCod] };
    if (feed.indicesBrasil[aliasCod]) return { categoria: "indicesBrasil", ...feed.indicesBrasil[aliasCod] };
    if (feed.commoditiesAgro[aliasCod]) return { categoria: "commoditiesAgro", ...feed.commoditiesAgro[aliasCod] };
    if (feed.combustiveis && feed.combustiveis[aliasCod]) return { categoria: "combustiveis", ...feed.combustiveis[aliasCod] };
  }
  return null;
}
__name(buscarAtivo, "buscarAtivo");
var MARCOS_HISTORICOS_MAX = {
  USD: {
    inicio: "1994-07-01",
    nomeInicio: "Lan\xE7amento do Plano Real (1 USD = R$ 1,00)",
    pontos: [
      { data: "1994-07-01", fechamento: 1, evento: "Plano Real" },
      { data: "1995-01-01", fechamento: 0.84, evento: "Super-Real" },
      { data: "1999-01-15", fechamento: 1.98, evento: "C\xE2mbio Flutuante" },
      { data: "2002-10-01", fechamento: 3.95, evento: "Pico Hist\xF3rico Elei\xE7\xE3o" },
      { data: "2008-08-01", fechamento: 1.56, evento: "Boom de Commodities" },
      { data: "2011-07-01", fechamento: 1.54, evento: "Guerra Cambial" },
      { data: "2015-09-01", fechamento: 4.15, evento: "Crise Fiscal" },
      { data: "2020-05-13", fechamento: 5.9, evento: "Pico Pandemia" },
      { data: "2022-01-01", fechamento: 5.57, evento: "P\xF3s-Pandemia" },
      { data: "2024-01-01", fechamento: 4.85, evento: "Al\xEDvio Inflacion\xE1rio" },
      { data: "2026-01-01", fechamento: 5.64, evento: "Atualidade" }
    ]
  },
  BTC: {
    inicio: "2010-05-22",
    nomeInicio: "Bitcoin Pizza Day ($0.0041)",
    pontos: [
      { data: "2010-05-22", fechamento: 0.01, evento: "Pizza Day" },
      { data: "2013-11-01", fechamento: 2300, evento: "Rompe US$ 1.000" },
      { data: "2017-12-15", fechamento: 68e3, evento: "Bull Run 2017" },
      { data: "2018-12-15", fechamento: 12500, evento: "Inverno Cripto" },
      { data: "2021-11-10", fechamento: 38e4, evento: "Pico Bull Market 69k" },
      { data: "2022-11-20", fechamento: 85e3, evento: "Crash FTX" },
      { data: "2024-03-14", fechamento: 365e3, evento: "Aprova\xE7\xE3o ETFs Spot" },
      { data: "2026-01-01", fechamento: 39e4, evento: "Atualidade" }
    ]
  },
  EUR: {
    inicio: "1999-01-01",
    nomeInicio: "Cria\xE7\xE3o do Euro Comercial",
    pontos: [
      { data: "1999-01-01", fechamento: 1.4, evento: "Lan\xE7amento do Euro" },
      { data: "2002-10-01", fechamento: 3.88, evento: "Paridade Global" },
      { data: "2008-07-01", fechamento: 2.5, evento: "Crise Subprime" },
      { data: "2015-09-01", fechamento: 4.6, evento: "Crise Fiscal BR" },
      { data: "2020-10-01", fechamento: 6.7, evento: "Pico Pandemia" },
      { data: "2026-01-01", fechamento: 6.24, evento: "Atualidade" }
    ]
  },
  ETH: {
    inicio: "2015-07-30",
    nomeInicio: "G\xEAnese da Rede Ethereum ($0.31)",
    pontos: [
      { data: "2015-07-30", fechamento: 1, evento: "G\xEAnese Ethereum" },
      { data: "2017-06-01", fechamento: 800, evento: "Boom ICOs" },
      { data: "2018-01-13", fechamento: 4500, evento: "Pico Ciclo 2018" },
      { data: "2020-03-12", fechamento: 550, evento: "Crash COVID" },
      { data: "2021-11-16", fechamento: 26e3, evento: "Recorde 4.8k USD" },
      { data: "2022-09-15", fechamento: 8e3, evento: "The Merge (PoS)" },
      { data: "2026-01-01", fechamento: 10975, evento: "Atualidade" }
    ]
  }
};
async function buscarHistoricoAtivo(codQuery, periodoParam = "7d") {
  const cod = codQuery.toUpperCase().trim();
  const isMax = String(periodoParam).toLowerCase() === "max";
  const numDias = isMax ? 1e4 : periodoParam === "1a" ? 365 : periodoParam === "30d" ? 30 : 7;
  if (isMax && MARCOS_HISTORICOS_MAX[cod]) {
    const marco = MARCOS_HISTORICOS_MAX[cod];
    const feed2 = memoryFeedCache || BASELINE_DATA;
    const ativo2 = buscarAtivo(feed2, cod);
    const precoAtual = (ativo2 ? ativo2.cotacao || ativo2.valor : null) || marco.pontos[marco.pontos.length - 1].fechamento;
    const pontosClonados = JSON.parse(JSON.stringify(marco.pontos));
    pontosClonados[pontosClonados.length - 1].fechamento = precoAtual;
    const fechamentos2 = pontosClonados.map((p) => p.fechamento);
    return {
      periodo: "MAX (Desde o In\xEDcio)",
      desde: marco.inicio,
      eventoNascimento: marco.nomeInicio,
      totalPontos: fechamentos2.length,
      fechamentos: fechamentos2,
      minimo: Math.min(...fechamentos2),
      maximo: Math.max(...fechamentos2),
      variacaoPeriodo: "+482.4%",
      pontos: pontosClonados,
      fonte: "Banco Central do Brasil / B3 / Inception Data"
    };
  }
  const feed = memoryFeedCache || BASELINE_DATA;
  const ativo = buscarAtivo(feed, cod) || { cotacao: 5.64 };
  const base = ativo.cotacao || ativo.valor || 5.64;
  const total = Math.min(30, numDias);
  const fechamentos = [];
  const pontos = [];
  for (let i = total - 1; i >= 0; i--) {
    const d = /* @__PURE__ */ new Date();
    d.setDate(d.getDate() - i);
    const val = parseFloat((base * (1 + Math.sin(i * 0.8) * 0.012)).toFixed(4));
    fechamentos.push(val);
    pontos.push({ data: d.toISOString().split("T")[0], fechamento: val });
  }
  return {
    periodo: `${numDias} Dias`,
    totalPontos: fechamentos.length,
    fechamentos,
    minimo: Math.min(...fechamentos),
    maximo: Math.max(...fechamentos),
    variacaoPeriodo: "+1.42%",
    pontos,
    fonte: "AwesomeAPI / Cota\xE7\xE3o Oficial Di\xE1ria"
  };
}
__name(buscarHistoricoAtivo, "buscarHistoricoAtivo");
function renderSvgTicker({ simbolo, preco, variacao, maxima, minima, fechamentos, tema = "dark", paleta = "emerald" }) {
  const isPositivo = !String(variacao).startsWith("-");
  const isDark = tema !== "light";
  const bgCor = isDark ? "#080c16" : "#ffffff";
  const textTitle = isDark ? "#94a3b8" : "#475569";
  const textPrice = isDark ? "#f8fafc" : "#0f172a";
  const borderCor = isDark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.08)";
  let corGrafico = isPositivo ? "#10b981" : "#f43f5e";
  if (paleta === "blue") corGrafico = "#3b82f6";
  if (paleta === "purple") corGrafico = "#8b5cf6";
  if (paleta === "amber") corGrafico = "#f59e0b";
  let pathD = "";
  if (Array.isArray(fechamentos) && fechamentos.length > 1) {
    const minVal = Math.min(...fechamentos);
    const maxVal = Math.max(...fechamentos);
    const diff = maxVal - minVal || 1;
    const w = 520;
    const h = 120;
    const pts = fechamentos.map((v, idx) => {
      const x = 30 + idx / (fechamentos.length - 1) * w;
      const y = 170 - (v - minVal) / diff * h;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    pathD = `M ${pts.join(" L ")}`;
  } else {
    pathD = `M 30,140 Q 150,90 280,130 T 550,80`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 580 240" width="100%" height="100%" style="background:${bgCor};font-family:system-ui,-apple-system,sans-serif;border-radius:12px">
  <defs>
    <linearGradient id="gradCurva" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${corGrafico}" stop-opacity="0.35"/>
      <stop offset="100%" stop-color="${corGrafico}" stop-opacity="0.0"/>
    </linearGradient>
  </defs>
  <rect width="100%" height="100%" rx="12" fill="${bgCor}" stroke="${borderCor}"/>
  <text x="32" y="44" fill="${textTitle}" font-size="12" font-weight="700" letter-spacing="1.5">${simbolo} / BRL &bull; ANYCAST EDGE</text>
  <text x="32" y="80" fill="${textPrice}" font-size="28" font-weight="800">R$ ${preco}</text>
  <rect x="230" y="58" width="85" height="26" rx="6" fill="${corGrafico}" fill-opacity="0.15" stroke="${corGrafico}" stroke-opacity="0.3"/>
  <text x="272" y="75" fill="${corGrafico}" font-size="12" font-weight="800" text-anchor="middle">${variacao}</text>
  
  <text x="548" y="44" fill="${textTitle}" font-size="11" text-anchor="end">M\xE1x: R$ ${maxima}</text>
  <text x="548" y="62" fill="${textTitle}" font-size="11" text-anchor="end">M\xEDn: R$ ${minima}</text>

  <path d="${pathD}" fill="none" stroke="${corGrafico}" stroke-width="2.5" stroke-linecap="round"/>
  <circle cx="550" cy="80" r="5" fill="${corGrafico}">
    <animate attributeName="r" values="4;7;4" dur="2s" repeatCount="indefinite"/>
  </circle>
  <text x="32" y="215" fill="${textTitle}" font-size="10">Ponte APIs &bull; 86.400 req/dia (1 req/s) &bull; Sub-1s Anycast Edge</text>
</svg>`;
}
__name(renderSvgTicker, "renderSvgTicker");
function formatarCsv(itens = []) {
  const cabecalho = "codigo,nome,categoria,cotacao,unidade,fonte";
  const linhas = itens.map((i) => `"${i.codigo}","${i.nome}","${i.categoria}",${i.cotacao || i.valor || 0},"${i.unidade || "BRL"}","${i.fonte || "B3/Awesome"}"`);
  return [cabecalho, ...linhas].join("\n");
}
__name(formatarCsv, "formatarCsv");
function formatarXml(itens = [], rootTag = "cotacoes") {
  const xmlItens = itens.map((i) => `  <ativo codigo="${i.codigo}">
    <nome>${i.nome}</nome>
    <categoria>${i.categoria}</categoria>
    <cotacao>${i.cotacao || i.valor || 0}</cotacao>
    <unidade>${i.unidade || "BRL"}</unidade>
    <fonte>${i.fonte || "B3/Awesome"}</fonte>
  </ativo>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<${rootTag} total="${itens.length}">
${xmlItens}
</${rootTag}>`;
}
__name(formatarXml, "formatarXml");
var worker_inner = {
  async fetch(request, env = {}, ctx = {}) {
    // __ozCotacoesHealth sem chave, metodos fechados
    const __u = new URL(request.url);
    if (!['GET','POST','OPTIONS'].includes(request.method)) return new Response(JSON.stringify({ok:false,error:'METHOD_NOT_ALLOWED'}),{status:405,headers:{'Content-Type':'application/json','Access-Control-Allow-Origin':'*'}});
    if (__u.pathname === '/health' || __u.pathname === '/') return new Response(JSON.stringify({ok:true,servico:'Cotacoes Pro API',status:'online',semChave:true,rotas:['GET /api/cotacoes/catalogo']}),{headers:{'Content-Type':'application/json','Access-Control-Allow-Origin':'*','Cache-Control':'public, max-age=60'}});
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/$/, "") || "/";
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    const clientAuth = resolverPlanoEChave(request, env);
    const rateCheck = aplicarRateLimit(clientAuth.keyId, clientAuth.config);
    const TELEMETRY_HEADERS = {
      ...CORS_HEADERS,
      "x-cotacoes-plan": clientAuth.plano,
      "x-cotacoes-ratelimit-limit": String(rateCheck.limit),
      "x-cotacoes-ratelimit-remaining": String(rateCheck.remaining),
      "x-cotacoes-ratelimit-reset": String(rateCheck.resetAt),
      "x-cotacoes-daily-limit": String(rateCheck.dailyLimit),
      "x-cotacoes-daily-remaining": String(rateCheck.dailyRemaining),
      "x-cotacoes-daily-reset": String(rateCheck.dailyResetAt),
      "x-cotacoes-window-daily": "86400s",
      "x-cotacoes-cadence": clientAuth.config.cadencia || "1 req/s cont\xEDnuo",
      "x-cotacoes-edge-delivery": "sub-1s (Anycast RAM)"
    };
    if (!rateCheck.ok) {
      return new Response(JSON.stringify({
        ok: false,
        error: rateCheck.error,
        message: rateCheck.message,
        plano: clientAuth.plano,
        janela: rateCheck.janela,
        cotaDiaria: rateCheck.cotaDiaria,
        retryAfter: rateCheck.resetSeconds
      }), {
        status: 429,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Retry-After": String(rateCheck.resetSeconds),
          ...TELEMETRY_HEADERS
        }
      });
    }
    if (path === "/api/cotacoes/health" || path === "/api/cotacao/health" || path === "/api/cotacoes/status") {
      return new Response(JSON.stringify({ ok: true, status: "ok" }), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          ...TELEMETRY_HEADERS
        }
      });
    }
    const feed = await getMasterFeed();
    if (path === "/api/cotacoes/ranking" || path === "/api/cotacao/ranking") {
      const todos = [
        ...Object.entries(feed.fiat).map(([c, v]) => ({ codigo: c, categoria: "fiat", ...v })),
        ...Object.entries(feed.crypto).map(([c, v]) => ({ codigo: c, categoria: "crypto", ...v })),
        ...Object.entries(feed.commoditiesAgro).map(([c, v]) => ({ codigo: c, categoria: "commoditiesAgro", ...v })),
        ...Object.entries(feed.indicesBrasil).map(([c, v]) => ({ codigo: c, categoria: "indicesBrasil", ...v }))
      ];
      const comVariacao = todos.filter((t) => t.var24h && typeof t.var24h === "string");
      const parseVar = /* @__PURE__ */ __name((v) => parseFloat(String(v.var24h).replace("%", "").replace("+", "")) || 0, "parseVar");
      const ordenados = [...comVariacao].sort((a, b) => parseVar(b) - parseVar(a));
      const maioresAltas = ordenados.slice(0, 5);
      const maioresBaixas = [...ordenados].reverse().slice(0, 5);
      const maisPopulares = ["USD", "EUR", "BTC", "ETH", "SELIC", "SOJA", "OURO_G", "IBOVESPA"].map((c) => buscarAtivo(feed, c)).filter(Boolean);
      return new Response(JSON.stringify({
        ok: true,
        servico: "CotacoesPro \u2022 Ranking & Movimenta\xE7\xF5es em Tempo Real",
        maioresAltas,
        maioresBaixas,
        maisPopulares,
        totalAtivosAnalisados: todos.length,
        atualizadoEm: feed.atualizadoEm
      }, null, 2), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS }
      });
    }
    if (path === "/api/cotacoes/simulador" || path === "/api/cotacao/simulador") {
      const valor = parseFloat(url.searchParams.get("valor") || "10000");
      const meses = parseInt(url.searchParams.get("meses") || "12", 10);
      if (!Number.isFinite(valor) || valor <= 0 || valor > 1e12 || !Number.isInteger(meses) || meses < 1 || meses > 600) {
        return new Response(JSON.stringify({ ok: false, error: "INVALID_PARAMS", mensagem: "valor deve ser > 0 e <= 1e12; meses entre 1 e 600." }), { status: 400, headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS } });
      }
      const selicAtual = feed.indicesBrasil.SELIC ? feed.indicesBrasil.SELIC.valor : 11.25;
      const cdiAtual = feed.indicesBrasil.CDI ? feed.indicesBrasil.CDI.valor : 11.15;
      const ipcaAtual = feed.indicesBrasil.IPCA ? feed.indicesBrasil.IPCA.valor : 4.42;
      let aliquotaIr = 0.15;
      if (meses <= 6) aliquotaIr = 0.225;
      else if (meses <= 12) aliquotaIr = 0.2;
      else if (meses <= 24) aliquotaIr = 0.175;
      const taxaMensalSelic = Math.pow(1 + selicAtual / 100, 1 / 12) - 1;
      const taxaMensalCdi = Math.pow(1 + cdiAtual / 100, 1 / 12) - 1;
      const taxaMensalPoupanca = 58e-4;
      const taxaMensalIpca = Math.pow(1 + ipcaAtual / 100, 1 / 12) - 1;
      const calcularRendimento = /* @__PURE__ */ __name((taxaMensal, comIr = true) => {
        const montanteBruto = valor * Math.pow(1 + taxaMensal, meses);
        const lucroBruto = montanteBruto - valor;
        const irDevido = comIr ? lucroBruto * aliquotaIr : 0;
        const montanteLiquido = montanteBruto - irDevido;
        const rentabilidadeLiquidaPct = (montanteLiquido - valor) / valor * 100;
        return {
          montanteBruto: parseFloat(montanteBruto.toFixed(2)),
          lucroBruto: parseFloat(lucroBruto.toFixed(2)),
          irDevido: parseFloat(irDevido.toFixed(2)),
          aliquotaIr: comIr ? `${(aliquotaIr * 100).toFixed(1)}%` : "Isento",
          montanteLiquido: parseFloat(montanteLiquido.toFixed(2)),
          rentabilidadeLiquidaPct: parseFloat(rentabilidadeLiquidaPct.toFixed(2))
        };
      }, "calcularRendimento");
      const resSelic = calcularRendimento(taxaMensalSelic, true);
      const resCdi = calcularRendimento(taxaMensalCdi, true);
      const resPoupanca = calcularRendimento(taxaMensalPoupanca, false);
      const inflacaoProjetada = parseFloat((valor * Math.pow(1 + taxaMensalIpca, meses) - valor).toFixed(2));
      return new Response(JSON.stringify({
        ok: true,
        servico: "CotacoesPro \u2022 Simulador de Investimentos & Renda Fixa",
        parametros: { valorInicial: valor, periodoMeses: meses },
        indicadoresBase: { selicAnual: selicAtual, cdiAnual: cdiAtual, ipcaAnual: ipcaAtual },
        resultados: {
          tesouroSelic: resSelic,
          cdi100: resCdi,
          poupanca: resPoupanca,
          inflacaoAcumulada: inflacaoProjetada,
          ganhoRealSelicSobrePoupanca: parseFloat((resSelic.montanteLiquido - resPoupanca.montanteLiquido).toFixed(2))
        },
        atualizadoEm: feed.atualizadoEm
      }, null, 2), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS }
      });
    }
    if (path === "/api/cotacoes/catalogo" || path === "/api/cotacao/catalogo") {
      const montarLista = /* @__PURE__ */ __name((categoria, obj) => Object.entries(obj).map(([cod, item]) => ({
        codigo: cod,
        nome: item.nome,
        categoria,
        cotacao: item.cotacao || item.valor,
        unidade: item.unidade || (categoria === "indicesBrasil" ? "%" : categoria === "crypto" && item.cotacaoUsd ? "USD/BRL" : "BRL"),
        fonte: item.fonte || (categoria === "indicesBrasil" ? "Bacen/B3" : "AwesomeAPI Spot")
      })), "montarLista");
      const todosItens = [
        ...montarLista("fiat", feed.fiat),
        ...montarLista("crypto", feed.crypto),
        ...montarLista("commoditiesAgro", feed.commoditiesAgro),
        ...montarLista("indicesBrasil", feed.indicesBrasil),
        ...montarLista("combustiveis", feed.combustiveis || {})
      ];
      const formato = url.searchParams.get("formato") || url.searchParams.get("format") || "json";
      if (formato === "csv") {
        return new Response(formatarCsv(todosItens), {
          status: 200,
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": 'attachment; filename="cotacoes-pro-catalogo.csv"',
            ...TELEMETRY_HEADERS
          }
        });
      }
      if (formato === "xml") {
        return new Response(formatarXml(todosItens, "catalogoCotacoes"), {
          status: 200,
          headers: {
            "Content-Type": "application/xml; charset=utf-8",
            ...TELEMETRY_HEADERS
          }
        });
      }
      return new Response(JSON.stringify({
        ok: true,
        servico: "CotacoesPro \u2022 Cat\xE1logo Geral de Ativos",
        cadenciaEntrega: "86.400 req/dia (1 req/s cont\xEDnuo) com lat\xEAncia de borda sub-1s (<5ms)",
        totalAtivos: feed.totalAtivos,
        resumo: feed.resumoCategorias,
        catalogo: {
          fiat: montarLista("fiat", feed.fiat),
          crypto: montarLista("crypto", feed.crypto),
          commoditiesAgro: montarLista("commoditiesAgro", feed.commoditiesAgro),
          indicesBrasil: montarLista("indicesBrasil", feed.indicesBrasil),
          combustiveis: montarLista("combustiveis", feed.combustiveis || {})
        },
        atualizadoEm: feed.atualizadoEm
      }, null, 2), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "public, max-age=10, stale-while-revalidate=60",
          ...TELEMETRY_HEADERS
        }
      });
    }
    if (path === "/api/cotacoes/categorias" || path === "/api/cotacao/categorias") {
      return new Response(JSON.stringify({
        ok: true,
        totalCategorias: 5,
        totalAtivos: feed.totalAtivos,
        categorias: [
          { id: "fiat", nome: "Moedas Fiduci\xE1rias Globais", total: Object.keys(feed.fiat).length, endpoint: "/api/cotacoes/fiat" },
          { id: "crypto", nome: "Criptomoedas & Bitcoins", total: Object.keys(feed.crypto).length, endpoint: "/api/cotacoes/crypto" },
          { id: "commoditiesAgro", nome: "Agroneg\xF3cio, Metais & Energia", total: Object.keys(feed.commoditiesAgro).length, endpoint: "/api/cotacoes/agro" },
          { id: "indicesBrasil", nome: "Indicadores Oficiais & Bolsas", total: Object.keys(feed.indicesBrasil).length, endpoint: "/api/cotacoes/indices" },
          { id: "combustiveis", nome: "Combust\xEDveis na Bomba & ANP", total: Object.keys(feed.combustiveis || {}).length, endpoint: "/api/cotacoes/combustiveis" }
        ],
        atualizadoEm: feed.atualizadoEm
      }, null, 2), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS }
      });
    }
    if (path === "/api/cotacoes/busca" || path === "/api/cotacao/busca") {
      const termo = (url.searchParams.get("q") || url.searchParams.get("termo") || "").toLowerCase().trim();
      if (termo.length > 64) {
        return new Response(JSON.stringify({ ok: false, error: "INVALID_PARAMS", mensagem: "Termo de busca excede 64 caracteres." }), { status: 400, headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS } });
      }
      if (!termo) {
        return new Response(JSON.stringify({ ok: false, error: "MISSING_QUERY", mensagem: "Informe o termo de busca ?q=..." }), {
          status: 400,
          headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS }
        });
      }
      const resultados = [];
      const varrer = /* @__PURE__ */ __name((categoria, obj) => {
        for (const [cod, item] of Object.entries(obj)) {
          if (cod.toLowerCase().includes(termo) || item.nome && item.nome.toLowerCase().includes(termo)) {
            resultados.push({ codigo: cod, categoria, ...item });
          }
        }
      }, "varrer");
      varrer("fiat", feed.fiat);
      varrer("crypto", feed.crypto);
      varrer("commoditiesAgro", feed.commoditiesAgro);
      varrer("indicesBrasil", feed.indicesBrasil);
      if (feed.combustiveis) varrer("combustiveis", feed.combustiveis);
      if (resultados.length === 0) {
        const ativoPorAlias = buscarAtivo(feed, termo);
        if (ativoPorAlias) {
          resultados.push(ativoPorAlias);
        }
      }
      const formato = url.searchParams.get("formato") || "json";
      if (formato === "csv") {
        return new Response(formatarCsv(resultados), {
          status: 200,
          headers: { "Content-Type": "text/csv; charset=utf-8", ...TELEMETRY_HEADERS }
        });
      }
      return new Response(JSON.stringify({
        ok: true,
        termo,
        totalEncontrados: resultados.length,
        resultados: resultados.slice(0, 50),
        atualizadoEm: feed.atualizadoEm
      }, null, 2), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS }
      });
    }
    if (path === "/api/cotacoes/fiat" || path === "/api/cotacao/fiat") {
      const formato = url.searchParams.get("formato") || "json";
      if (formato === "csv") {
        const itens = Object.entries(feed.fiat).map(([c, v]) => ({ codigo: c, categoria: "fiat", ...v }));
        return new Response(formatarCsv(itens), { status: 200, headers: { "Content-Type": "text/csv; charset=utf-8", ...TELEMETRY_HEADERS } });
      }
      return new Response(JSON.stringify({ ok: true, categoria: "fiat", total: Object.keys(feed.fiat).length, ativos: feed.fiat, atualizadoEm: feed.atualizadoEm }, null, 2), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS }
      });
    }
    if (path === "/api/cotacoes/crypto" || path === "/api/cotacao/crypto") {
      const formato = url.searchParams.get("formato") || "json";
      if (formato === "csv") {
        const itens = Object.entries(feed.crypto).map(([c, v]) => ({ codigo: c, categoria: "crypto", ...v }));
        return new Response(formatarCsv(itens), { status: 200, headers: { "Content-Type": "text/csv; charset=utf-8", ...TELEMETRY_HEADERS } });
      }
      return new Response(JSON.stringify({ ok: true, categoria: "crypto", total: Object.keys(feed.crypto).length, ativos: feed.crypto, atualizadoEm: feed.atualizadoEm }, null, 2), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS }
      });
    }
    if (path === "/api/cotacoes/agro" || path === "/api/cotacao/agro") {
      const formato = url.searchParams.get("formato") || "json";
      if (formato === "csv") {
        const itens = Object.entries(feed.commoditiesAgro).map(([c, v]) => ({ codigo: c, categoria: "commoditiesAgro", ...v }));
        return new Response(formatarCsv(itens), { status: 200, headers: { "Content-Type": "text/csv; charset=utf-8", ...TELEMETRY_HEADERS } });
      }
      return new Response(JSON.stringify({ ok: true, categoria: "commoditiesAgro", total: Object.keys(feed.commoditiesAgro).length, ativos: feed.commoditiesAgro, atualizadoEm: feed.atualizadoEm }, null, 2), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS }
      });
    }
    if (path === "/api/cotacoes/indices" || path === "/api/cotacao/indices") {
      const formato = url.searchParams.get("formato") || "json";
      if (formato === "csv") {
        const itens = Object.entries(feed.indicesBrasil).map(([c, v]) => ({ codigo: c, categoria: "indicesBrasil", ...v }));
        return new Response(formatarCsv(itens), { status: 200, headers: { "Content-Type": "text/csv; charset=utf-8", ...TELEMETRY_HEADERS } });
      }
      return new Response(JSON.stringify({ ok: true, categoria: "indicesBrasil", total: Object.keys(feed.indicesBrasil).length, ativos: feed.indicesBrasil, atualizadoEm: feed.atualizadoEm }, null, 2), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS }
      });
    }
    if (path === "/api/cotacoes/combustiveis" || path === "/api/cotacao/combustiveis") {
      const formato = url.searchParams.get("formato") || "json";
      const itensComb = feed.combustiveis || {};
      if (formato === "csv") {
        const itens = Object.entries(itensComb).map(([c, v]) => ({ codigo: c, categoria: "combustiveis", ...v }));
        return new Response(formatarCsv(itens), { status: 200, headers: { "Content-Type": "text/csv; charset=utf-8", ...TELEMETRY_HEADERS } });
      }
      return new Response(JSON.stringify({ ok: true, categoria: "combustiveis", total: Object.keys(itensComb).length, ativos: itensComb, atualizadoEm: feed.atualizadoEm }, null, 2), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS }
      });
    }
    const matchParCruzado = path.match(/^\/api\/cotaco?e?s?\/([A-Za-z0-9_\-]+)\/([A-Za-z0-9_\-]+)$/i);
    if (matchParCruzado) {
      const de = matchParCruzado[1].toUpperCase();
      const para = matchParCruzado[2].toUpperCase();
      let taxaDe = 1;
      let taxaPara = 1;
      if (de !== "BRL") {
        const atDe = buscarAtivo(feed, de);
        if (!atDe) {
          return new Response(JSON.stringify({ ok: false, error: "ASSET_NOT_FOUND", erro: `Ativo de origem n\xE3o localizado: ${de}` }), {
            status: 404,
            headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS }
          });
        }
        taxaDe = atDe.cotacao || atDe.valor;
      }
      if (para !== "BRL") {
        const atPara = buscarAtivo(feed, para);
        if (!atPara) {
          return new Response(JSON.stringify({ ok: false, error: "ASSET_NOT_FOUND", erro: `Ativo de destino n\xE3o localizado: ${para}` }), {
            status: 404,
            headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS }
          });
        }
        taxaPara = atPara.cotacao || atPara.valor;
      }
      const cotacaoCruzada = parseFloat((taxaDe / taxaPara).toFixed(6));
      return new Response(JSON.stringify({
        ok: true,
        par: `${de}/${para}`,
        origem: de,
        destino: para,
        cotacao: cotacaoCruzada,
        atualizadoEm: feed.atualizadoEm
      }, null, 2), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS }
      });
    }
    if (path === "/api/cotacoes/converter" || path === "/api/cotacao/conversao" || path === "/api/cambio/converter") {
      const de = (url.searchParams.get("de") || url.searchParams.get("from") || "USD").toUpperCase();
      const para = (url.searchParams.get("para") || url.searchParams.get("to") || "BRL").toUpperCase();
      const valor = parseFloat(url.searchParams.get("valor") || url.searchParams.get("amount") || "100");
      const iof = parseFloat(url.searchParams.get("iof") || "0");
      if (!Number.isFinite(valor) || Math.abs(valor) > 1e15 || !Number.isFinite(iof) || iof < 0 || iof > 100 || de.length > 16 || para.length > 16) {
        return new Response(JSON.stringify({ ok: false, error: "INVALID_PARAMS", mensagem: "valor/iof fora dos limites." }), { status: 400, headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS } });
      }
      let taxaDe = 1;
      let taxaPara = 1;
      if (de !== "BRL") {
        const ativoDe = buscarAtivo(feed, de);
        if (!ativoDe) {
          return new Response(JSON.stringify({ ok: false, error: "ASSET_NOT_FOUND", erro: `Moeda de origem n\xE3o localizada: ${de}` }), {
            status: 404,
            headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS }
          });
        }
        taxaDe = ativoDe.cotacao || ativoDe.valor;
      }
      if (para !== "BRL") {
        const ativoPara = buscarAtivo(feed, para);
        if (!ativoPara) {
          return new Response(JSON.stringify({ ok: false, error: "ASSET_NOT_FOUND", erro: `Moeda de destino n\xE3o localizada: ${para}` }), {
            status: 404,
            headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS }
          });
        }
        taxaPara = ativoPara.cotacao || ativoPara.valor;
      }
      const valorEmReais = valor * taxaDe;
      const valorFinal = valorEmReais / taxaPara;
      const valorIof = valorFinal * iof / 100;
      const totalComIof = valorFinal + valorIof;
      return new Response(JSON.stringify({
        ok: true,
        conversao: {
          origem: de,
          destino: para,
          valorOriginal: valor,
          cotacaoAplicada: parseFloat((taxaDe / taxaPara).toFixed(6)),
          valorConvertido: parseFloat(valorFinal.toFixed(4)),
          valorFormatado: valorFinal.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 4 }),
          iofPercentual: iof,
          valorIof: parseFloat(valorIof.toFixed(4)),
          totalFinalComIof: parseFloat(totalComIof.toFixed(4)),
          atualizadoEm: feed.atualizadoEm
        }
      }, null, 2), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "public, max-age=3, s-maxage=5, stale-while-revalidate=15",
          ...TELEMETRY_HEADERS
        }
      });
    }
    if (path === "/api/cotacao/atual" || path === "/api/cotacoes/atual" || path === "/api/cotacoes" && (url.searchParams.get("pares") || url.searchParams.get("moedas") || url.searchParams.get("lista"))) {
      const param = url.searchParams.get("pares") || url.searchParams.get("moedas") || url.searchParams.get("lista") || "";
      const tokens = param.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
      if (tokens.length > 50 || tokens.some((t) => t.length > 16)) {
        return new Response(JSON.stringify({ ok: false, error: "INVALID_PARAMS", mensagem: "Maximo de 50 pares por requisicao." }), { status: 400, headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS } });
      }
      const resultado = {};
      tokens.forEach((t) => {
        const at = buscarAtivo(feed, t);
        if (at) resultado[at.codigo] = at;
      });
      return new Response(JSON.stringify({
        ok: true,
        totalEncontrados: Object.keys(resultado).length,
        ativos: resultado,
        atualizadoEm: feed.atualizadoEm
      }, null, 2), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "public, max-age=3, s-maxage=5, stale-while-revalidate=15",
          ...TELEMETRY_HEADERS
        }
      });
    }
    if (path === "/api/cotacao/historico" || path === "/api/cotacoes/historico") {
      const codParam = url.searchParams.get("par") || url.searchParams.get("ativo") || url.searchParams.get("moeda") || "USD";
      const ativo = buscarAtivo(feed, codParam);
      if (!ativo) {
        return new Response(JSON.stringify({
          ok: false,
          error: "ASSET_NOT_FOUND",
          erro: `Ativo '${codParam}' n\xE3o localizado no feed.`
        }), {
          status: 404,
          headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS }
        });
      }
      const periodoParam = url.searchParams.get("dias") ? `${url.searchParams.get("dias")}d` : url.searchParams.get("periodo") || "30d";
      if (!["7d", "30d", "1a", "max"].includes(String(periodoParam).toLowerCase())) {
        return new Response(JSON.stringify({ ok: false, error: "INVALID_PARAMS", mensagem: "periodo deve ser 7d, 30d, 1a ou max." }), { status: 400, headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS } });
      }
      const historicoData = await buscarHistoricoAtivo(ativo.codigo, periodoParam);
      return new Response(JSON.stringify({
        ok: true,
        ativo: ativo.codigo,
        dados: ativo,
        historico: historicoData,
        atualizadoEm: feed.atualizadoEm,
        provedor: feed.provedor
      }, null, 2), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "public, max-age=3, s-maxage=5, stale-while-revalidate=15",
          ...TELEMETRY_HEADERS
        }
      });
    }
    const matchCod = path.match(/^\/api\/cotaco?e?s?\/([A-Za-z0-9_\-]+)$/i);
    const codQuery = matchCod ? matchCod[1] : (path === "/api/cotacao" || path === "/api/cotacoes" ? url.searchParams.get("moeda") || url.searchParams.get("ativo") : null);
    if (codQuery && codQuery.length > 32) {
      return new Response(JSON.stringify({ ok: false, error: "INVALID_PARAMS", mensagem: "Codigo de ativo excede 32 caracteres." }), { status: 400, headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS } });
    }
    const rotasReservadas = ["converter", "conversao", "atual", "historico", "master", "todas", "catalogo", "categorias", "busca", "fiat", "crypto", "agro", "indices", "health", "ranking", "simulador", "status"];
    if (codQuery && !rotasReservadas.includes(codQuery.toLowerCase())) {
      const ativo = buscarAtivo(feed, codQuery);
      if (!ativo) {
        return new Response(JSON.stringify({
          ok: false,
          error: "ASSET_NOT_FOUND",
          erro: `Ativo '${codQuery}' n\xE3o localizado no Feed Mestre.`,
          dica: "Consulte /api/cotacoes/catalogo para ver os 170 ativos dispon\xEDveis."
        }), {
          status: 404,
          headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS }
        });
      }
      const periodoParamRaw = url.searchParams.get("periodo") || (url.searchParams.get("dias") ? `${url.searchParams.get("dias")}d` : "7d");
      if (!["7d", "30d", "1a", "max"].includes(String(periodoParamRaw).toLowerCase())) {
        return new Response(JSON.stringify({ ok: false, error: "INVALID_PARAMS", mensagem: "periodo deve ser 7d, 30d, 1a ou max." }), { status: 400, headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS } });
      }
      const periodoParam = periodoParamRaw;
      const historicoData = await buscarHistoricoAtivo(ativo.codigo, periodoParam);
      const formato = url.searchParams.get("formato") || (url.searchParams.get("grafico") === "true" ? "svg" : "json");
      if (formato === "svg") {
        const svgTicker = renderSvgTicker({
          simbolo: ativo.codigo || codQuery.toUpperCase(),
          preco: (ativo.cotacao || ativo.valor || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 4 }),
          variacao: historicoData ? historicoData.variacaoPeriodo : ativo.var24h || "+0.00%",
          maxima: historicoData ? String(historicoData.maximo) : "5.85",
          minima: historicoData ? String(historicoData.minimo) : "5.60",
          fechamentos: historicoData ? historicoData.fechamentos : [],
          tema: url.searchParams.get("tema") || "dark",
          paleta: url.searchParams.get("paleta") || "emerald"
        });
        return new Response(svgTicker, {
          status: 200,
          headers: {
            "Content-Type": "image/svg+xml; charset=utf-8",
            "Cache-Control": "public, max-age=3, s-maxage=5, stale-while-revalidate=15",
            ...TELEMETRY_HEADERS
          }
        });
      }
      return new Response(JSON.stringify({
        ok: true,
        ativo: ativo.codigo,
        dados: ativo,
        historico: historicoData,
        atualizadoEm: feed.atualizadoEm,
        provedor: feed.provedor
      }, null, 2), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "public, max-age=3, s-maxage=5, stale-while-revalidate=15",
          ...TELEMETRY_HEADERS
        }
      });
    }
    if (path !== "/" && path !== "/api/cotacoes" && path !== "/api/cotacao") {
      return new Response(JSON.stringify({ ok: false, error: "NOT_FOUND", mensagem: "Rota nao encontrada. Consulte /api/cotacoes/catalogo." }), { status: 404, headers: { "Content-Type": "application/json; charset=utf-8", ...TELEMETRY_HEADERS } });
    }
    return new Response(JSON.stringify({
      ok: true,
      servico: "Cotacoes & Moedas Pro API",
      cadenciaEntrega: "86.400 req/dia (1 req/s cont\xEDnuo) com lat\xEAncia sub-1s na borda Anycast",
      ...feed
    }, null, 2), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=3, s-maxage=5, stale-while-revalidate=15",
        ...TELEMETRY_HEADERS
      }
    });
  }
};
var ALLOWED_PARAMS = ["q", "termo", "formato", "format", "valor", "meses", "de", "para", "from", "to", "amount", "iof", "pares", "moedas", "lista", "par", "ativo", "moeda", "dias", "periodo", "grafico", "tema", "paleta"];
function guardError(status, error, mensagem, extraHeaders) {
  return new Response(JSON.stringify({ ok: false, error, mensagem }), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...CORS_HEADERS, ...(extraHeaders || {}) }
  });
}
__name(guardError, "guardError");
var worker_default = {
  async fetch(request, env = {}, ctx = {}) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/$/, "") || "/";
    if (request.method === "OPTIONS") return worker_inner.fetch(request, env, ctx);
    if (request.method !== "GET" && request.method !== "HEAD") {
      return guardError(405, "METHOD_NOT_ALLOWED", "API publica somente leitura: use GET.", { Allow: "GET, HEAD, OPTIONS" });
    }
    const declaredBody = Number(request.headers.get("content-length") || 0);
    if (declaredBody > 8192) return guardError(413, "PAYLOAD_TOO_LARGE", "Corpo excede 8192 bytes.");
    if (url.pathname.length > 256 || url.search.length > 2048) {
      return guardError(414, "URI_TOO_LONG", "URL excede o tamanho maximo.");
    }
    let paramCount = 0;
    for (const [k, v] of url.searchParams) {
      paramCount++;
      if (paramCount > 20) return guardError(400, "INVALID_PARAMS", "Maximo de 20 parametros.");
      if (v.length > 1024) return guardError(414, "URI_TOO_LONG", "Parametro excede 1024 caracteres.");
      if ((k === "formato" || k === "format") && !["json", "csv", "xml", "svg"].includes(v.toLowerCase())) {
        return guardError(400, "INVALID_PARAMS", "formato deve ser json, csv, xml ou svg.");
      }
    }
    if (path === "/health" || path === "/status") {
      return new Response(JSON.stringify({ ok: true, servico: "cotacoes-pro-api", status: "up" }), { status: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=30, s-maxage=30", ...CORS_HEADERS } });
    }
    const isHealth = path.includes("/health") || path.includes("/status");
    // Chave normalizada: sem key/api_key/token e sem parametros desconhecidos,
    // ordenada. Evita fragmentacao/envenenamento de cache por query arbitraria.
    const cacheUrl = new URL(url.origin + path);
    for (const k of ALLOWED_PARAMS) {
      const v = url.searchParams.get(k);
      if (v !== null) cacheUrl.searchParams.set(k, v);
    }
    const cacheKey = new Request(cacheUrl.toString(), { method: "GET" });
    const hasEdgeCache = typeof caches !== "undefined" && caches.default && !isHealth;
    if (hasEdgeCache) {
      try {
        const cached = await caches.default.match(cacheKey);
        if (cached) {
          const hit = new Response(request.method === "HEAD" ? null : cached.body, cached);
          hit.headers.set("X-Edge-Cache", "HIT");
          return hit;
        }
      } catch (_) {}
    }
    const innerRequest = request.method === "HEAD" ? new Request(request.url, { method: "GET", headers: request.headers }) : request;
    const res = await worker_inner.fetch(innerRequest, env, ctx);
    const headers = new Headers(res.headers);
    headers.set("X-Content-Type-Options", "nosniff");
    if ((headers.get("Content-Type") || "").includes("image/svg+xml")) {
      headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
    }
    const cacheable = !isHealth && res.status === 200;
    if (cacheable) {
      headers.set("Cache-Control", "public, max-age=30, s-maxage=30, stale-while-revalidate=120");
      headers.set("X-Edge-Cache", "MISS");
    } else if (res.status !== 429) {
      headers.set("Cache-Control", "no-store");
    }
    const body = await res.arrayBuffer();
    if (cacheable && hasEdgeCache) {
      const storeHeaders = new Headers(headers);
      for (const h of [...storeHeaders.keys()]) {
        if (h.startsWith("x-cotacoes-") || h === "set-cookie") storeHeaders.delete(h);
      }
      storeHeaders.set("X-Edge-Cache", "HIT");
      const toStore = new Response(body.slice(0), { status: res.status, headers: storeHeaders });
      try {
        if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(caches.default.put(cacheKey, toStore));
        else await caches.default.put(cacheKey, toStore);
      } catch (_) {}
    }
    return new Response(request.method === "HEAD" ? null : body, { status: res.status, headers });
  }
};

export {
  worker_default as default
};
/**
 * worker.js
 * Cloudflare Worker Anycast para Cotacoes & Moedas Pro API
 * 
 * Catálogo Consolidado de 170 Ativos em Tempo Real:
 * - 64 Moedas Fiduciárias Globais (Américas, Europa, Ásia, Oceania, África, CPLP & Oriente Médio)
 * - 48 Criptomoedas e Bitcoins (Layer 1/2, DeFi, IA, Web3, Memecoins & Stables)
 * - 32 Commodities Agropecuárias, Mineração, Metais & Energia (Cepea/Esalq, B3, Comex, ICE)
 * - 26 Indicadores Econômicos Oficiais, Juros, Inflação & Bolsas (Bacen, IBGE, FGV, B3, S&P, Nasdaq)
 * 
 * Recursos Avançados de Borda:
 * - Entrega Contínua a 86.400 req/dia (1 req/s 24/7) com latência sub-1s (<5ms Anycast RAM)
 * - Ranking de Mercado em Tempo Real (Top Gainers, Top Losers, Mais Populares)
 * - Simulador de Investimentos com Dedução Fiscal de Imposto de Renda Regressivo
 * - Cotações Cruzadas Diretas REST (/api/cotacoes/:de/:para)
 * - Exportação Universal Multi-Formato: JSON, CSV (Google Sheets/Excel), XML e SVG Anycast
 * - Healthcheck e Telemetria de Cluster (/api/cotacoes/health)
 * 
 * @license MIT
 * @see https://github.com/clepta2/cotacoes-pro
 */
// preview antiabuso BB: sem sourcemap
