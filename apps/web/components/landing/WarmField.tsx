"use client";

import { useEffect, useRef } from "react";
import { isSlowDevice } from "./slowDevice";

/**
 * The moving background of the hero and closing panels: warped noise drawn by a WebGL shader in the --ow-f-* colours
 * (cream, with a gold wash toward the bottom right). Drawn at quarter resolution and 30 fps, only while visible; still
 * with reduced motion or on slow devices; without WebGL the CSS gradient (.ow-warm) shows instead.
 */

const VERT = `attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}`;

const FRAG = `precision mediump float;
uniform vec2 uRes;uniform float uTime;
uniform vec3 cBase,cHi,cMid,cDeep,cTint;
float hash(vec2 c){c=fract(c*vec2(.1373,.2179)+.0731);c+=dot(c,c.yx+23.17);return fract(c.x*c.y*41.73);}
float noise(vec2 v){vec2 i=floor(v),f=fract(v);vec2 u=f*f*f*(f*(f*6.-15.)+10.);
float a=6.2831853*hash(i),b=6.2831853*hash(i+vec2(1.,0.)),c=6.2831853*hash(i+vec2(0.,1.)),d=6.2831853*hash(i+1.);
float na=dot(vec2(cos(a),sin(a)),f),nb=dot(vec2(cos(b),sin(b)),f-vec2(1.,0.));
float nc=dot(vec2(cos(c),sin(c)),f-vec2(0.,1.)),nd=dot(vec2(cos(d),sin(d)),f-1.);
return 2.1*mix(mix(na,nb,u.x),mix(nc,nd,u.x),u.y);}
void main(){
  vec2 uv=gl_FragCoord.xy/uRes;
  vec2 p=uv*vec2(uRes.x/uRes.y,1.)*.42;
  float t=uTime*.045;
  vec2 q=vec2(noise(p+vec2(0.,t)),noise(p+vec2(5.2,-t*.8)));
  vec2 r=vec2(noise(p+.85*q+vec2(1.7,9.2)+t*.5),noise(p+.85*q+vec2(8.3,2.8)-t*.4));
  float f=noise(p+1.1*r);
  vec3 col=cBase;
  col=mix(col,cMid,smoothstep(-.7,.9,f)*.9);
  col=mix(col,cHi,smoothstep(-.2,.85,r.x));
  col=mix(col,cHi,smoothstep(.1,1.,q.x)*.55);
  col=mix(col,cDeep,smoothstep(.3,1.,-f)*.35);
  float corner=smoothstep(.2,1.1,uv.x*.75+(1.-uv.y)*.7);
  float g=corner*(.6+.4*smoothstep(-.6,.9,q.y));
  col=mix(col,cTint,g*.62);
  float n=hash(gl_FragCoord.xy);
  col+=(n-.5)*(2./255.);
  gl_FragColor=vec4(col,1.);
}`;

function hex(v: string): [number, number, number] {
  const s = v.trim().replace("#", "");
  const n = s.length === 3 ? s.split("").map((c) => c + c).join("") : s;
  const i = parseInt(n.slice(0, 6), 16);
  if (Number.isNaN(i)) return [0.97, 0.96, 0.93];
  return [((i >> 16) & 255) / 255, ((i >> 8) & 255) / 255, (i & 255) / 255];
}

const COLOUR_UNIFORMS = ["cBase", "cHi", "cMid", "cDeep", "cTint"] as const;
const COLOUR_TOKENS = ["--ow-f-a", "--ow-f-hi", "--ow-f-mid", "--ow-f-deep", "--ow-f-t1"];

export function WarmField({ className = "" }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const gl = canvas.getContext("webgl", { antialias: false, premultipliedAlpha: false });
    if (!gl) return;

    const shader = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
    gl.useProgram(prog);

    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const uRes = gl.getUniformLocation(prog, "uRes");
    const uTime = gl.getUniformLocation(prog, "uTime");
    const cs = getComputedStyle(canvas);
    COLOUR_UNIFORMS.forEach((name, i) => gl.uniform3fv(gl.getUniformLocation(prog, name), hex(cs.getPropertyValue(COLOUR_TOKENS[i]!))));

    const SCALE = 0.25;
    const resize = () => {
      const w = Math.max(2, Math.round(canvas.clientWidth * SCALE));
      const h = Math.max(2, Math.round(canvas.clientHeight * SCALE));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        gl.viewport(0, 0, w, h);
      }
      gl.uniform2f(uRes, w, h);
    };

    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches || isSlowDevice();
    const seed = 40; // begin 40 s in, so the very first frame already shows a mixed pattern
    const FRAME_MS = 1000 / 30;
    let raf = 0;
    let visible = true;
    let last = 0;
    // Animation time counts only frames actually drawn, so a paused field picks up where it left off.
    let clock = 0;

    const draw = () => {
      gl.uniform1f(uTime, seed + clock / 1000);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    const loop = (now: number) => {
      raf = 0;
      if (!visible || document.hidden) return;
      const dt = now - last;
      if (dt >= FRAME_MS) {
        clock += Math.min(dt, 100);
        last = now;
        draw();
      }
      raf = requestAnimationFrame(loop);
    };
    const play = () => {
      if (still || raf || !visible || document.hidden) return;
      last = performance.now();
      raf = requestAnimationFrame(loop);
    };

    resize();
    draw();
    canvas.style.opacity = "1";
    play();

    const ro = new ResizeObserver(() => {
      resize();
      draw();
    });
    ro.observe(canvas);
    const io = new IntersectionObserver(([e]) => {
      visible = !!e?.isIntersecting;
      play();
    });
    io.observe(canvas);
    const onVisibility = () => play();
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return (
    <div aria-hidden className={`pointer-events-none absolute inset-0 -z-10 ${className}`}>
      <div className="ow-warm" />
      <canvas ref={ref} className="absolute -left-[6%] -top-[6%] h-[112%] w-[112%] opacity-0 blur-[28px] transition-opacity duration-700" />
    </div>
  );
}
