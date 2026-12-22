/* Simulador do resumo da TV (maquete2): responde ao POST /api/tv/resumo do painel com dados
 * simulados no formato exato do TvResumo da API do Atlas. Só para validar a animação na TV;
 * nenhum dado real. ES5, como o painel. */
(function () {
  "use strict";
  var SPACES = ["Comercial", "Diretoria", "RH", "Tecnologia", "Financeiro", "Marketing"];
  var FERRAMENTAS = [
    ["Conector IKV", 402], ["GitHub", 150], ["Microsoft 365", 88], ["InHire", 70],
    ["Criar apresentação", 96], ["Gerar documento", 61], ["Busca na web", 133], ["Calcular", 40]
  ];
  var ASSUNTOS = [["Pipeline de vendas", 312], ["Contratos", 204], ["Recrutamento", 156],
    ["Apresentações", 141], ["Código e projetos", 98], ["Marketing", 77]];
  var inicio = new Date().getTime();
  var interacoes = 1840 + Math.floor(Math.random() * 400);
  var porSegundo = [];
  var serie = [];
  var hojeF = FERRAMENTAS.map(function (f) { return Math.round(f[1] * (0.6 + Math.random() * 0.5)); });
  var porSpace = SPACES.map(function (s, i) { return 400 - i * 55 + Math.floor(Math.random() * 30); });
  var assuntos = ASSUNTOS.map(function (a) { return a[1]; });
  for (var i = 0; i < 60; i++) porSegundo.push(Math.floor(Math.random() * 3));
  for (var j = 0; j < 30; j++) serie.push(ponto(j - 30));

  function ponto(desvioMin) {
    var m = new Date(inicio + desvioMin * 60000);
    m.setSeconds(0, 0);
    return { minuto: m.toISOString(), conversa: 9000 + Math.floor(Math.random() * 9000),
      paginas: 3000 + Math.floor(Math.random() * 6000), agentes: 1000 + Math.floor(Math.random() * 4000) };
  }

  // Cada consulta (a cada 7 s) traz de 2 a 9 interações novas, espalhadas pelos últimos segundos.
  function avancar() {
    var novas = 2 + Math.floor(Math.random() * 8);
    interacoes += novas;
    for (var k = 0; k < 7; k++) porSegundo.push(0);
    porSegundo = porSegundo.slice(-60);
    for (var n = 0; n < novas; n++) porSegundo[59 - Math.floor(Math.random() * 7)] += 1;
    porSpace[Math.floor(Math.random() * porSpace.length)] += novas;
    hojeF[Math.floor(Math.random() * hojeF.length)] += 1 + Math.floor(Math.random() * 3);
    assuntos[Math.floor(Math.random() * assuntos.length)] += 1;
    serie.shift();
    serie.push(ponto(0));
  }

  function resumo() {
    avancar();
    var porMinuto = porSegundo.reduce(function (a, b) { return a + b; }, 0);
    var spaces = SPACES.map(function (nome, i) {
      return { space_id: "00000000-0000-4000-8000-00000000000" + i, nome: nome, interacoes: porSpace[i] };
    }).sort(function (a, b) { return b.interacoes - a.interacoes; });
    var u = serie[serie.length - 1];
    return {
      gerado_em: new Date().toISOString(),
      atualiza_a_cada_s: 7,
      interacoes_hoje: interacoes,
      carga: { por_minuto: porMinuto * 8, por_segundo: porSegundo },
      modelos: [
        { modelo: "claude-haiku-5-5", chamadas: Math.round(interacoes * 0.71), pct: 71 },
        { modelo: "gpt-5.6-luna", chamadas: Math.round(interacoes * 0.22), pct: 22 },
        { modelo: "claude-sonnet-5-5", chamadas: Math.round(interacoes * 0.07), pct: 7 }
      ],
      telemetria: { primeira_resposta_p50_ms: 2200 + Math.floor(Math.random() * 400),
        primeira_resposta_p95_ms: 5800 + Math.floor(Math.random() * 600), cache_pct: 68,
        apresentacoes_hoje: 18, escaladas: null, dados_mascarados: null },
      spaces: spaces,
      tokens: { por_minuto: u.conversa + u.paginas + u.agentes, serie: serie },
      ferramentas: FERRAMENTAS.map(function (f, i) { return { nome: f[0], ontem: f[1], hoje: hojeF[i] }; }),
      tempo_resposta: { mediana_ms: 2400, p95_ms: 6100, abaixo_2s_pct: 65, faixas: [
        { faixa: "<1s", quantidade: 420 }, { faixa: "1-2s", quantidade: 310 }, { faixa: "2-4s", quantidade: 160 },
        { faixa: "4-8s", quantidade: 90 }, { faixa: "8-15s", quantidade: 40 }, { faixa: ">15s", quantidade: 12 }] },
      assuntos: ASSUNTOS.map(function (a, i) { return { nome: a[0], quantidade: assuntos[i] }; })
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
  // O painel lê a chave do fragmento; aqui qualquer valor serve.
  if (!/[#&]k=/.test(location.hash)) location.hash = "k=simulado";
})();
