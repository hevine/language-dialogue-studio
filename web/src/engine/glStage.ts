import type { CameraMove } from '@server/domain/types';

const VERTEX = `
attribute vec2 aPos;
varying vec2 vUv;
void main(){
  vUv = (aPos + 1.0) * 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

/**
 * Canvas 2D 造型 → WebGL 纹理 → 转场混合 + 镜头 + 颗粒/暗角/色调。
 *
 * 混合方向很容易写反：uProgress 的语义固定为「0 = 完全是上一镜，1 = 完全是当前镜」，
 * 所以最终是 mix(prev, cur, mask)。转场种类只决定 mask 的形状，不改变这个方向。
 */
const FRAGMENT = `
precision mediump float;
varying vec2 vUv;
uniform sampler2D uCurBg;
uniform sampler2D uCurFg;
uniform sampler2D uPrevBg;
uniform sampler2D uPrevFg;
uniform float uProgress;
uniform float uHasPrev;
uniform float uFade;
uniform float uTime;
uniform float uGrain;
uniform float uVignette;
uniform float uTintAmt;
uniform int uTransition;
uniform vec3 uCamCur;
uniform vec3 uCamPrev;
uniform vec3 uTint;

vec4 composite(sampler2D bg, sampler2D fg, vec2 uv){
  vec4 b = texture2D(bg, uv);
  vec4 f = texture2D(fg, uv);
  return vec4(mix(b.rgb, f.rgb, f.a), 1.0);
}
// cam = (zoom, 水平偏移, 垂直偏移)；偏移为正时取样点右移，画面内容左移，即镜头向右摇
vec2 cameraUv(vec2 uv, vec3 cam){
  return (uv - 0.5) / cam.x + 0.5 + vec2(cam.y, cam.z);
}
float hash(vec2 p){
  return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}
