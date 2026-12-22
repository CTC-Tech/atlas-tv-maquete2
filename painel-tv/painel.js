/*
 * Painel da TV (#2722, desenho docs/superpowers/specs/2026-11-29-painel-da-tv-design.md), feito
 * para o navegador da TV (LG, Chromium 87, processador fraco, cookies desligados): o desenho é
 * montado UMA vez e a cada resumo só trocam textos, alturas e atributos; nada roda por quadro.
 * Perfil "tv" (user agent de TV ou `?tv`) com o giro e poucos pulsos dos fios (#3490); perfil
 * completo (PC) com giro, vidro e mais pulsos, tudo só por CSS. ES5 e XMLHttpRequest, sem
 * dependência. A chave vem do caminho do link amigável (`/tv/<código>`, #3487) ou do fragmento
 * dos links antigos (`/tv#k=<chave>`) e vai no CORPO do POST ao BFF `/api/tv/resumo`; nada é
 * gravado (sem cookie nem localStorage): o link é o acesso.
 */
(function () {
  "use strict";

  var SVGNS = "http://www.w3.org/2000/svg";
  var CORES = ["#7a8cff", "#3ee6d1", "#9b8cff", "#5aa9ff", "#4d63f0", "#f5b445", "#ff7ab6"];
  var CX = 545;
  var CY = 560;
  var RAIO = 318;
  var N_ESPINHOS = 120;
  var ESPERA_MIN_S = 5;
  var ESPERA_MAX_S = 60;
  var RECARREGA_MS = 6 * 60 * 60 * 1000; // navegador de TV vaza memória: recomeça a cada 6 h
  var PRAZO_MS = 15000;
  var ESPINHO_MAX = 72;
  // Pulsos dos fios (#3490, #3512): de PULSOS_MIN a PULSOS_MAX pela carga; na TV, até
  // PULSOS_MAX_TV. Cada pulso tem PULSO_TRECHOS pedaços que só mudam de `opacity`.
  var PULSOS_MIN = 3;
  var PULSOS_MAX = 14;
  var PULSOS_MAX_TV = 4;
  var PULSO_TRECHOS = 10;

  var el = {};
  var espinhos = [];
  var pulsos = [];
  var pulsosVivos = -1;
  var perfilTv = false;
  var barrasCarga = [];
  var falhas = 0;
  var temporizador = null;
  var inicio = new Date().getTime();

  function ehTv(ua, busca) {
    if (/[?&]completo\b/.test(busca)) return false;
    if (/[?&]tv\b/.test(busca)) return true;
    return /Web0S|webOS|NetCast|SmartTV|SMART-TV|Tizen|HbbTV|BRAVIA|AFT|CrKey/i.test(ua);
  }

  function chaveDoFragmento(hash) {
    var m = /[#&]k=([^&]+)/.exec(hash || "");
    if (!m) return "";
    try {
      return decodeURIComponent(m[1]).slice(0, 256);
    } catch (e) {
      return "";
    }
  }

  // O código do link curto: 6 dígitos.
  function chaveDoCaminho(caminho) {
    var m = /^\/tv\/([0-9]{6})\/?$/.exec(caminho || "");
    return m ? m[1] : "";
  }

  function chaveDaPagina() {
    return chaveDoFragmento(location.hash) || chaveDoCaminho(location.pathname);
  }

  // ---------- formatação (sem Intl: nem toda TV traz o ICU completo) ----------
  function milhar(n) {
    var s = String(Math.round(Math.abs(n)));
    var r = "";
    while (s.length > 3) {
      r = "." + s.slice(-3) + r;
      s = s.slice(0, -3);
    }
    return (n < 0 ? "-" : "") + s + r;
  }

  function decimal(n, casas) {
    return n.toFixed(casas).replace(".", ",");
  }

  function segundos(ms) {
    if (ms === null || ms === undefined) return "—";
    return decimal(ms / 1000, 1);
  }

  function compacto(n) {
    if (n >= 1e6) return decimal(n / 1e6, 2) + " M";
    if (n >= 1e4) return decimal(n / 1e3, 1) + " mil";
    return milhar(n);
  }

  // Rótulo de tela: sem "_" e com a primeira letra maiúscula (padrão do painel inteiro).
  function rotulo(nome, max) {
    var t = String(nome == null ? "" : nome).replace(/_/g, " ");
    t = t.charAt(0).toUpperCase() + t.slice(1);
    return max ? t.slice(0, max) : t;
  }

  function nomeModelo(id) {
    var familias = ["haiku", "sonnet", "opus", "fable", "luna", "gemini", "deepseek", "grok"];
    var baixo = String(id).toLowerCase();
    for (var i = 0; i < familias.length; i++) {
      if (baixo.indexOf(familias[i]) >= 0) {
        return familias[i].charAt(0).toUpperCase() + familias[i].slice(1);
      }
    }
    if (baixo.indexOf("gpt") === 0) return String(id).toUpperCase().slice(0, 14);
    return rotulo(id, 18);
  }

  // ---------- montagem (uma vez) ----------
  function no(tag, classe, pai, texto) {
    var e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto !== undefined) e.textContent = texto;
    if (pai) pai.appendChild(e);
    return e;
  }

  function svg(tag, attrs, pai) {
    var e = document.createElementNS(SVGNS, tag);
    for (var k in attrs) {
      if (Object.prototype.hasOwnProperty.call(attrs, k)) e.setAttribute(k, attrs[k]);
    }
    if (pai) pai.appendChild(e);
    return e;
  }

  function cartao(pai, classe, titulo, sub) {
    var c = no("section", "vidro " + classe, pai);
    var h = no("h2", "titulo", c, titulo);
    if (sub) no("span", "sub", h, " " + sub);
    return c;
  }

  // Gerador determinístico: o anel sai igual em toda TV e a cada recarga.
  function sorteio(semente) {
    var s = semente;
    return function () {
      s = (s * 16807) % 2147483647;
      return s / 2147483647;
    };
  }

  function montarAnel(pai) {
    var raiz = svg(
      "svg",
      { class: "anel", viewBox: "0 0 1080 1080", width: 1080, height: 1080 },
      pai,
    );
    var giro = svg("g", { class: "giro" }, raiz);
    el.giro = giro;
    var rnd = sorteio(7);
    var N = 56;
    for (var i = 0; i < N; i++) {
      var a = (i / N) * Math.PI * 2;
      var a2 = a + 1.15 + rnd() * 0.35;
      var x1 = CX + RAIO * Math.cos(a);
      var y1 = CY + (RAIO - 16) * Math.sin(a);
      var x2 = CX + 120 * Math.cos(a2);
      var y2 = CY + 134 * Math.sin(a2);
      var c1 = [CX + 345 * Math.cos(a + 0.55), CY + 320 * Math.sin(a + 0.55)];
      var c2 = [CX + 215 * Math.cos(a2 - 0.35), CY + 230 * Math.sin(a2 - 0.35)];
      var p = [x1, y1, c1[0], c1[1], c2[0], c2[1], x2, y2].map(function (n) {
        return n.toFixed(1);
      });
      var cor = CORES[Math.floor((i / N) * CORES.length)];
      var d = "M" + p[0] + " " + p[1] + " C" + p.slice(2).join(" ");
      svg("path", { d: d, stroke: cor, class: "fio" }, giro);
      // Pulso (#3490): luz que corre o fio de fora para o miolo, como sinapse. Os trechos só
      // nascem quando o fio liga (`ligarPulso`); o JS só liga e desliga a classe `vivo`.
      pulsos.push({
        pontos: [x1, y1, c1[0], c1[1], c2[0], c2[1], x2, y2],
        cor: cor,
        dur: 2.2 + rnd() * 1.8,
        atraso: -rnd() * 4,
        g: null,
      });
    }
    // Espinhos: a carga dos últimos 60 s em volta do anel (2 espinhos por segundo).
    for (var j = 0; j < N_ESPINHOS; j++) {
      var ang = (j / N_ESPINHOS) * Math.PI * 2 - Math.PI / 2;
      var ex = Math.cos(ang);
      var ey = Math.sin(ang);
      var x = CX + RAIO * ex;
      var y = CY + (RAIO - 16) * ey;
      // Desenhado no comprimento máximo e encolhido por `scale` a partir da base (#3490): a
      // mudança de tamanho vira transição de CSS (suave), sem trocar x2/y2 a cada resumo.
      var linha = svg("line", { x1: x.toFixed(1), y1: y.toFixed(1), class: "espinho" }, raiz);
      linha.setAttribute("x2", (x + ESPINHO_MAX * ex).toFixed(1));
      linha.setAttribute("y2", (y + ESPINHO_MAX * ey).toFixed(1));
      linha.setAttribute("vector-effect", "non-scaling-stroke");
      linha.style.transformOrigin = x.toFixed(1) + "px " + y.toFixed(1) + "px";
      linha.style.transform = "scale(" + (10 / ESPINHO_MAX).toFixed(3) + ")";
      espinhos.push({ e: linha });
    }
    svg("circle", { cx: CX, cy: CY, r: 118, class: "miolo" }, raiz);
  }

  function montarCarga(pai) {
    var c = cartao(pai, "c-carga", "Carga", "Últimos 60 s");
    el.porMinuto = no("div", "canto", c);
    var barras = no("div", "barras", c);
    for (var i = 0; i < 60; i++) barrasCarga.push(no("i", i === 59 ? "agora" : "", barras));
  }

  // Assuntos de hoje (#2724): o que o Atlas fez, por assunto de negócio, numa barra por assunto
  // (até 6), como na maquete. A barra cresce por `scaleX` a partir da esquerda (transição de CSS).
  var CORES_ASSUNTO = ["#7a8cff", "#8e9cff", "#a3afff", "#b5bfff", "#c7cdff", "#d6dbff"];

  function montarAssuntos(pai) {
    var c = cartao(pai, "c-assuntos", "Assuntos", "Hoje");
    el.assuntos = no("ul", "lista lista-assuntos", c);
  }

  function montarModelos(pai) {
    var c = cartao(pai, "c-modelos", "Modelos");
    var g = svg("svg", { class: "medidor", viewBox: "0 0 140 140", width: 140, height: 140 }, c);
    svg("circle", { cx: 70, cy: 70, r: 60, class: "fundo" }, g);
    el.medidor = svg(
      "circle",
      {
        cx: 70,
        cy: 70,
        r: 60,
        class: "valor",
        transform: "rotate(-90 70 70)",
        "stroke-dasharray": "0 400",
      },
      g,
    );
    el.modeloPct = no("div", "medidor-pct", c);
    el.modeloNome = no("div", "medidor-nome", c);
    el.modelos = no("ul", "lista lista-modelos", c);
  }

  function montarTelemetria(pai) {
    var c = cartao(pai, "c-telemetria", "Telemetria");
    var grade = no("div", "grade", c);
    function celula(rotulo, unidade) {
      var d = no("div", "cel", grade);
      var v = no("b", "", d);
      no("span", "un", d, unidade);
      no("small", "", d, rotulo);
      return v;
    }
    el.p50 = celula("1ª resposta p50", "s");
    el.p95 = celula("1ª resposta p95", "s");
    el.cache = celula("Acerto do cache", "%");
    el.apresentacoes = celula("Apresentações hoje", "");
  }

  function montarSpaces(pai) {
    var c = cartao(pai, "c-spaces", "Interações por space");
    var g = svg("svg", { class: "rosca", viewBox: "0 0 140 140", width: 140, height: 140 }, c);
    el.fatias = [];
    for (var i = 0; i < 6; i++) {
      var fatia = { cx: 70, cy: 70, r: 52, class: "fatia", transform: "rotate(-90 70 70)" };
      fatia.stroke = CORES[i];
      fatia["stroke-dasharray"] = "0 400"; // vazia até o primeiro resumo
      el.fatias.push(svg("circle", fatia, g));
    }
    el.qtdSpaces = no("div", "rosca-n", c);
    el.spaces = no("ul", "lista lista-spaces", c);
  }

  function montarTokens(pai) {
    var c = cartao(pai, "c-tokens", "Fluxo de tokens", "Últimos 30 min");
    var leg = no("div", "legenda", c);
    no("span", "l-conversa", leg, "Conversa");
    no("span", "l-paginas", leg, "Páginas");
    no("span", "l-agentes", leg, "Agentes");
    el.tokensMin = no("div", "canto", c);
    // Meio cartão desde o card Assuntos (#2724): o desenho segue em 740 de largura e o SVG o
    // estreita para 340 (traço sem distorção por `vector-effect`).
    var g = svg(
      "svg",
      {
        class: "linhas",
        viewBox: "0 0 740 96",
        width: 340,
        height: 96,
        preserveAspectRatio: "none",
      },
      c,
    );
    var traco = "non-scaling-stroke";
    el.linhaConversa = svg("polyline", { class: "lc", "vector-effect": traco }, g);
    el.linhaPaginas = svg("polyline", { class: "lp", "vector-effect": traco }, g);
    el.linhaAgentes = svg("polyline", { class: "la", "vector-effect": traco }, g);
  }

  function montarFerramentas(pai) {
    var c = cartao(pai, "c-ferramentas", "Ferramentas", "(Ontem x Hoje)");
    el.ferramentas = no("ul", "lista lista-ferr", c);
  }

  function montarTempo(pai) {
    var c = cartao(pai, "c-tempo", "Tempo de resposta", "Mediana");
    el.mediana = no("div", "grande", c);
    el.p95Tempo = no("div", "canto", c);
    var f = no("div", "faixas", c);
    el.faixas = [];
    var rotulos = ["<1s", "1-2s", "2-4s", "4-8s", "8-15s", ">15s"];
    for (var i = 0; i < rotulos.length; i++) {
      var col = no("div", "faixa", f);
      var b = no("i", "", col);
      no("small", "", col, rotulos[i].replace("-", "–"));
      el.faixas.push({ chave: rotulos[i], barra: b });
    }
  }

  function montar(raiz, tv) {
    perfilTv = tv;
    document.documentElement.className = tv ? "tv" : "completo";
    var tela = no("div", "tela", raiz);
    el.tela = tela;
    var topo = no("header", "marca", tela);
    var logo = no("img", "", topo);
    logo.src = "brand/logo-atlas-branco.png";
    logo.alt = "Atlas";
    no("i", "traco", topo);
    var ctc = no("img", "ctc", topo);
    ctc.src = "logos/ctc-simbolo.png";
    ctc.alt = "CTC";
    montarAnel(tela);
    montarBalao(tela);
    var centro = no("div", "centro", tela);
    no("div", "centro-rot", centro, "Interações hoje");
    el.contador = no("div", "contador", centro, "—");
    el.estado = no("div", "estado", tela);
    var grade = no("div", "cartoes", tela);
    montarCarga(grade);
    montarAssuntos(grade);
    montarModelos(grade);
    montarTelemetria(grade);
    montarSpaces(grade);
    montarTokens(grade);
    montarFerramentas(grade);
    montarTempo(grade);
    el.aviso = no("div", "aviso", raiz);
    el.avisoTitulo = no("h1", "", el.aviso);
    el.avisoTexto = no("p", "", el.aviso);
  }

  // ---------- atualização (a cada resumo) ----------
  function texto(e, t) {
    if (e.textContent !== t) e.textContent = t;
  }

  function linhas(ul, itens, cada, textoVazio) {
    var vazio = ul.querySelector("[data-vazio]");
    if (vazio) ul.removeChild(vazio);
    while (ul.children.length < itens.length) cada.criar(no("li", "", ul));
    while (ul.children.length > itens.length) ul.removeChild(ul.lastChild);
    for (var i = 0; i < itens.length; i++) cada.preencher(ul.children[i], itens[i], i);
    if (!itens.length) {
      no("li", "vazio", ul, textoVazio || "Sem dados ainda").setAttribute("data-vazio", "1");
    }
  }

  function atualizarCarga(carga) {
    texto(el.porMinuto, milhar(carga.por_minuto) + " por min");
    var serie = carga.por_segundo || [];
    var max = 1;
    for (var i = 0; i < serie.length; i++) if (serie[i] > max) max = serie[i];
    for (var b = 0; b < 60; b++) {
      var v = serie[serie.length - 60 + b] || 0;
      // `scaleY` a partir da base, não `height`: a transição fica na GPU, leve também na TV.
      barrasCarga[b].style.transform = "scaleY(" + Math.max(0.04, v / max).toFixed(3) + ")";
    }
    for (var j = 0; j < espinhos.length; j++) {
      var s = espinhos[j];
      var val = serie[serie.length - 60 + Math.floor(j / 2)] || 0;
      var len = 10 + (val / max) * (ESPINHO_MAX - 10);
      s.e.style.transform = "scale(" + (len / ESPINHO_MAX).toFixed(3) + ")";
    }
  }

  function atualizarAssuntos(assuntos) {
    var itens = assuntos.slice(0, 6);
    var max = 1;
    for (var i = 0; i < itens.length; i++) max = Math.max(max, itens[i].quantidade);
    linhas(
      el.assuntos,
      itens,
      {
        criar: function (li) {
          no("span", "nome", li);
          no("i", "", no("span", "trilho-assunto", li));
          no("b", "", li);
        },
        preencher: function (li, a, k) {
          texto(li.children[0], rotulo(a.nome, 32));
          var barra = li.children[1].children[0];
          barra.style.background = CORES_ASSUNTO[k];
          barra.style.transform = "scaleX(" + Math.max(0.02, a.quantidade / max).toFixed(3) + ")";
          texto(li.children[2], milhar(a.quantidade));
        },
      },
      "Sem atividade hoje",
    );
  }

  function atualizarModelos(modelos) {
    var topo = modelos[0];
    var circ = 2 * Math.PI * 60;
    var pct = topo ? topo.pct : 0;
    el.medidor.setAttribute(
      "stroke-dasharray",
      ((pct / 100) * circ).toFixed(1) + " " + circ.toFixed(1),
    );
    texto(el.modeloPct, topo ? Math.round(pct) + "%" : "—");
    texto(el.modeloNome, topo ? nomeModelo(topo.modelo) : "");
    linhas(el.modelos, modelos.slice(0, 3), {
      criar: function (li) {
        no("span", "nome", li);
        no("b", "", li);
      },
      preencher: function (li, m) {
        texto(li.children[0], nomeModelo(m.modelo));
        texto(li.children[1], Math.round(m.pct) + "%");
      },
    });
  }

  function atualizarTelemetria(t) {
    texto(el.p50, segundos(t.primeira_resposta_p50_ms));
    texto(el.p95, segundos(t.primeira_resposta_p95_ms));
    texto(
      el.cache,
      t.cache_pct === null || t.cache_pct === undefined ? "—" : String(Math.round(t.cache_pct)),
    );
    texto(el.apresentacoes, milhar(t.apresentacoes_hoje || 0));
  }

  function atualizarSpaces(spaces) {
    var total = 0;
    for (var i = 0; i < spaces.length; i++) total += spaces[i].interacoes;
    var circ = 2 * Math.PI * 52;
    var acumulado = 0;
    for (var f = 0; f < el.fatias.length; f++) {
      var valor = 0;
      if (f < 5) valor = spaces[f] ? spaces[f].interacoes : 0;
      else for (var r = 5; r < spaces.length; r++) valor += spaces[r].interacoes;
      var parte = total ? (valor / total) * circ : 0;
      el.fatias[f].setAttribute("stroke-dasharray", parte.toFixed(1) + " " + circ.toFixed(1));
      el.fatias[f].setAttribute("stroke-dashoffset", (-acumulado).toFixed(1));
      acumulado += parte;
    }
    texto(el.qtdSpaces, String(spaces.length));
    linhas(el.spaces, spaces.slice(0, 5), {
      criar: function (li) {
        no("i", "ponto", li);
        no("span", "nome", li);
        no("b", "", li);
      },
      preencher: function (li, s, i) {
        li.children[0].style.background = CORES[i];
        texto(li.children[1], rotulo(s.nome, 28));
        texto(li.children[2], milhar(s.interacoes));
      },
    });
  }

  function atualizarTokens(tokens) {
    texto(el.tokensMin, compacto(tokens.por_minuto) + " /min");
    var serie = tokens.serie || [];
    var max = 1;
    for (var i = 0; i < serie.length; i++) {
      max = Math.max(max, serie[i].conversa, serie[i].paginas, serie[i].agentes);
    }
    function pontos(campo) {
      if (serie.length < 2) return "";
      var p = [];
      for (var k = 0; k < serie.length; k++) {
        var x = (k / (serie.length - 1)) * 740;
        var y = 92 - (serie[k][campo] / max) * 86;
        p.push(x.toFixed(1) + "," + y.toFixed(1));
      }
      return p.join(" ");
    }
    el.linhaConversa.setAttribute("points", pontos("conversa"));
    el.linhaPaginas.setAttribute("points", pontos("paginas"));
    el.linhaAgentes.setAttribute("points", pontos("agentes"));
  }

  function atualizarFerramentas(lista) {
    var itens = lista.slice(0, 9);
    var max = 1;
    for (var i = 0; i < itens.length; i++) max = Math.max(max, itens[i].ontem, itens[i].hoje);
    linhas(el.ferramentas, itens, {
      criar: function (li) {
        no("span", "nome", li);
        var trilho = no("span", "trilho", li);
        no("i", "ontem", trilho);
        no("i", "hoje", trilho);
        no("b", "", li);
      },
      preencher: function (li, f) {
        texto(li.children[0], rotulo(f.nome, 28));
        var trilho = li.children[1];
        trilho.children[0].style.left = Math.round((f.ontem / max) * 100) + "%";
        trilho.children[1].style.left = Math.round((f.hoje / max) * 100) + "%";
        var delta = f.ontem ? Math.round(((f.hoje - f.ontem) / f.ontem) * 100) : null;
        texto(li.children[2], delta === null ? "Novo" : (delta > 0 ? "+" : "") + delta + "%");
      },
    });
  }

  function atualizarTempo(t) {
    texto(
      el.mediana,
      t.mediana_ms === null || t.mediana_ms === undefined ? "—" : segundos(t.mediana_ms) + " s",
    );
    var abaixo =
      t.abaixo_2s_pct === null || t.abaixo_2s_pct === undefined
        ? ""
        : Math.round(t.abaixo_2s_pct) + "% abaixo de 2 s";
    texto(el.p95Tempo, "P95 " + segundos(t.p95_ms) + " s" + (abaixo ? " · " + abaixo : ""));
    var porFaixa = {};
    var max = 1;
    var faixas = t.faixas || [];
    for (var i = 0; i < faixas.length; i++) {
      porFaixa[faixas[i].faixa] = faixas[i].quantidade;
      max = Math.max(max, faixas[i].quantidade);
    }
    for (var j = 0; j < el.faixas.length; j++) {
      var q = porFaixa[el.faixas[j].chave] || 0;
      el.faixas[j].barra.style.height = Math.max(2, Math.round((q / max) * 100)) + "%";
    }
  }

  // Mais conversa, mais pulsos: de PULSOS_MIN (Atlas parado) a PULSOS_MAX, pela carga do minuto.
  // Os fios ligados se espalham pelo anel (passo fixo), e só muda o que mudou.
  function atualizarPulsos(porMinuto) {
    var n = quantosPulsos(porMinuto, perfilTv);
    if (n === pulsosVivos) return;
    pulsosVivos = n;
    var passo = n ? pulsos.length / n : 0;
    var ligar = {};
    for (var i = 0; i < n; i++) ligar[Math.floor(i * passo)] = true;
    for (var j = 0; j < pulsos.length; j++) {
      if (ligar[j]) ligarPulso(pulsos[j]);
      else if (pulsos[j].g) pulsos[j].g.setAttribute("class", "pulso");
    }
  }

  // Teto por perfil; com teto 0 o perfil fica sem pulso (o piso não passa do teto).
  function quantosPulsos(porMinuto, tv) {
    var teto = tv ? PULSOS_MAX_TV : PULSOS_MAX;
    return Math.min(teto, Math.max(PULSOS_MIN, Math.round(PULSOS_MIN + porMinuto / 8)));
  }

  // O pulso é o fio picado em PULSO_TRECHOS pedaços que acendem e apagam em sequência, só por
  // `opacity` (#3512): nada é redesenhado por quadro, ao contrário do `stroke-dashoffset`, que
  // repintava o anel inteiro a cada quadro. Os pedaços nascem na primeira vez que o fio liga.
  function ligarPulso(p) {
    if (!p.g) {
      p.g = svg("g", { class: "pulso", stroke: p.cor }, el.giro);
      for (var k = 0; k < PULSO_TRECHOS; k++) {
        var q = trechoDaCurva(p.pontos, k / PULSO_TRECHOS, (k + 1) / PULSO_TRECHOS);
        var trecho = svg("path", { d: q }, p.g);
        // A luz acelera e freia como antes (ease): o atraso de cada pedaço segue a curva.
        var t = k / PULSO_TRECHOS;
        var suave = t * t * (3 - 2 * t);
        trecho.style.animationDuration = p.dur.toFixed(2) + "s";
        trecho.style.animationDelay = (p.atraso + p.dur * 0.8 * suave).toFixed(2) + "s";
      }
    }
    p.g.setAttribute("class", "pulso vivo");
  }

  // Pedaço [t0, t1] da cúbica (de Casteljau), como `d` de um path.
  function trechoDaCurva(pt, t0, t1) {
    function ponto(t) {
      var u = 1 - t;
      var a = u * u * u;
      var b = 3 * u * u * t;
      var c = 3 * u * t * t;
      var e = t * t * t;
      return [
        a * pt[0] + b * pt[2] + c * pt[4] + e * pt[6],
        a * pt[1] + b * pt[3] + c * pt[5] + e * pt[7],
      ];
    }
    function derivada(t) {
      var u = 1 - t;
      return [
        3 * u * u * (pt[2] - pt[0]) + 6 * u * t * (pt[4] - pt[2]) + 3 * t * t * (pt[6] - pt[4]),
        3 * u * u * (pt[3] - pt[1]) + 6 * u * t * (pt[5] - pt[3]) + 3 * t * t * (pt[7] - pt[5]),
      ];
    }
    var h = (t1 - t0) / 3;
    var p0 = ponto(t0);
    var p3 = ponto(t1);
    var d0 = derivada(t0);
    var d1 = derivada(t1);
    var n = [p0[0], p0[1], p0[0] + d0[0] * h, p0[1] + d0[1] * h];
    n.push(p3[0] - d1[0] * h, p3[1] - d1[1] * h, p3[0], p3[1]);
    var s = n.map(function (v) {
      return v.toFixed(1);
    });
    return "M" + s[0] + " " + s[1] + " C" + s.slice(2).join(" ");
  }

  // Balões (#3490), no visual da maquete: de tempos em tempos um balão aponta um ponto do anel
  // com um número REAL do último resumo (os mesmos dos cartões; nada de evento inventado). Um só
  // elemento, reaproveitado: a cada vez só trocam textos, posição e a classe que reinicia o CSS.
  var CORES_BALAO = {
    FERRAMENTA: "#5ee3a1",
    CONECTOR: "#ff9f5a",
    SPACE: "#7a8cff",
    MODELO: "#3ee6d1",
    RESPOSTA: "#f5b445",
    CARGA: "#ff7ab6",
    CACHE: "#9b8cff",
  };
  var BALAO_A_CADA_MS = 4500;
  var BALAO_LARGURA = 330;
  var ultimoResumo = null;
  var balaoVez = 0;
  var balaoAlterna = false;

  function montarBalao(tela) {
    var b = no("div", "balao", tela);
    el.balao = b;
    el.balaoLinha = no("i", "balao-linha", b);
    el.balaoMira = no("i", "balao-mira", b);
    el.balaoCaixa = no("div", "balao-caixa", b);
    var l1 = no("span", "balao-l1", el.balaoCaixa);
    el.balaoTipo = no("b", "", l1);
    el.balaoL1 = no("span", "", l1);
    el.balaoL2 = no("span", "balao-l2", el.balaoCaixa);
    setInterval(mostrarBalao, BALAO_A_CADA_MS);
  }

  function opcoesDeBalao(r) {
    var o = [];
    var t = r.telemetria || {};
    var tr = r.tempo_resposta || {};
    (r.ferramentas || []).slice(0, 6).forEach(function (f) {
      var delta = f.ontem ? Math.round(((f.hoje - f.ontem) / f.ontem) * 100) : null;
      o.push([
        /^Conector |^Microsoft 365$/.test(f.nome) ? "CONECTOR" : "FERRAMENTA",
        rotulo(String(f.nome).replace(/^Conector /, "")),
        milhar(f.hoje) +
          " chamadas hoje" +
          (delta === null ? "" : " · " + (delta > 0 ? "+" : "") + delta + "% vs ontem"),
      ]);
    });
    (r.spaces || []).slice(0, 6).forEach(function (sp) {
      o.push(["SPACE", rotulo(sp.nome, 28), milhar(sp.interacoes) + " interações hoje"]);
    });
    (r.modelos || []).slice(0, 3).forEach(function (m) {
      o.push([
        "MODELO",
        nomeModelo(m.modelo),
        Math.round(m.pct) + "% das chamadas · " + milhar(m.chamadas),
      ]);
    });
    if (tr.mediana_ms) {
      o.push([
        "RESPOSTA",
        "Mediana " + segundos(tr.mediana_ms) + " s",
        "P95 " +
          segundos(tr.p95_ms) +
          " s" +
          (tr.abaixo_2s_pct != null
            ? " · " + Math.round(tr.abaixo_2s_pct) + "% abaixo de 2 s"
            : ""),
      ]);
    }
    if (r.carga && r.carga.por_minuto) {
      var tok = r.tokens && r.tokens.por_minuto;
      o.push([
        "CARGA",
        milhar(r.carga.por_minuto) + " por min",
        tok ? compacto(tok) + " tokens /min" : "Últimos 60 s",
      ]);
    }
    if (t.cache_pct != null) {
      o.push([
        "CACHE",
        Math.round(t.cache_pct) + "% de acerto",
        "1ª resposta p50 " + segundos(t.primeira_resposta_p50_ms) + " s",
      ]);
    }
    return o;
  }

  function mostrarBalao() {
    if (!ultimoResumo || el.aviso.style.display === "flex") return;
    var o = opcoesDeBalao(ultimoResumo);
    if (!o.length) return;
    var item = o[balaoVez % o.length];
    balaoVez += 1 + Math.floor(Math.random() * 2);
    var cor = CORES_BALAO[item[0]];
    // Ponto na borda do anel, longe do topo (logo) e fora do miolo.
    var ang = (0.15 + Math.random() * 0.7) * Math.PI * (Math.random() < 0.5 ? 1 : -1) + Math.PI / 2;
    var ax = CX + (RAIO - 30) * Math.cos(ang);
    var ay = CY + (RAIO - 46) * Math.sin(ang);
    var dir = Math.cos(ang) >= 0 ? 1 : -1;
    var bx = dir > 0 ? ax + 90 : ax - 90 - BALAO_LARGURA;
    bx = Math.max(30, Math.min(1060 - BALAO_LARGURA - 10, bx));
    var by = Math.max(150, Math.min(960, ay + (ay > CY ? 60 : -116)));
    var lx = dir > 0 ? bx : bx + BALAO_LARGURA;
    var ly = by + 28;
    var len = Math.sqrt((lx - ax) * (lx - ax) + (ly - ay) * (ly - ay));
    var grau = (Math.atan2(ly - ay, lx - ax) * 180) / Math.PI;
    texto(el.balaoTipo, item[0]);
    texto(el.balaoL1, " | " + item[1]);
    texto(el.balaoL2, item[2]);
    el.balaoCaixa.style.left = bx.toFixed(0) + "px";
    el.balaoCaixa.style.top = by.toFixed(0) + "px";
    el.balaoCaixa.style.borderColor = cor;
    el.balaoTipo.style.color = cor;
    el.balaoMira.style.left = ax.toFixed(0) + "px";
    el.balaoMira.style.top = ay.toFixed(0) + "px";
    el.balaoMira.style.borderColor = cor;
    el.balaoLinha.style.left = ax.toFixed(0) + "px";
    el.balaoLinha.style.top = ay.toFixed(0) + "px";
    el.balaoLinha.style.width = len.toFixed(0) + "px";
    el.balaoLinha.style.background = cor;
    el.balaoLinha.style.transform = "rotate(" + grau.toFixed(1) + "deg)";
    // Reinicia a animação de entrada e saída do CSS (alternar a classe força o recomeço).
    balaoAlterna = !balaoAlterna;
    el.balao.className = balaoAlterna ? "balao vez-a" : "balao vez-b";
  }

  function desenhar(r) {
    ultimoResumo = r;
    texto(el.contador, milhar(r.interacoes_hoje || 0));
    el.contador.className =
      "contador" + (String(r.interacoes_hoje || 0).length > 5 ? " longo" : "");
    atualizarCarga(r.carga || { por_minuto: 0, por_segundo: [] });
    atualizarPulsos((r.carga && r.carga.por_minuto) || 0);
    atualizarAssuntos(r.assuntos || []);
    atualizarModelos(r.modelos || []);
    atualizarTelemetria(r.telemetria || {});
    atualizarSpaces(r.spaces || []);
    atualizarTokens(r.tokens || { por_minuto: 0, serie: [] });
    atualizarFerramentas(r.ferramentas || []);
    atualizarTempo(r.tempo_resposta || { faixas: [] });
  }

  // ---------- ciclo ----------
  function estado(t, ok) {
    texto(el.estado, t);
    el.estado.className = "estado" + (ok ? "" : " falha");
  }

  function hora(d) {
    function dois(n) {
      return (n < 10 ? "0" : "") + n;
    }
    return dois(d.getHours()) + ":" + dois(d.getMinutes()) + ":" + dois(d.getSeconds());
  }

  function agendar(segs) {
    if (temporizador) clearTimeout(temporizador);
    temporizador = setTimeout(buscar, segs * 1000);
  }

  // Dois casos, dois textos (#3487): o endereço sem a chave (a TV cortou ou não se digitou o
  // código) não é chave revogada; quem lê a tela precisa saber o que fazer em cada um.
  var AVISOS = {
    sem_chave: [
      "Abra o link do painel",
      "Gere o link em Configurações → TV, no Atlas, e abra-o neste navegador.",
    ],
    invalida: [
      "Link inválido ou revogado",
      "Confira se o endereço foi digitado inteiro. Se estiver certo, peça um novo link " +
        "a quem administra o Atlas.",
    ],
  };

  function mostrarAviso(sim, motivo) {
    if (sim) {
      var textos = AVISOS[motivo] || AVISOS.invalida;
      texto(el.avisoTitulo, textos[0]);
      texto(el.avisoTexto, textos[1]);
    }
    el.aviso.style.display = sim ? "flex" : "none";
    el.tela.style.visibility = sim ? "hidden" : "visible";
  }

  function buscar() {
    var chave = chaveDaPagina();
    if (!chave) {
      mostrarAviso(true, "sem_chave");
      return;
    }
    var xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/tv/resumo", true);
    xhr.setRequestHeader("content-type", "application/json");
    xhr.timeout = PRAZO_MS;
    xhr.onload = function () {
      if (xhr.status === 200) {
        var r;
        try {
          r = JSON.parse(xhr.responseText);
        } catch (e) {
          return falhou();
        }
        falhas = 0;
        mostrarAviso(false);
        desenhar(r);
        estado("Ao vivo · " + hora(new Date()), true);
        if (new Date().getTime() - inicio > RECARREGA_MS) {
          location.reload();
          return;
        }
        var espera = Number(r.atualiza_a_cada_s) || 7;
        agendar(Math.min(ESPERA_MAX_S, Math.max(ESPERA_MIN_S, espera)));
      } else if (xhr.status === 404) {
        mostrarAviso(true, "invalida");
        agendar(ESPERA_MAX_S);
      } else if (xhr.status === 429) {
        // Limite da API (#3487): não é falta de conexão; espera a janela maior e tenta de novo.
        estado("Muitas tentativas · aguardando", false);
        agendar(ESPERA_MAX_S);
      } else {
        falhou();
      }
    };
    xhr.onerror = falhou;
    xhr.ontimeout = falhou;
    xhr.send(JSON.stringify({ chave: chave }));
  }

  function falhou() {
    falhas += 1;
    estado("Sem conexão · tentando de novo", false);
    agendar(Math.min(ESPERA_MAX_S, 10 * falhas));
  }

  function encaixar() {
    var k = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
    el.tela.style.transform = "scale(" + k + ")";
    el.tela.style.left = Math.round((window.innerWidth - 1920 * k) / 2) + "px";
    el.tela.style.top = Math.round((window.innerHeight - 1080 * k) / 2) + "px";
  }

  function iniciar() {
    montar(document.getElementById("raiz"), ehTv(navigator.userAgent, location.search));
    encaixar();
    window.addEventListener("resize", encaixar);
    window.addEventListener("hashchange", function () {
      falhas = 0;
      buscar();
    });
    buscar();
  }

  // Exposto só para os testes (jsdom); a página não usa.
  window.__painelTv = {
    ehTv: ehTv,
    chaveDoFragmento: chaveDoFragmento,
    chaveDoCaminho: chaveDoCaminho,
    milhar: milhar,
    compacto: compacto,
    nomeModelo: nomeModelo,
    rotulo: rotulo,
    quantosPulsos: quantosPulsos,
    opcoesDeBalao: opcoesDeBalao,
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iniciar);
  else iniciar();
})();
