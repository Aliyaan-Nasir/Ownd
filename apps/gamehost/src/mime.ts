/** Content types for files HTML5 game engines ship (Unity, Godot, Emscripten, Phaser, Construct, PICO-8, RPG Maker). */
const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  cjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  map: "application/json; charset=utf-8",
  webmanifest: "application/manifest+json; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  md: "text/plain; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  tmx: "application/xml; charset=utf-8",
  tsx: "application/xml; charset=utf-8",
  atlas: "text/plain; charset=utf-8",
  fnt: "text/plain; charset=utf-8",
  glsl: "text/plain; charset=utf-8",
  wasm: "application/wasm",
  data: "application/octet-stream",
  mem: "application/octet-stream",
  unityweb: "application/octet-stream",
  bundle: "application/octet-stream",
  pck: "application/octet-stream",
  bin: "application/octet-stream",
  dat: "application/octet-stream",
  zip: "application/zip",
  png: "image/png",
  apng: "image/apng",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  bmp: "image/bmp",
  ktx: "image/ktx",
  ktx2: "image/ktx2",
  basis: "application/octet-stream",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  aac: "audio/aac",
  flac: "audio/flac",
  weba: "audio/webm",
  mid: "audio/midi",
  midi: "audio/midi",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  ogv: "video/ogg",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  eot: "application/vnd.ms-fontobject",
  glb: "model/gltf-binary",
  gltf: "model/gltf+json",
  obj: "model/obj",
};

const FALLBACK = "application/octet-stream";

function extension(name: string): string {
  const slash = name.lastIndexOf("/");
  const dot = name.lastIndexOf(".");
  return dot > slash + 1 ? name.slice(dot + 1).toLowerCase() : "";
}

export interface FileType {
  contentType: string;
  /** Set for precompressed files (`game.wasm.br`): the bytes on disk are this content coding of the inner file. */
  encoding?: "br" | "gzip";
}

/**
 * The content type for a file name. Precompressed Unity-style files (`x.js.br`, `x.wasm.gz`, `x.svgz`)
 * get the inner file's type plus their content coding; other `.gz` and `.br` files are opaque downloads.
 * So are compressed pages (`index.html.gz`): uploads refuse them, and older builds must never render one,
 * because it would run without the shim, which is injected into plain pages only.
 */
export function fileType(name: string): FileType {
  const ext = extension(name);
  if (ext === "br" || ext === "gz") {
    const inner = TYPES[extension(name.slice(0, -(ext.length + 1)))];
    if (inner && !inner.startsWith("text/html")) return { contentType: inner, encoding: ext === "br" ? "br" : "gzip" };
    return { contentType: ext === "gz" ? "application/gzip" : FALLBACK };
  }
  if (ext === "svgz") return { contentType: TYPES.svg ?? FALLBACK, encoding: "gzip" };
  return { contentType: TYPES[ext] ?? FALLBACK };
}