void main(){
  vec3 cur = composite(uCurBg, uCurFg, cameraUv(vUv, uCamCur)).rgb;
  vec3 prev = composite(uPrevBg, uPrevFg, cameraUv(vUv, uCamPrev)).rgb;
  float p = clamp(uProgress, 0.0, 1.0);
  // 线性混合在中段速度快、两端速度突变，观感就是「突然开始、突然停住」；用 smoothstep 缓入缓出
  float eased = p * p * (3.0 - 2.0 * p);
  float mask;
  if (uTransition == 0) {
    mask = 1.0;                                   // 硬切
  } else if (uTransition == 1) {
    mask = eased;                                 // 叠化
  } else if (uTransition == 2) {
    mask = smoothstep(vUv.x - 0.14, vUv.x + 0.14, p * 1.28 - 0.14);  // 横向擦除
  } else {
    float r = p * 0.95;
    mask = 1.0 - smoothstep(r - 0.09, r + 0.09, length((vUv - 0.5) * vec2(1.55, 1.0)));
  }
  vec3 color = mix(prev, cur, mix(mask, 1.0, 1.0 - uHasPrev));
  color = mix(color, color * uTint + 0.045, uTintAmt);
  // 颗粒在低分辨率格点上算，并按 12fps 换图案；逐像素逐帧重算等于整幅画面在抖
  vec2 grainCell = floor(vUv * vec2(640.0, 360.0));
  float grain = hash(grainCell + uTime) - 0.5;
  color += grain * uGrain;
  float vignette = 1.0 - uVignette * pow(length((vUv - 0.5) * 1.35), 2.0);
  gl_FragColor = vec4(clamp(color * vignette * uFade, 0.0, 1.0), 1.0);
}`;

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? '着色器编译失败');
  return shader;
}

export interface StageFrame {
  bg: HTMLCanvasElement;
  fg: HTMLCanvasElement;
}

export interface StageOptions {
  transition: 'cut' | 'dissolve' | 'wipe' | 'iris';
  /** 0 = 上一镜，1 = 当前镜 */
  progress: number;
  cameraMove: CameraMove;
  cameraProgress: number;
  time: number;
  tint: [number, number, number];
  tintAmount: number;
  /** 胶片颗粒强度，0 关闭；播放器里可关掉，避免整幅画面有细微抖动 */
  grain?: number;
  /** 入镜时从略大一点点收到 1.0，让每个镜头开头有个「落定」的过程，切镜不再硬碰硬 */
  cameraScale?: number;
  /** 上一镜定格时的镜头参数，叠化过程中两镜的取景才是连续的，不会「跳一下」 */
  previousCamera?: [number, number, number];
  /** 整体亮度系数，用于开场淡入 */
  fade?: number;
}

/** 缓入缓出：镜头起步和收尾都不突兀 */
function ease(p: number): number {
  const x = Math.max(0, Math.min(1, p));
  return x * x * (3 - 2 * x);
}

export function cameraFor(move: CameraMove, progress: number): [number, number, number] {
  const p = ease(progress);
  if (move === 'push-in') return [1 + p * 0.14, 0, 0];
  if (move === 'pull-out') return [1.14 - p * 0.14, 0, 0];
  // 偏移为正 → 取样点右移 → 镜头向右摇，与名字一致
  if (move === 'pan-left') return [1.08, -p * 0.055, 0];
  if (move === 'pan-right') return [1.08, p * 0.055, 0];
  return [1, 0, 0];
}

const TRANSITION_ID: Record<string, number> = { cut: 0, dissolve: 1, wipe: 2, iris: 3 };

export class GLStage {
  private gl: WebGLRenderingContext;
  private program: WebGLProgram;
  private textures: WebGLTexture[] = [];
  private u: Record<string, WebGLUniformLocation | null> = {};

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl', { alpha: false, preserveDrawingBuffer: true, antialias: true });
    if (!gl) throw new Error('浏览器不支持 WebGL，视频混合无法启动');
    this.gl = gl;
    this.program = gl.createProgram()!;
    gl.attachShader(this.program, compile(gl, gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(this.program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(this.program);
    if (!gl.getProgramParameter(this.program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(this.program) ?? '着色器链接失败');
    gl.useProgram(this.program);

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(this.program, 'aPos');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

    for (const name of [
      'uCurBg', 'uCurFg', 'uPrevBg', 'uPrevFg',
      'uProgress', 'uHasPrev', 'uFade',
      'uTime', 'uGrain', 'uVignette', 'uTintAmt',
      'uTransition', 'uCamCur', 'uCamPrev', 'uTint',
    ]) {
      this.u[name] = gl.getUniformLocation(this.program, name);
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
    for (let i = 0; i < 4; i += 1) {
      const texture = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      this.textures.push(texture);
    }
    [0, 1, 2, 3].forEach((unit, index) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, this.textures[index]);
      gl.uniform1i(this.u[['uCurBg', 'uCurFg', 'uPrevBg', 'uPrevFg'][index]] ?? null, unit);
    });
  }

  resize(width: number, height: number) {
    if (this.canvas.width === width && this.canvas.height === height) return;
    this.canvas.width = width;
    this.canvas.height = height;
    this.gl.viewport(0, 0, width, height);
  }

  private upload(index: number, source: HTMLCanvasElement) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + index);
    gl.bindTexture(gl.TEXTURE_2D, this.textures[index]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  render(current: StageFrame, previous: StageFrame | null, options: StageOptions) {
    const gl = this.gl;
    gl.useProgram(this.program);
    this.upload(0, current.bg);
    this.upload(1, current.fg);
    // 没有上一镜就完全不碰这两张纹理：省掉每帧 2×3.7MB 的上传，
    // 也避免着色器里读到上一次残留的旧画面（uHasPrev 已经把结果钳到当前镜）
    if (previous) {
      this.upload(2, previous.bg);
      this.upload(3, previous.fg);
    }
    this.resize(this.canvas.width, this.canvas.height);
    const mixing = Boolean(previous) && options.transition !== 'cut';
    gl.uniform1f(this.u.uProgress, mixing ? Math.max(0, Math.min(1, options.progress)) : 1);
    gl.uniform1f(this.u.uHasPrev, mixing ? 1 : 0);
    gl.uniform1f(this.u.uFade, Math.max(0, Math.min(1, options.fade ?? 1)));
    // 颗粒图案按 12fps 量化，60fps 逐帧重算会让人以为画面在闪
    gl.uniform1f(this.u.uTime, Math.floor(options.time * 12) / 12);
    gl.uniform1f(this.u.uGrain, options.grain ?? 0);
    gl.uniform1f(this.u.uVignette, 0.28);
    gl.uniform1f(this.u.uTintAmt, options.tintAmount);
    gl.uniform1i(this.u.uTransition, previous ? TRANSITION_ID[options.transition] : 0);
    const cur = cameraFor(options.cameraMove, options.cameraProgress);
    const scale = options.cameraScale ?? 1;
    gl.uniform3fv(this.u.uCamCur, [cur[0] * scale, cur[1], cur[2]]);
    gl.uniform3fv(this.u.uCamPrev, options.previousCamera ?? [1, 0, 0]);
    gl.uniform3fv(this.u.uTint, options.tint);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  destroy() {
    this.textures.forEach((texture) => this.gl.deleteTexture(texture));
    this.gl.deleteProgram(this.program);
  }
}
