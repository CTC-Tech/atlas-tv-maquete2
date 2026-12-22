/*
 * Anel do painel da TV em WebGL (#3560; desenho na spec do painel, seção 6). Fica no mesmo arquivo
 * do painel (abaixo) para a página continuar com um JS só; expõe `window.AnelTv`. Fios, espinhos com a
 * bolinha na ponta, brilho e pulsos são desenhados pela placa: a geometria vai para a placa UMA
 * vez, e a cada quadro o JS só troca uniforms (tempo, giro e os eventos). A posição do pulso sai
 * do shader por tempo e fase, então a luz anda contínua (o #3512 picava o fio em 10 degraus).
 * Geometria e efeitos da maquete (`CTC-Tech/atlas-tv-maquete`): 150 fios, 240 espinhos, evento
 * que acende ±6 fios na cor do tipo e faz os espinhos daquele ângulo crescerem e piscarem.
 * Sem WebGL, `criar` devolve null e o painel fica com o anel SVG parado. ES5, sem dependência.
 */
(function () {
  "use strict";

  var DOIS_PI = Math.PI * 2;
  var N_FIOS = 150;
  var N_ESPINHOS = 240;
  var AMOSTRAS = 32; // trechos de cada fio na malha
  var VERT_FIO = 2 * (AMOSTRAS + 1);
  var VIZINHOS = 6;
  var EVENTO_S = 2.6;
  var TROCA_S = 1.4; // transição do tamanho dos espinhos a cada resumo
  var VOLTA_S = 60; // giro do anel (#3490)
  var ESPINHO_MIN = 10;
  var ESPINHO_MAX = 72;
  // Retângulo do canvas na tela de 1920×1080 (esquerda, topo, largura, altura): só a área do anel
  // com os espinhos crescidos (1,9×). Menos pixel por quadro do que o quadrado de 1080.
  var QUADRO = [85, 115, 920, 890];
  // Pixels da tela por pixel do desenho: até 2× (TV 4K); o desenho do anel custa 1–2 ms por quadro.
  var FATOR_MAX = 2;
  var CORES_FIO = [
    "#7a8cff",
    "#3ee6d1",
    "#9b8cff",
    "#5aa9ff",
    "#4d63f0",
    "#f5b445",
    "#ff7ab6",
    "#5ee3a1",
  ];
  var COR_DO_TRECHO = [0, 0, 1, 2, 3, 3, 4, 5, 5, 3, 6, 6, 7, 5];
  var CORES_TIPO = {
    MENSAGEM: "#7a8cff",
    ARTEFATO: "#3ee6d1",
    APRESENTAÇÃO: "#f5b445",
    BRAIN: "#ff7ab6",
    FERRAMENTA: "#5ee3a1",
    INTEGRAÇÃO: "#ff9f5a",
  };
  // Pisca do espinho aceso (piscaA da maquete): pares (fração dos 2,6 s, intensidade).
  var PISCA = [0, 0, 0.04, 1, 0.08, 0.15, 0.12, 1, 0.16, 0.35, 0.2, 1, 0.7, 1, 1, 0];

  // ---------- lógica pura (testada em painel-tv.test.ts; os shaders fazem a mesma conta) ----------
  function sorteio(semente) {
    var s = semente;
    return function () {
      s = (s * 16807) % 2147483647;
      return s / 2147483647;
    };
  }

  // Mesma sequência da maquete (semente 7): os fios saem iguais aos dela. Coordenadas relativas ao
  // centro do anel; `ang` é o ângulo da ponta de fora do fio, no referencial que gira.
  function geometria() {
    var rnd = sorteio(7);
    var fios = [];
    var espinhos = [];
    var i;
    for (i = 0; i < N_FIOS; i++) {
      var t = i / N_FIOS + rnd() * 0.004;
      var a = t * DOIS_PI;
      var a2 = a + 1.15 + rnd() * 0.35;
      var r1x = 300 + rnd() * 18;
      var r1y = 285 + rnd() * 18;
      var p = [r1x * Math.cos(a), r1y * Math.sin(a)];
      p.push(345 * Math.cos(a + 0.55), 320 * Math.sin(a + 0.55));
      p.push(215 * Math.cos(a2 - 0.35), 230 * Math.sin(a2 - 0.35));
      p.push(120 * Math.cos(a2), 134 * Math.sin(a2));
      fios.push({
        p: p,
        ang: Math.atan2(p[1], p[0]),
        cor: CORES_FIO[COR_DO_TRECHO[Math.floor(t * 14) % 14]],
      });
    }
    // Duração e fase de cada pulso: "rota" (fio aceso por evento) e o de ambiente (pela carga).
    for (i = 0; i < N_FIOS; i++) {
      fios[i].rota = [0.45 + rnd() * 0.35, -rnd() * 0.8];
      fios[i].ambiente = [2.2 + rnd() * 1.8, -rnd() * 4];
    }
    // Espinhos: a carga dos últimos 60 s (4 por segundo), do topo em sentido horário.
    for (var j = 0; j < N_ESPINHOS; j++) {
      var ang = (j / N_ESPINHOS) * DOIS_PI - Math.PI / 2 + rnd() * 0.01;
      espinhos.push({ ang: ang, x: 318 * Math.cos(ang), y: 302 * Math.sin(ang) });
    }
    return { fios: fios, espinhos: espinhos };
  }

  function distanciaCircular(a, b, volta) {
    var d = Math.abs(a - b) % volta;
    return Math.min(d, volta - d);
  }

  function vizinhos(centro, total, raio) {
    var r = [];
    for (var d = -raio; d <= raio; d++) r.push((((centro + d) % total) + total) % total);
    return r;
  }

  // O fio cuja ponta de fora está mais perto do ângulo da tela, com o anel girado de `rot`.
  function fioNoAngulo(fios, angTela, rot) {
    var melhor = 0;
    var menor = 9;
    for (var i = 0; i < fios.length; i++) {
      var d = distanciaCircular(fios[i].ang + rot, angTela, DOIS_PI);
      if (d < menor) {
        menor = d;
        melhor = i;
      }
    }
    return melhor;
  }

  function suaveEntre(a, b, x) {
    var t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  }

  // Início do traço do pulso (fração do comprimento do fio): sai de antes da ponta de fora e
  // termina depois do miolo, acelerando e freando (≈ cubic-bezier(.45,0,.55,1) da maquete).
  function cabecaDoPulso(tempo, dur, atraso, comp) {
    var f = (tempo - atraso) / dur;
    return -comp + (1 + comp) * suaveEntre(0, 1, f - Math.floor(f));
  }

  // Quanto o evento vale `dt` segundos depois de nascer: sobe e desce em `transicao` segundos.
  function envelope(dt, transicao) {
    return suaveEntre(0, transicao, dt) * (1 - suaveEntre(EVENTO_S, EVENTO_S + transicao, dt));
  }

  function pisca(u) {
    if (u <= 0 || u >= 1) return 0;
    for (var k = 2; k < PISCA.length; k += 2) {
      var x0 = PISCA[k - 2];
      var x1 = PISCA[k];
      if (u <= x1) return PISCA[k - 1] + ((PISCA[k + 1] - PISCA[k - 1]) * (u - x0)) / (x1 - x0);
    }
    return 0;
  }

  // Espinho a `d` radianos do evento: perto cresce até 1,9× e acende; em volta encolhe e apaga.
  function espinhoNoEvento(d) {
    if (d < 0.24) return { escala: 1.9 - (d / 0.24) * 0.5, aceso: true, opacidade: 1 };
    if (d < 0.6) return { escala: 0.45 + ((d - 0.24) / 0.36) * 0.55, aceso: false, opacidade: 0.4 };
    return { escala: 1, aceso: false, opacidade: 0.6 };
  }

  function comprimentos(serie) {
    var s = serie || [];
    var max = 1;
    for (var i = 0; i < s.length; i++) if (s[i] > max) max = s[i];
    var r = [];
    for (var j = 0; j < N_ESPINHOS; j++) {
      var v = s[s.length - 60 + Math.floor(j / 4)] || 0;
      r.push(ESPINHO_MIN + (v / max) * (ESPINHO_MAX - ESPINHO_MIN));
    }
    return r;
  }

  // Os `n` fios com pulso de ambiente, espalhados pelo anel com passo fixo.
  function fiosComPulso(n, total) {
    var r = [];
    for (var i = 0; i < n; i++) r.push(Math.floor((i * total) / n));
    return r;
  }

  function corDoTipo(tipo) {
    return CORES_TIPO[tipo] || CORES_TIPO.MENSAGEM;
  }

  function rgb(hex) {
    var n = parseInt(String(hex).slice(1), 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  // O jsdom e navegadores sem WebGL não têm o construtor: nem se tenta o getContext.
  function podeTentarWebgl(win) {
    return !!(win && win.WebGLRenderingContext);
  }

  // ---------- shaders ----------
  var VS_COMUM = [
    "precision highp float;",
    "uniform vec2 uCentro;",
    "uniform float uTempo;",
    "uniform float uRot;",
    "uniform float uPx;", // pixels do desenho por pixel da tela: borda suave sem antialias
    "uniform vec4 uEv[2];", // (fio do centro, início em s, ângulo da ponta do fio, -)
    "uniform vec3 uEvCor[2];",
    "vec4 tela(vec2 p) {",
    "  return vec4((p.x - " + QUADRO[0] + ".0) / " + QUADRO[2] / 2 + ".0 - 1.0,",
    "    1.0 - (p.y - " + QUADRO[1] + ".0) / " + QUADRO[3] / 2 + ".0, 0.0, 1.0);",
    "}",
    "float envelope(float dt, float tr) {",
    "  return smoothstep(0.0, tr, dt) * (1.0 - smoothstep(2.6, 2.6 + tr, dt));",
    "}",
    "",
  ].join("\n");
  var FS_COMUM =
    "#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n";

  // Fios (uModo 0) e pulsos (uModo 1) usam a mesma malha. O pulso só existe no fio aceso por
  // evento ("rota") ou ligado pela carga (ambiente); nos outros o vértice sai da tela.
  var VS_FIO = [
    "attribute vec4 aGeo;", // centro da linha (x, y) e normal (nx, ny)
    "attribute vec3 aFio;", // lado (-1/1), fração do comprimento, índice do fio
    "attribute vec3 aCor;",
    "attribute vec4 aTempo;", // duração e fase do pulso rota e do de ambiente
    "attribute float aLigado;",
    "uniform float uModo;",
    "varying vec4 vCor;",
    "varying vec3 vTraco;", // distância ao centro da linha e meia largura (px da tela), fração
    "varying vec2 vCabeca;", // início e tamanho do traço do pulso (0 = linha inteira)
    "float suave(float x) { return x * x * (3.0 - 2.0 * x); }",
    "void main() {",
    "  float aceso = 0.0;",
    "  vec3 corEv = aCor;",
    "  for (int k = 0; k < 2; k++) {",
    "    float d = abs(mod(aFio.z - uEv[k].x + " +
      N_FIOS / 2 +
      ".0, " +
      N_FIOS +
      ".0) - " +
      N_FIOS / 2 +
      ".0);",
    "    float e = d < " + VIZINHOS + ".5 ? envelope(uTempo - uEv[k].y, 0.35) : 0.0;",
    "    if (e > aceso) { aceso = e; corEv = uEvCor[k]; }",
    "  }",
    "  float largura = mix(1.0, 1.4, aceso);",
    "  vec4 cor = vec4(mix(aCor, corEv, aceso), mix(0.36, 0.8, aceso));",
    "  vec2 cabeca = vec2(0.0);",
    "  if (uModo > 0.5) {",
    "    largura = 2.6;",
    "    if (aceso > 0.001) {",
    "      cabeca = vec2(-0.14 + 1.14 * suave(fract((uTempo - aTempo.y) / aTempo.x)), 0.14);",
    "      cor = vec4(corEv, aceso);",
    "    } else if (aLigado > 0.5) {",
    "      cabeca = vec2(-0.08 + 1.08 * suave(fract((uTempo - aTempo.w) / aTempo.z)), 0.08);",
    "      cor = vec4(aCor, 0.9);",
    "    } else {",
    "      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);",
    "      vCor = vec4(0.0); vTraco = vec3(0.0); vCabeca = vec2(0.0);",
    "      return;",
    "    }",
    "  }",
    "  float borda = largura * 0.5 + uPx;",
    "  vec2 p = aGeo.xy + aGeo.zw * (aFio.x * borda);",
    "  float c = cos(uRot); float s = sin(uRot);",
    "  gl_Position = tela(uCentro + vec2(p.x * c - p.y * s, p.x * s + p.y * c));",
    "  vCor = cor;",
    "  vTraco = vec3(aFio.x * borda / uPx, largura * 0.5 / uPx, aFio.y);",
    "  vCabeca = cabeca;",
    "}",
  ].join("\n");

  var FS_FIO = [
    "varying vec4 vCor;",
    "varying vec3 vTraco;",
    "varying vec2 vCabeca;",
    "void main() {",
    "  float a = 1.0 - smoothstep(vTraco.y - 0.5, vTraco.y + 0.5, abs(vTraco.x));",
    "  if (vCabeca.y > 0.0) {",
    "    float fim = vCabeca.x + vCabeca.y;",
    "    a *= smoothstep(vCabeca.x, vCabeca.x + 0.008, vTraco.z);",
    "    a *= 1.0 - smoothstep(fim - 0.008, fim, vTraco.z);",
    "  }",
    "  a *= vCor.a;",
    "  gl_FragColor = vec4(vCor.rgb * a, a);",
    "}",
  ].join("\n");

  // Espinhos não giram (são a carga em volta do relógio); o evento acompanha o fio que gira.
  var VS_ESPINHO = [
    "attribute vec4 aBase;", // pé do espinho (x, y) e direção (dx, dy)
    "attribute vec4 aInfo;", // linha: (lado, ao longo, 0, ângulo); bolinha: (x, y, 1, ângulo)
    "attribute vec2 aComp;", // comprimento antes e depois do último resumo
    "uniform float uTroca;",
    "varying vec4 vCor;",
    "varying vec3 vForma;", // posição local e raio ou meia largura (px da tela)
    "float pisca(float u) {",
    "  if (u <= 0.0 || u >= 1.0) return 0.0;",
    "  if (u < 0.04) return u / 0.04;",
    "  if (u < 0.08) return mix(1.0, 0.15, (u - 0.04) / 0.04);",
    "  if (u < 0.12) return mix(0.15, 1.0, (u - 0.08) / 0.04);",
    "  if (u < 0.16) return mix(1.0, 0.35, (u - 0.12) / 0.04);",
    "  if (u < 0.2) return mix(0.35, 1.0, (u - 0.16) / 0.04);",
    "  if (u < 0.7) return 1.0;",
    "  return (1.0 - u) / 0.3;",
    "}",
    "void main() {",
    "  float t = clamp((uTempo - uTroca) / " + TROCA_S.toFixed(1) + ", 0.0, 1.0);",
    "  float comp = mix(aComp.x, aComp.y, 1.0 - pow(1.0 - t, 3.0));",
    "  float escala = 1.0; float op = 0.6; float brilho = 0.0; float largura = 1.0;",
    "  vec3 corEv = vec3(1.0);",
    "  for (int k = 0; k < 2; k++) {",
    "    float dt = uTempo - uEv[k].y;",
    "    float g = envelope(dt, 0.6);",
    "    float d = abs(mod(aInfo.w - uEv[k].z - uRot + 3.14159265, 6.2831853) - 3.14159265);",
    "    if (g > 0.0 && d < 0.24) {",
    "      escala = mix(1.0, 1.9 - d / 0.24 * 0.5, g);",
    "      brilho = pisca(dt / 2.6); largura = mix(1.0, 2.0, g); corEv = uEvCor[k];",
    "    } else if (g > 0.0 && d < 0.6) {",
    "      escala = mix(1.0, 0.45 + (d - 0.24) / 0.36 * 0.55, g); op = mix(0.6, 0.4, g);",
    "    }",
    "  }",
    "  vec2 dir = aBase.zw;",
    "  float len = comp * escala;",
    "  vec2 p;",
    "  if (aInfo.z < 0.5) {",
    "    float borda = largura * 0.5 + uPx;",
    "    p = aBase.xy + dir * (len * aInfo.y) + vec2(-dir.y, dir.x) * (aInfo.x * borda);",
    "    vForma = vec3(aInfo.x * borda, 0.0, largura * 0.5) / uPx;",
    "  } else {",
    "    float r = 1.8 * escala;",
    "    p = aBase.xy + dir * len + aInfo.xy * (r + uPx);",
    "    vForma = vec3(aInfo.xy * (r + uPx), r) / uPx;",
    "  }",
    "  gl_Position = tela(uCentro + p);",
    "  vCor = vec4(mix(vec3(0.875, 0.894, 1.0), corEv, brilho), mix(op, 1.0, brilho));",
    "}",
  ].join("\n");

  var FS_ESPINHO = [
    "varying vec4 vCor;",
    "varying vec3 vForma;",
    "void main() {",
    "  float a = 1.0 - smoothstep(vForma.z - 0.5, vForma.z + 0.5, length(vForma.xy));",
    "  a *= vCor.a;",
    "  gl_FragColor = vec4(vCor.rgb * a, a);",
    "}",
  ].join("\n");

  // Brilho: a elipse 330×315 da maquete (traço de 26, opacidade 0,28, desfoque 18) como faixa de
  // 120 px com queda gaussiana; a cor segue o degradê diagonal dela.
  var VS_BRILHO = [
    "attribute vec3 aAnel;", // cos, sen e lado da faixa (-1 dentro, 1 fora)
    "varying float vD;",
    "varying float vT;",
    "void main() {",
    "  float d = aAnel.z * 60.0;",
    "  vec2 p = vec2(aAnel.x * (330.0 + d), aAnel.y * (315.0 + d));",
    "  vD = d;",
    "  vT = ((p.x + 330.0) / 660.0 + (p.y + 315.0) / 630.0) * 0.5;",
    "  gl_Position = tela(uCentro + p);",
    "}",
  ].join("\n");

  var FS_BRILHO = [
    "varying float vD;",
    "varying float vT;",
    "void main() {",
    "  float t = clamp(vT, 0.0, 1.0);",
    "  vec3 c = mix(vec3(0.302, 0.388, 0.941), vec3(0.478, 0.549, 1.0), t / 0.45);",
    "  if (t > 0.75) c = mix(vec3(0.957, 0.957, 0.945), vec3(0.153, 0.259, 0.91), (t - 0.75) / 0.25);",
    "  else if (t > 0.45) c = mix(vec3(0.478, 0.549, 1.0), vec3(0.957, 0.957, 0.945), (t - 0.45) / 0.3);",
    "  float a = 0.15 * exp(-vD * vD / 760.0);",
    "  gl_FragColor = vec4(c * a, a);",
    "}",
  ].join("\n");

  // ---------- malhas (montadas uma vez) ----------
  function malhaDosFios(fios) {
    var v = [];
    var ind = [];
    for (var i = 0; i < fios.length; i++) {
      var q = fios[i].p;
      var cor = rgb(fios[i].cor);
      var pts = [];
      var total = 0;
      for (var k = 0; k <= AMOSTRAS; k++) {
        var u = k / AMOSTRAS;
        var w = 1 - u;
        var b = [w * w * w, 3 * w * w * u, 3 * w * u * u, u * u * u];
        var x = b[0] * q[0] + b[1] * q[2] + b[2] * q[4] + b[3] * q[6];
        var y = b[0] * q[1] + b[1] * q[3] + b[2] * q[5] + b[3] * q[7];
        var dx = 3 * w * w * (q[2] - q[0]) + 6 * w * u * (q[4] - q[2]) + 3 * u * u * (q[6] - q[4]);
        var dy = 3 * w * w * (q[3] - q[1]) + 6 * w * u * (q[5] - q[3]) + 3 * u * u * (q[7] - q[5]);
        var n = Math.sqrt(dx * dx + dy * dy) || 1;
        if (k) total += Math.sqrt(Math.pow(x - pts[k - 1][0], 2) + Math.pow(y - pts[k - 1][1], 2));
        pts.push([x, y, -dy / n, dx / n, total]);
      }
      var base = i * VERT_FIO;
      for (var m = 0; m <= AMOSTRAS; m++) {
        for (var lado = -1; lado <= 1; lado += 2) {
          var pt = pts[m];
          v.push(pt[0], pt[1], pt[2], pt[3], lado, pt[4] / total, i, cor[0], cor[1], cor[2]);
          v.push(fios[i].rota[0], fios[i].rota[1], fios[i].ambiente[0], fios[i].ambiente[1]);
        }
        if (m < AMOSTRAS) {
          var a0 = base + 2 * m;
          ind.push(a0, a0 + 1, a0 + 2, a0 + 1, a0 + 3, a0 + 2);
        }
      }
    }
    return { v: new Float32Array(v), ind: new Uint16Array(ind) };
  }

  function malhaDosEspinhos(espinhos) {
    var v = [];
    var ind = [];
    var cantos = [-1, 0, 1, 0, -1, 1, 1, 1, -1, -1, 1, -1, -1, 1, 1, 1];
    for (var j = 0; j < espinhos.length; j++) {
      var e = espinhos[j];
      for (var c = 0; c < 8; c++) {
        v.push(e.x, e.y, Math.cos(e.ang), Math.sin(e.ang));
        v.push(cantos[2 * c], cantos[2 * c + 1], c < 4 ? 0 : 1, e.ang);
      }
      for (var f = 0; f < 2; f++) {
        var a0 = j * 8 + f * 4;
        ind.push(a0, a0 + 1, a0 + 2, a0 + 1, a0 + 3, a0 + 2);
      }
    }
    return { v: new Float32Array(v), ind: new Uint16Array(ind) };
  }

  function malhaDoBrilho() {
    var v = [];
    var ind = [];
    var N = 96;
    for (var k = 0; k <= N; k++) {
      var a = (k / N) * DOIS_PI;
      v.push(Math.cos(a), Math.sin(a), -1, Math.cos(a), Math.sin(a), 1);
      if (k < N) ind.push(2 * k, 2 * k + 1, 2 * k + 2, 2 * k + 1, 2 * k + 3, 2 * k + 2);
    }
    return { v: new Float32Array(v), ind: new Uint16Array(ind) };
  }

  // ---------- WebGL ----------
  function compilar(gl, tipo, fonte) {
    var s = gl.createShader(tipo);
    gl.shaderSource(s, fonte);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error("shader");
    return s;
  }

  // `atributos`: [nome, tamanho, buffer, passo em bytes, início em bytes], na ordem dos índices.
  function programa(gl, vs, fs, atributos) {
    var p = gl.createProgram();
    gl.attachShader(p, compilar(gl, gl.VERTEX_SHADER, VS_COMUM + vs));
    gl.attachShader(p, compilar(gl, gl.FRAGMENT_SHADER, FS_COMUM + fs));
    for (var i = 0; i < atributos.length; i++) gl.bindAttribLocation(p, i, atributos[i][0]);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error("link");
    var u = {};
    var nomes = ["uCentro", "uTempo", "uRot", "uPx", "uEv", "uEvCor", "uModo", "uTroca"];
    for (var k = 0; k < nomes.length; k++) u[nomes[k]] = gl.getUniformLocation(p, nomes[k]);
    return { p: p, atributos: atributos, u: u };
  }

  function buffer(gl, tipo, dados, uso) {
    var b = gl.createBuffer();
    gl.bindBuffer(tipo, b);
    gl.bufferData(tipo, dados, uso || gl.STATIC_DRAW);
    return b;
  }

  function montarGl(gl, canvas, geo, opcoes) {
    var px = 1;
    // O canvas no tamanho em que aparece: CSS × escala da tela (`encaixar`) × devicePixelRatio.
    function escala(k) {
      var f = Math.min(FATOR_MAX, Math.max(0.25, k * (window.devicePixelRatio || 1)));
      px = 1 / f;
      versao++;
      canvas.width = Math.round(QUADRO[2] * f);
      canvas.height = Math.round(QUADRO[3] * f);
      gl.viewport(0, 0, canvas.width, canvas.height);
    }
    canvas.style.left = QUADRO[0] + "px";
    canvas.style.top = QUADRO[1] + "px";
    canvas.style.width = QUADRO[2] + "px";
    canvas.style.height = QUADRO[3] + "px";
    var mf = malhaDosFios(geo.fios);
    var me = malhaDosEspinhos(geo.espinhos);
    var mb = malhaDoBrilho();
    var ARRAY = gl.ARRAY_BUFFER;
    var ELEM = gl.ELEMENT_ARRAY_BUFFER;
    var bFio = buffer(gl, ARRAY, mf.v);
    var ligados = new Float32Array(geo.fios.length * VERT_FIO);
    var bLigado = buffer(gl, ARRAY, ligados, gl.DYNAMIC_DRAW);
    var bEsp = buffer(gl, ARRAY, me.v);
    var comps = new Float32Array(geo.espinhos.length * 16);
    var antes = [];
    var depois = [];
    for (var j = 0; j < geo.espinhos.length; j++) {
      antes.push(ESPINHO_MIN);
      depois.push(ESPINHO_MIN);
    }
    for (var c = 0; c < comps.length; c++) comps[c] = ESPINHO_MIN;
    var bComp = buffer(gl, ARRAY, comps, gl.DYNAMIC_DRAW);
    var bBrilho = buffer(gl, ARRAY, mb.v);
    var pBrilho = programa(gl, VS_BRILHO, FS_BRILHO, [["aAnel", 3, bBrilho, 12, 0]]);
    var pEsp = programa(gl, VS_ESPINHO, FS_ESPINHO, [
      ["aBase", 4, bEsp, 32, 0],
      ["aInfo", 4, bEsp, 32, 16],
      ["aComp", 2, bComp, 8, 0],
    ]);
    var pFio = programa(gl, VS_FIO, FS_FIO, [
      ["aGeo", 4, bFio, 56, 0],
      ["aFio", 3, bFio, 56, 16],
      ["aCor", 3, bFio, 56, 28],
      ["aTempo", 4, bFio, 56, 40],
      ["aLigado", 1, bLigado, 4, 0],
    ]);
    // Uma chamada de desenho por camada; fios e pulsos usam o mesmo programa e a mesma malha.
    var camadas = [
      [pBrilho, mb],
      [pEsp, me],
      [pFio, mf, 0],
      [pFio, mf, 1],
    ];
    // Com OES_vertex_array_object (o Chromium 87 tem), os atributos de cada programa ficam
    // gravados num VAO; sem ele, são religados a cada troca de programa.
    var vaos = gl.getExtension("OES_vertex_array_object");
    var programas = [pBrilho, pEsp, pFio];
    for (var q = 0; q < programas.length; q++) {
      var pr = programas[q];
      gl.useProgram(pr.p);
      gl.uniform2f(pr.u.uCentro, opcoes.centro[0], opcoes.centro[1]);
      pr.versao = -1;
      if (vaos) {
        pr.vao = vaos.createVertexArrayOES();
        vaos.bindVertexArrayOES(pr.vao);
        ligarAtributos(pr);
      }
    }
    if (vaos) vaos.bindVertexArrayOES(null);
    var malhas = [mb, me, mf];
    for (var d = 0; d < malhas.length; d++) malhas[d].b = buffer(gl, ELEM, malhas[d].ind);
    var ev = new Float32Array([0, -1000, 0, 0, 0, -1000, 0, 0]);
    var evCor = new Float32Array(6);
    var vez = 0;
    var troca = -1000;
    var versao = 0; // muda com evento, espinhos e escala: só então esses uniforms são reenviados
    var t0 = performance.now();
    var vivo = true;

    function ligarAtributos(pr) {
      for (var a = 0; a < 5; a++) {
        if (a >= pr.atributos.length) {
          gl.disableVertexAttribArray(a);
          continue;
        }
        var at = pr.atributos[a];
        gl.bindBuffer(ARRAY, at[2]);
        gl.enableVertexAttribArray(a);
        gl.vertexAttribPointer(a, at[1], gl.FLOAT, false, at[3], at[4]);
      }
    }

    function tempo() {
      return (performance.now() - t0) / 1000;
    }

    function giro(t) {
      var f = t / VOLTA_S;
      return DOIS_PI * (f - Math.floor(f));
    }

    function quadro() {
      if (!vivo) return;
      var t = tempo();
      var rot = giro(t);
      var atual = null;
      gl.clear(gl.COLOR_BUFFER_BIT);
      for (var k = 0; k < camadas.length; k++) {
        var pr = camadas[k][0];
        var m = camadas[k][1];
        if (pr !== atual) {
          atual = pr;
          gl.useProgram(pr.p);
          if (vaos) vaos.bindVertexArrayOES(pr.vao);
          else ligarAtributos(pr);
          gl.bindBuffer(ELEM, m.b);
          gl.uniform1f(pr.u.uTempo, t);
          gl.uniform1f(pr.u.uRot, rot);
          if (pr.versao !== versao) {
            pr.versao = versao;
            gl.uniform4fv(pr.u.uEv, ev);
            gl.uniform3fv(pr.u.uEvCor, evCor);
            gl.uniform1f(pr.u.uTroca, troca);
            gl.uniform1f(pr.u.uPx, px);
          }
        }
        if (camadas[k].length > 2) gl.uniform1f(pr.u.uModo, camadas[k][2]);
        gl.drawElements(gl.TRIANGLES, m.ind.length, gl.UNSIGNED_SHORT, 0);
      }
      window.requestAnimationFrame(quadro);
    }

    // Contexto perdido (driver, memória da TV): para o laço e devolve o anel ao SVG parado.
    canvas.addEventListener(
      "webglcontextlost",
      function () {
        vivo = false;
        if (opcoes.aoPerder) opcoes.aoPerder();
      },
      false,
    );
    gl.clearColor(0, 0, 0, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    escala(1);
    window.requestAnimationFrame(quadro);

    return {
      escala: escala,
      // Novo tamanho dos espinhos: parte de onde a transição anterior está agora.
      espinhos: function (novos) {
        var t = tempo();
        var k = 1 - Math.pow(1 - Math.min(1, Math.max(0, (t - troca) / TROCA_S)), 3);
        for (var j = 0; j < antes.length; j++) {
          antes[j] += (depois[j] - antes[j]) * k;
          depois[j] = novos[j] === undefined ? ESPINHO_MIN : novos[j];
          for (var c = 0; c < 8; c++) {
            comps[(j * 8 + c) * 2] = antes[j];
            comps[(j * 8 + c) * 2 + 1] = depois[j];
          }
        }
        troca = t;
        versao++;
        gl.bindBuffer(ARRAY, bComp);
        gl.bufferSubData(ARRAY, 0, comps);
      },
      pulsos: function (n) {
        for (var i = 0; i < ligados.length; i++) ligados[i] = 0;
        var lista = fiosComPulso(n, geo.fios.length);
        for (var k = 0; k < lista.length; k++) {
          for (var c = 0; c < VERT_FIO; c++) ligados[lista[k] * VERT_FIO + c] = 1;
        }
        gl.bindBuffer(ARRAY, bLigado);
        gl.bufferSubData(ARRAY, 0, ligados);
      },
      // Evento no ângulo da tela: acende os vizinhos do fio que está ali agora.
      evento: function (cor, angTela) {
        var t = tempo();
        var i = fioNoAngulo(geo.fios, angTela, giro(t));
        ev.set([i, t, geo.fios[i].ang, 0], vez * 4);
        evCor.set(rgb(cor), vez * 3);
        vez = 1 - vez;
        versao++;
        return i;
      },
    };
  }

  // Devolve o controle do anel, ou null sem WebGL (o painel fica com o SVG parado).
  function criar(canvas, geo, opcoes) {
    var gl = null;
    var atributos = {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
    };
    try {
      gl =
        canvas.getContext("webgl", atributos) || canvas.getContext("experimental-webgl", atributos);
      return gl ? montarGl(gl, canvas, geo, opcoes || {}) : null;
    } catch (e) {
      return null;
    }
  }

  window.AnelTv = {
    ESPINHO_MAX: ESPINHO_MAX,
    geometria: geometria,
    vizinhos: vizinhos,
    fioNoAngulo: fioNoAngulo,
    cabecaDoPulso: cabecaDoPulso,
    envelope: envelope,
    pisca: pisca,
    espinhoNoEvento: espinhoNoEvento,
    comprimentos: comprimentos,
    fiosComPulso: fiosComPulso,
    corDoTipo: corDoTipo,
    podeTentarWebgl: podeTentarWebgl,
    criar: criar,
  };
})();

/*
 * Painel da TV (#2722, desenho docs/superpowers/specs/2026-11-29-painel-da-tv-design.md), feito
 * para o navegador da TV (LG, Chromium 87, processador fraco, cookies desligados): o desenho é
 * montado UMA vez e a cada resumo só trocam textos, alturas e atributos. O anel é desenhado pela
 * placa (WebGL, #3560, o módulo AnelTv acima); sem WebGL fica o anel SVG parado. Perfil "tv" (user agent de TV
 * ou `?tv`) com poucos pulsos de ambiente (#3490); perfil completo (PC) com vidro e mais pulsos.
 * ES5 e XMLHttpRequest, sem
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
  var ESPERA_MIN_S = 5;
  var ESPERA_MAX_S = 60;
  var RECARREGA_MS = 6 * 60 * 60 * 1000; // navegador de TV vaza memória: recomeça a cada 6 h
  var PRAZO_MS = 15000;
  // Pulsos de ambiente dos fios (#3490): de PULSOS_MIN a PULSOS_MAX pela carga; na TV, até
  // PULSOS_MAX_TV. A luz corre pelo shader (AnelTv); o anel SVG parado não tem pulso.
  var PULSOS_MIN = 3;
  var PULSOS_MAX = 14;
  var PULSOS_MAX_TV = 4;

  var Anel = window.AnelTv;
  var el = {};
  var geo = null;
  var anelGl = null;
  var espinhos = [];
  var compsEspinhos = [];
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

  // Anel (#3560): o canvas com WebGL por baixo e, por cima, o SVG só com o miolo. Sem WebGL (ou
  // com o contexto perdido depois) o SVG ganha os fios e os espinhos, parados.
  function montarAnel(pai) {
    geo = Anel.geometria();
    el.anelGl = Anel.podeTentarWebgl(window) ? no("canvas", "anel-gl", pai) : null;
    el.anel = svg(
      "svg",
      { class: "anel", viewBox: "0 0 1080 1080", width: 1080, height: 1080 },
      pai,
    );
    el.miolo = svg("ellipse", { cx: CX, cy: CY, rx: 120, ry: 134, class: "miolo" }, el.anel);
    anelGl = el.anelGl && Anel.criar(el.anelGl, geo, { centro: [CX, CY], aoPerder: anelParado });
    if (!anelGl) anelParado();
  }

  function anelParado() {
    anelGl = null;
    if (el.anelGl && el.anelGl.parentNode) el.anelGl.parentNode.removeChild(el.anelGl);
    if (espinhos.length) return;
    for (var i = 0; i < geo.fios.length; i++) {
      var q = geo.fios[i].p.map(function (n, k) {
        return (n + (k % 2 ? CY : CX)).toFixed(1);
      });
      var d = "M" + q[0] + " " + q[1] + " C" + q.slice(2).join(" ");
      el.anel.insertBefore(svg("path", { d: d, stroke: geo.fios[i].cor, class: "fio" }), el.miolo);
    }
    var max = Anel.ESPINHO_MAX;
    for (var j = 0; j < geo.espinhos.length; j++) {
      var e = geo.espinhos[j];
      var x = CX + e.x;
      var y = CY + e.y;
      // Desenhado no comprimento máximo e encolhido por `scale` a partir da base (#3490).
      var linha = svg("line", { x1: x.toFixed(1), y1: y.toFixed(1), class: "espinho" });
      linha.setAttribute("x2", (x + max * Math.cos(e.ang)).toFixed(1));
      linha.setAttribute("y2", (y + max * Math.sin(e.ang)).toFixed(1));
      linha.setAttribute("vector-effect", "non-scaling-stroke");
      linha.style.transformOrigin = x.toFixed(1) + "px " + y.toFixed(1) + "px";
      el.anel.insertBefore(linha, el.miolo);
      espinhos.push(linha);
    }
    escalarEspinhos();
  }

  function escalarEspinhos() {
    for (var j = 0; j < espinhos.length; j++) {
      var len = compsEspinhos[j] || 10;
      espinhos[j].style.transform = "scale(" + (len / Anel.ESPINHO_MAX).toFixed(3) + ")";
    }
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
    compsEspinhos = Anel.comprimentos(serie);
    if (anelGl) anelGl.espinhos(compsEspinhos);
    else escalarEspinhos();
    atualizarPulsos(carga.por_minuto || 0);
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
    if (anelGl) anelGl.pulsos(n);
  }

  // Teto por perfil; com teto 0 o perfil fica sem pulso (o piso não passa do teto).
  function quantosPulsos(porMinuto, tv) {
    var teto = tv ? PULSOS_MAX_TV : PULSOS_MAX;
    return Math.min(teto, Math.max(PULSOS_MIN, Math.round(PULSOS_MIN + porMinuto / 8)));
  }

  // Balões (#3490), no visual da maquete: de tempos em tempos um balão aponta um ponto do anel
  // com um número REAL do último resumo (os mesmos dos cartões; nada de evento inventado). Um só
  // elemento, reaproveitado: a cada vez só trocam textos, posição e a classe que reinicia o CSS.
  // A cor de cada balão é a do tipo da maquete (#3560), a mesma com que o anel acende os fios.
  var TIPO_DO_BALAO = {
    FERRAMENTA: "FERRAMENTA",
    CONECTOR: "INTEGRAÇÃO",
    SPACE: "MENSAGEM",
    MODELO: "ARTEFATO",
    RESPOSTA: "APRESENTAÇÃO",
    CARGA: "BRAIN",
    CACHE: "MENSAGEM",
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
    // Entre um balão e outro, sem animação nenhuma rodando.
    b.addEventListener("animationend", function () {
      b.className = "balao";
    });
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
    var cor = Anel.corDoTipo(TIPO_DO_BALAO[item[0]]);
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
    if (anelGl) anelGl.evento(cor, ang);
  }

  // Um cartão por quadro: o resumo inteiro num quadro só travava a TV (estilo, camadas e pintura
  // de 60 a 100 ms a cada 7 s). Resumo novo no meio troca a fila do que falta.
  // [atualização, campo do resumo, valor sem o campo], na ordem em que se desenham.
  var CARTOES = [
    [atualizarContador, "interacoes_hoje", 0],
    [atualizarCarga, "carga", { por_minuto: 0, por_segundo: [] }],
    [atualizarAssuntos, "assuntos", []],
    [atualizarModelos, "modelos", []],
    [atualizarTelemetria, "telemetria", {}],
    [atualizarSpaces, "spaces", []],
    [atualizarTokens, "tokens", { por_minuto: 0, serie: [] }],
    [atualizarFerramentas, "ferramentas", []],
    [atualizarTempo, "tempo_resposta", { faixas: [] }],
  ];
  var filaDesenho = [];

  function atualizarContador(n) {
    texto(el.contador, milhar(n));
    el.contador.className = "contador" + (String(n).length > 5 ? " longo" : "");
  }

  function desenhar(r) {
    ultimoResumo = r;
    if (!filaDesenho.length) window.requestAnimationFrame(proximoCartao);
    filaDesenho = CARTOES.slice();
  }

  function proximoCartao() {
    var c = filaDesenho.shift();
    c[0](ultimoResumo[c[1]] || c[2]);
    if (filaDesenho.length) window.requestAnimationFrame(proximoCartao);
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
    if (anelGl) anelGl.escala(k);
  }

  // `?diag`: fps (média de 1 s), pior quadro, canvas e tela, num canto. Sem `?diag` nada disso existe.
  function ligarDiag() {
    var d = no("div", "", document.body);
    d.id = "diag";
    var inicio = 0;
    var ultimo = 0;
    var quadros = 0;
    var pior = 0;
    function laco(agora) {
      if (ultimo) {
        quadros++;
        pior = Math.max(pior, agora - ultimo);
      } else inicio = agora;
      ultimo = agora;
      if (agora - inicio >= 1000) {
        var gl = el.anelGl && el.anelGl.parentNode ? el.anelGl : null;
        var tela = window.innerWidth + "×" + window.innerHeight;
        d.textContent = [
          Math.round((quadros * 1000) / (agora - inicio)) + " fps",
          "pior " + Math.round(pior) + " ms",
          "canvas " + (gl ? gl.width + "×" + gl.height : "SVG"),
          tela + " @" + (window.devicePixelRatio || 1),
        ].join(" · ");
        inicio = agora;
        quadros = 0;
        pior = 0;
      }
      window.requestAnimationFrame(laco);
    }
    window.requestAnimationFrame(laco);
  }

  function iniciar() {
    montar(document.getElementById("raiz"), ehTv(navigator.userAgent, location.search));
    encaixar();
    window.addEventListener("resize", encaixar);
    if (/[?&]diag\b/.test(location.search)) ligarDiag();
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
    tipoDoBalao: function (tipo) {
      return TIPO_DO_BALAO[tipo];
    },
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iniciar);
  else iniciar();
})();
