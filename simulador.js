/* Simulador do resumo da TV: responde ao POST /api/tv/resumo do painel com dados de DEMONSTRAÇÃO
 * no formato exato do TvResumo da API do Atlas. Nenhum dado real. ES5, como o painel.
 *
 * Os números saem do relógio, não de quando a página abriu:
 * - cada dia tem a sua semente (data local), então dois dias nunca repetem os mesmos números
 *   nos mesmos horários;
 * - dentro do dia tudo é determinístico (dia + minuto + segundo): recarregar a página (a TV
 *   recarrega a cada 6 h) continua do mesmo ponto, e "Interações hoje" só cresce;
 * - o volume segue o expediente (sobe às 8h, pico de manhã e à tarde, cai no almoço e à noite)
 *   e é menor no fim de semana; à meia-noite o "hoje" volta a zero, como na API;
 * - os cartões derivam da mesma curva (spaces, modelos, ferramentas, assuntos, tokens, tempos),
 *   então somam e crescem juntos; "ontem" é ontem até a mesma hora, como na API. */
(function () {
  "use strict";

  var SPACES = [["Comercial", 0.26], ["Diretoria", 0.2], ["RH", 0.16], ["Tecnologia", 0.17],
    ["Financeiro", 0.12], ["Marketing", 0.09]];
  var FERRAMENTAS = [["Conector IKV", 0.27], ["Busca na web", 0.14], ["GitHub", 0.12],
    ["Criar apresentação", 0.1], ["Microsoft 365", 0.1], ["InHire", 0.09],
    ["Gerar documento", 0.1], ["Calcular", 0.08]];
  // Assuntos do dia: 6 sorteados deste banco, com pesos sorteados (o topo muda de um dia
  // para o outro, e pode repetir em dias seguidos, mas nunca com a mesma contagem).
  var BANCO_ASSUNTOS = ["Pipeline de vendas", "Contratos", "Recrutamento", "Apresentações",
    "Código e projetos", "Marketing", "Financeiro", "Atendimento ao cliente", "Jurídico",
    "Treinamentos", "Propostas comerciais", "Indicadores e metas"];
  var FAIXAS = [["<1s", 0.3], ["1-2s", 0.35], ["2-4s", 0.2], ["4-8s", 0.1], ["8-15s", 0.04], [">15s", 0.01]];
  // Peso de cada hora cheia do dia (o minuto interpola entre a hora e a seguinte).
  var HORAS = [0.02, 0.01, 0.01, 0.01, 0.01, 0.02, 0.05, 0.2, 0.6, 1.0, 1.2, 1.1,
    0.55, 0.8, 1.15, 1.2, 1.05, 0.8, 0.45, 0.25, 0.15, 0.1, 0.06, 0.03];

  // ---------- acaso com semente ----------
  function hash(s) {
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  function gerador(semente) {
    var a = semente >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function dia(d) {
    return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
  }

  // Partes do dia que variam de um dia para o outro (somam 1 entre si).
  function partes(base, rnd, desvio) {
    var v = base.map(function (b) { return b[1] * (1 - desvio + rnd() * 2 * desvio); });
    var s = v.reduce(function (a, b) { return a + b; }, 0);
    return v.map(function (x) { return x / s; });
  }

  function sortearAssuntos(rnd) {
    var banco = BANCO_ASSUNTOS.slice();
    var escolhidos = [];
    var soma = 0;
    for (var i = 0; i < 6; i++) {
      var nome = banco.splice(Math.floor(rnd() * banco.length), 1)[0];
      var peso = 0.25 + rnd();
      escolhidos.push([nome, peso]);
      soma += peso;
    }
    return escolhidos.map(function (a) { return [a[0], a[1] / soma]; });
  }

  // ---------- o dia inteiro, calculado uma vez por data ----------
  var cache = {};
  function doDia(d) {
    var chave = dia(d);
    if (cache[chave]) return cache[chave];
    var rnd = gerador(hash("atlas-tv:" + chave));
    var semana = d.getDay();
    var fimDeSemana = semana === 0 || semana === 6;
    var total = fimDeSemana ? 1800 + rnd() * 1600 : 19000 + rnd() * 9000;
    // "Clima" do dia: blocos de 15 min um pouco acima ou abaixo da curva, interpolados.
    var clima = [];
    for (var b = 0; b <= 96; b++) clima.push(0.72 + rnd() * 0.56);
    var pesos = [];
    var soma = 0;
    for (var m = 0; m < 1440; m++) {
      var h = Math.floor(m / 60);
      var f = (m % 60) / 60;
      var w = HORAS[h] * (1 - f) + HORAS[(h + 1) % 24] * f;
      var q = m / 15;
      var qb = Math.floor(q);
      w *= clima[qb] * (1 - (q - qb)) + clima[qb + 1] * (q - qb);
      pesos.push(w);
      soma += w;
    }
    var porMinuto = [];
    var acumulado = [0];
    for (var k = 0; k < 1440; k++) {
      var lambda = (total * pesos[k]) / soma;
      var n = Math.floor(lambda * (0.75 + rnd() * 0.5) + rnd());
      porMinuto.push(n);
      acumulado.push(acumulado[k] + n);
    }
    var r = {
      chave: chave,
      porMinuto: porMinuto,
      acumulado: acumulado,
      spaces: partes(SPACES, rnd, 0.45),
      ferramentas: partes(FERRAMENTAS, rnd, 0.5),
      assuntos: sortearAssuntos(rnd),
      faixas: partes(FAIXAS, rnd, 0.15),
      haiku: 0.66 + rnd() * 0.1,
      luna: 0.18 + rnd() * 0.07,
      cache: 58 + Math.floor(rnd() * 16),
      ttft: 2000 + rnd() * 600,
      latencia: 2100 + rnd() * 700,
      ferramentaPorInteracao: 0.3 + rnd() * 0.12,
      assuntoPorInteracao: 0.45 + rnd() * 0.15,
      apresentacaoPorInteracao: 0.003 + rnd() * 0.002,
      tokensPorInteracao: 2200 + rnd() * 900
    };
    cache = {};
    cache[chave] = r;
    return r;
  }

  // Segundo em que cai cada interação de um minuto (sempre o mesmo para o mesmo minuto).
  function segundos(dd, m) {
    var s = [];
    for (var i = 0; i < 60; i++) s.push(0);
    var rnd = gerador(hash("seg:" + dd.chave + ":" + m));
    for (var n = 0; n < dd.porMinuto[m]; n++) s[Math.floor(rnd() * 60)] += 1;
    return s;
  }

  // Interações do dia até o instante (minutos fechados + segundos do minuto corrente).
  function ate(d) {
    var dd = doDia(d);
    var m = d.getHours() * 60 + d.getMinutes();
    var s = segundos(dd, m);
    var parcial = 0;
    for (var i = 0; i <= d.getSeconds(); i++) parcial += s[i];
    return dd.acumulado[m] + parcial;
  }

  function ondula(chave, amplitude) {
    return 1 - amplitude + gerador(hash(chave))() * 2 * amplitude;
  }

  function resumo() {
    var agora = new Date();
    var dd = doDia(agora);
    var total = ate(agora);
    var ontemData = new Date(agora.getTime() - 86400000);
    var ddOntem = doDia(ontemData);
    var totalOntem = ate(ontemData);
    dd = doDia(agora); // volta o cache para hoje

    // Carga: interações por segundo nos últimos 60 s (do mais antigo ao atual).
    var porSegundo = [];
    for (var k = 59; k >= 0; k--) {
      var t = new Date(agora.getTime() - k * 1000);
      if (dia(t) !== dd.chave) { porSegundo.push(0); continue; }
      var mm = t.getHours() * 60 + t.getMinutes();
      porSegundo.push(segundos(dd, mm)[t.getSeconds()]);
    }
    var ultimoMinuto = porSegundo.reduce(function (a, b) { return a + b; }, 0);

    // Tokens: 30 minutos fechados, pelas interações de cada minuto.
    var minutoAtual = agora.getHours() * 60 + agora.getMinutes();
    var serie = [];
    for (var j = 30; j >= 1; j--) {
      var mi = minutoAtual - j;
      var n = mi >= 0 ? dd.porMinuto[mi] : 0;
      var inst = new Date(agora.getTime() - j * 60000);
      inst.setSeconds(0, 0);
      var base = n * dd.tokensPorInteracao;
      serie.push({
        minuto: inst.toISOString(),
        conversa: Math.round(base * 0.58 * ondula("tc:" + dd.chave + mi, 0.25)),
        paginas: Math.round(base * 0.27 * ondula("tp:" + dd.chave + mi, 0.35)),
        agentes: Math.round(base * 0.15 * ondula("ta:" + dd.chave + mi, 0.45) + 400)
      });
    }

    // Tempos mudam devagar: um valor por bloco de 5 min.
    var bloco = dd.chave + ":" + Math.floor(minutoAtual / 5);
    var p50 = Math.round(dd.ttft * ondula("p50:" + bloco, 0.08));
    var mediana = Math.round(dd.latencia * ondula("med:" + bloco, 0.06));
    var abaixo2 = Math.round(dd.faixas[0] * 100 + dd.faixas[1] * 100 * 0.85);

    var haiku = Math.round(dd.haiku * 100);
    var luna = Math.round(dd.luna * 100);
    var chamadasLlm = Math.round(total * 1.6);
    var ferrHoje = total * dd.ferramentaPorInteracao;
    var ferrOntem = totalOntem * ddOntem.ferramentaPorInteracao;

    return {
      gerado_em: agora.toISOString(),
      atualiza_a_cada_s: 7,
      interacoes_hoje: total,
      carga: { por_minuto: ultimoMinuto, por_segundo: porSegundo },
      modelos: [
        { modelo: "claude-haiku-5-5", chamadas: Math.round(chamadasLlm * dd.haiku), pct: haiku },
        { modelo: "gpt-5.6-luna", chamadas: Math.round(chamadasLlm * dd.luna), pct: luna },
        { modelo: "claude-sonnet-5-5", chamadas: Math.round(chamadasLlm * (1 - dd.haiku - dd.luna)), pct: 100 - haiku - luna }
      ],
      telemetria: {
        primeira_resposta_p50_ms: p50,
        primeira_resposta_p95_ms: Math.round(p50 * 2.5 * ondula("p95:" + bloco, 0.06)),
        cache_pct: dd.cache,
        apresentacoes_hoje: Math.floor(total * dd.apresentacaoPorInteracao),
        escaladas: null,
        dados_mascarados: null
      },
      spaces: SPACES.map(function (s, i) {
        return { space_id: "00000000-0000-4000-8000-00000000000" + i, nome: s[0],
          interacoes: Math.floor(total * dd.spaces[i]) };
      }).sort(function (a, b) { return b.interacoes - a.interacoes; }),
      tokens: { por_minuto: Math.round(ultimoMinuto * dd.tokensPorInteracao), serie: serie },
      ferramentas: FERRAMENTAS.map(function (f, i) {
        return { nome: f[0], ontem: Math.floor(ferrOntem * ddOntem.ferramentas[i]),
          hoje: Math.floor(ferrHoje * dd.ferramentas[i]) };
      }),
      tempo_resposta: {
        mediana_ms: mediana,
        p95_ms: Math.round(mediana * 2.6 * ondula("lp95:" + bloco, 0.06)),
        abaixo_2s_pct: abaixo2,
        faixas: FAIXAS.map(function (f, i) {
          return { faixa: f[0], quantidade: Math.floor(total * dd.faixas[i]) };
        })
      },
      assuntos: dd.assuntos.map(function (a) {
        return { nome: a[0], quantidade: Math.floor(total * dd.assuntoPorInteracao * a[1]) };
      }).sort(function (a, b) { return b.quantidade - a.quantidade; })
    };
  }

  function XhrSimulado() { this.status = 0; this.responseText = ""; this.timeout = 0; }
  XhrSimulado.prototype.open = function (metodo, url) { this.url = url; };
  XhrSimulado.prototype.setRequestHeader = function () {};
  XhrSimulado.prototype.send = function () {
    var self = this;
    setTimeout(function () {
      self.status = 200;
      self.readyState = 4;
      self.responseText = JSON.stringify(resumo());
      if (self.onload) self.onload();
    }, 60);
  };
  window.XMLHttpRequest = XhrSimulado;
  window.__resumoSimulado = resumo; // para conferência no console
  // O painel lê a chave do fragmento; aqui qualquer valor serve.
  if (!/[#&]k=/.test(location.hash)) location.hash = "k=simulado";
})();
