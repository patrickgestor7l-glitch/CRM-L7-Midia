/**
 * Fundo animado (gradiente "vivo" em WebGL, adaptado do componente Velaris).
 * Ruído simplex que mistura 4 cores, com vinheta, brilho e granulado.
 *
 * Cuidados que o original não tinha:
 *  - quem pede "menos movimento" no aparelho vê um quadro parado;
 *  - sem WebGL, fica o gradiente de CSS do contêiner (nada quebra);
 *  - pausa quando sai da tela e libera a placa de vídeo ao desmontar.
 */
import { useEffect, useRef, type ReactNode } from 'react';

const VERTEX = `
attribute vec2 position;
varying vec2 vUv;
void main() {
  vUv = position * 0.5 + 0.5;
  gl_Position = vec4(position, 0.0, 1.0);
}`;

const FRAGMENT = `
precision highp float;
varying vec2 vUv;
uniform vec2  u_resolution;
uniform float u_time;
uniform float u_grain;
uniform vec3  u_colors[4];
uniform vec3  u_bg;

vec3 permute(vec3 x) { return mod(((x*34.0)+1.0)*x, 289.0); }

float snoise(vec2 v){
  const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
  vec2 i  = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod(i, 289.0);
  vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0,x0), dot(x12.xy,x12.xy), dot(x12.zw,x12.zw)), 0.0);
  m = m*m; m = m*m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0*a0 + h*h);
  vec3 g;
  g.x  = a0.x  * x0.x  + h.x  * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}

void main() {
  vec2 uv = vUv;
  float ratio = u_resolution.x / u_resolution.y;
  vec2 p = uv - 0.5;
  p.x *= ratio;
  float t = u_time * 0.1;

  float n1 = snoise(p * 0.4 + vec2(t * 0.2, -t * 0.3));
  float n2 = snoise(p * 0.55 + vec2(-t * 0.15, t * 0.25) + n1 * 0.25);
  float n3 = snoise(p * 0.75 + vec2(t * 0.1, -t * 0.2) + n2 * 0.2);

  vec3 col = u_bg;
  float dist = length(p) * 1.5;
  float vignette = 1.0 - smoothstep(0.3, 1.2, dist);

  col = mix(col, u_colors[0], smoothstep(-0.2, 0.5, n1) * 0.85);
  col = mix(col, u_colors[1], smoothstep(-0.1, 0.6, n2) * 0.7);
  col = mix(col, u_colors[2], smoothstep(-0.3, 0.4, n3) * 0.6);
  col = mix(col, u_colors[3], smoothstep(0.0, 0.7, n1 * n2) * 0.5);

  float glow = smoothstep(0.8, 0.0, dist) * 0.3;
  col += u_colors[1] * glow;
  col = mix(col * 0.2, col, vignette);

  float grain = fract(sin(dot(uv, vec2(12.9898, 78.233))) * 43758.5453 + u_time);
  col += (grain - 0.5) * u_grain * 0.1;
  gl_FragColor = vec4(col, 1.0);
}`;

const rgb = (hex: string): [number, number, number] => {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
};

export interface FundoAnimadoProps {
  /** Cor de fundo (#RRGGBB). */
  fundo?: string;
  /** Até 4 cores (#RRGGBB) misturadas pelo ruído. */
  cores?: readonly string[];
  velocidade?: number;
  granulado?: number;
  className?: string;
  children?: ReactNode;
}

const CORES_PADRAO = ['#1e40af', '#06b6d4', '#0b1a5c', '#38bdf8'] as const;

export function FundoAnimado({
  fundo = '#020617', cores = CORES_PADRAO, velocidade = 2, granulado = 0.3, className, children,
}: FundoAnimadoProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const caixaRef = useRef<HTMLDivElement | null>(null);
  // As cores entram por string: um array novo a cada render não reinicia o WebGL.
  const chaveCores = cores.slice(0, 4).join(',');

  useEffect(() => {
    const canvas = canvasRef.current;
    const caixa = caixaRef.current;
    if (!canvas || !caixa) return;
    const gl = canvas.getContext('webgl', { antialias: false, premultipliedAlpha: false });
    if (!gl) return; // sem WebGL: fica o gradiente de CSS

    const compilar = (tipo: number, src: string) => {
      const s = gl.createShader(tipo)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };
    const vs = compilar(gl.VERTEX_SHADER, VERTEX);
    const fs = compilar(gl.FRAGMENT_SHADER, FRAGMENT);
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const pos = gl.getAttribLocation(prog, 'position');
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);

    const u = {
      res: gl.getUniformLocation(prog, 'u_resolution'),
      time: gl.getUniformLocation(prog, 'u_time'),
      grain: gl.getUniformLocation(prog, 'u_grain'),
      colors: gl.getUniformLocation(prog, 'u_colors'),
      bg: gl.getUniformLocation(prog, 'u_bg'),
    };
    // Fixos: enviados uma vez só.
    gl.uniform1f(u.grain, granulado);
    gl.uniform3f(u.bg, ...rgb(fundo));
    gl.uniform3fv(u.colors, new Float32Array(chaveCores.split(',').flatMap(rgb)));

    const parado = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let raf = 0;
    let visivel = true;
    const desenhar = (t: number) => {
      gl.uniform2f(u.res, canvas.width, canvas.height);
      gl.uniform1f(u.time, (parado ? 8000 : t) * 0.001 * velocidade);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    const laco = (t: number) => {
      desenhar(t);
      raf = visivel && !parado ? requestAnimationFrame(laco) : 0;
    };
    const ajustar = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round(caixa.clientWidth * dpr));
      canvas.height = Math.max(1, Math.round(caixa.clientHeight * dpr));
      gl.viewport(0, 0, canvas.width, canvas.height);
      if (parado || !raf) desenhar(performance.now());
    };
    const ro = new ResizeObserver(ajustar);
    ro.observe(caixa);
    // Fora da tela, não gasta bateria.
    const io = new IntersectionObserver(([e]) => {
      visivel = Boolean(e?.isIntersecting);
      if (visivel && !raf && !parado) raf = requestAnimationFrame(laco);
    });
    io.observe(caixa);
    ajustar();
    if (!parado) raf = requestAnimationFrame(laco);
    canvas.dataset['pronto'] = '1';

    return () => {
      ro.disconnect();
      io.disconnect();
      cancelAnimationFrame(raf);
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    };
  }, [fundo, chaveCores, velocidade, granulado]);

  return (
    <div ref={caixaRef} className={`fundo-animado${className ? ` ${className}` : ''}`}>
      <canvas ref={canvasRef} aria-hidden="true" />
      <div className="fundo-animado-conteudo">{children}</div>
    </div>
  );
}
