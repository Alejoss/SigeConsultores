import { TRPCError } from "@trpc/server";
import { inflateSync } from "node:zlib";
import type { InteractiveLessonContent } from "@shared/interactiveCourses";

export const INTERACTIVE_ASSET_MAX_BYTES = 150 * 1024;
export const BUNDLED_INTERACTIVE_ASSETS: Readonly<Record<string, string>> = Object.freeze({ "bodega.svg": "/course-assets/bodega.svg" });
export const INTERACTIVE_ASSET_NAME = /^[a-z0-9][a-z0-9_-]{0,89}\.(?:svg|png)$/;
function invalid(message: string): never { throw new TRPCError({ code: "BAD_REQUEST", message }); }

/** These are the only resources in the declarative scene format. No author URL is fetched. */
export function interactiveAssetNames(content: InteractiveLessonContent): string[] {
  const names = new Set<string>();
  for (const screen of content.pantallas) for (const component of screen.componentes) {
    if (component.tipo !== "escena_interactiva") continue;
    if (!component.imagen.startsWith("asset:")) invalid("La imagen debe referir un recurso asset:nombre.svg/png.");
    const name = component.imagen.slice(6);
    if (!INTERACTIVE_ASSET_NAME.test(name)) invalid("Nombre de recurso no válido.");
    names.add(name);
  }
  return Array.from(names);
}

const tags = new Set(["svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text", "tspan", "title", "desc"]);
const numeric = new Set(["x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "width", "height", "stroke-width", "font-size", "opacity", "fill-opacity", "stroke-opacity", "dx", "dy"]);
const attrs = new Set([...Array.from(numeric), "viewBox", "d", "points", "fill", "stroke", "stroke-linecap", "stroke-linejoin", "fill-rule", "text-anchor", "font-family", "font-weight", "transform", "xmlns", "role", "aria-label"]);
const number = "[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?";
const numbers = new RegExp(`^${number}(?:[ ,]+${number})*$`);
function escape(value: string) { return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
function decode(value: string): string {
  if (/&(?!(?:amp|lt|gt|quot|apos);)/.test(value)) invalid("SVG: entidades no admitidas.");
  return value.replace(/&(amp|lt|gt|quot|apos);/g, (_, entity: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[entity]!);
}
function attributeValid(name: string, value: string): boolean {
  if (value.length > 50000 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)) return false;
  if (numeric.has(name)) return new RegExp(`^${number}%?$`).test(value);
  if (name === "xmlns") return value === "http://www.w3.org/2000/svg";
  if (name === "viewBox") return numbers.test(value) && value.trim().split(/[ ,]+/).length === 4;
  if (name === "d") return /^[MmZzLlHhVvCcSsQqTtAa0-9., eE+\-]+$/.test(value);
  if (name === "points") return numbers.test(value);
  if (name === "fill" || name === "stroke") return /^(?:none|currentColor|transparent|#[a-fA-F0-9]{3,8}|[a-zA-Z]{1,24}|rgba?\([\d., %]+\))$/.test(value);
  if (name === "transform") return /^(?:(?:translate|scale|rotate|matrix|skewX|skewY)\([-+\d.eE, ]+\)\s*)+$/.test(value);
  if (name === "stroke-linecap") return /^(butt|round|square)$/.test(value);
  if (name === "stroke-linejoin") return /^(miter|round|bevel)$/.test(value);
  if (name === "fill-rule") return /^(nonzero|evenodd)$/.test(value);
  if (name === "text-anchor") return /^(start|middle|end)$/.test(value);
  if (name === "font-weight") return /^(normal|bold|[1-9]00)$/.test(value);
  if (name === "font-family") return /^[a-zA-Z ,\-]{1,100}$/.test(value);
  if (name === "role") return value === "img";
  return name === "aria-label" && !/[<>]/.test(value);
}

/** Parse a deliberately tiny XML language and reserialize it; never return source markup unexamined. */
export function sanitizeInteractiveSvg(buffer: Buffer): Buffer {
  let source = buffer.toString("utf8").replace(/^\uFEFF/, "").trim();
  if (!Buffer.from(buffer.toString("utf8")).equals(buffer) || /<!|<\?|\x00/.test(source)) invalid("SVG: declaraciones, entidades y comentarios no admitidos.");
  const stack: string[] = [];
  const output: string[] = [];
  let offset = 0, roots = 0;
  const token = /<([^<>]+)>|([^<>]+)/g;
  while (offset < source.length) {
    token.lastIndex = offset;
    const match = token.exec(source);
    if (!match || match.index !== offset) invalid("SVG mal formado.");
    offset = token.lastIndex;
    if (match[2] !== undefined) {
      const text = decode(match[2]);
      if (!stack.length && text.trim()) invalid("SVG: texto fuera de la raíz.");
      if (text.trim() && !["text", "tspan", "title", "desc"].includes(stack[stack.length - 1])) invalid("SVG: texto fuera de un elemento de texto.");
      output.push(escape(text)); continue;
    }
    const raw = match[1];
    if (raw.startsWith("/")) {
      const closing = /^\/([a-zA-Z]+)\s*$/.exec(raw);
      if (!closing || stack.pop() !== closing[1]) invalid("SVG: cierre no válido.");
      output.push(`</${closing[1]}>`); continue;
    }
    const opening = /^([a-zA-Z]+)([\s\S]*?)\s*(\/?)$/.exec(raw);
    if (!opening || !tags.has(opening[1])) invalid("SVG: elemento no admitido.");
    const tag = opening[1];
    if (!stack.length && (tag !== "svg" || roots++ !== 0)) invalid("SVG: se requiere una sola raíz svg.");
    if (stack.length && tag === "svg") invalid("SVG anidado no admitido.");
    const attributes: string[] = [];
    const seen = new Set<string>();
    let rest = opening[2];
    while (rest.trim()) {
      const attr = /^\s+([a-zA-Z][a-zA-Z-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(rest);
      if (!attr || !attrs.has(attr[1]) || seen.has(attr[1])) invalid("SVG: atributo no admitido.");
      const value = decode(attr[2] ?? attr[3]);
      if (!attributeValid(attr[1], value)) invalid(`SVG: valor de ${attr[1]} no admitido.`);
      seen.add(attr[1]); attributes.push(`${attr[1]}="${escape(value)}"`); rest = rest.slice(attr[0].length);
    }
    if (tag === "svg" && !seen.has("xmlns")) attributes.push('xmlns="http://www.w3.org/2000/svg"');
    output.push(`<${tag}${attributes.length ? " " + attributes.join(" ") : ""}${opening[3] ? "/" : ""}>`);
    if (!opening[3]) stack.push(tag);
    if (stack.length > 40) invalid("SVG demasiado profundo.");
  }
  if (stack.length || roots !== 1) invalid("SVG incompleto.");
  return Buffer.from(output.join(""));
}

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of Array.from(buffer)) { crc ^= byte; for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
  return (crc ^ 0xffffffff) >>> 0;
}
function validatePng(buffer: Buffer) {
  if (!buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) invalid("PNG no válido.");
  let offset = 8, header = false, ended = false;
  const data: Buffer[] = [];
  while (offset + 12 <= buffer.length) {
    const size = buffer.readUInt32BE(offset), end = offset + 12 + size;
    if (end > buffer.length) invalid("PNG truncado.");
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    if (crc32(buffer.subarray(offset + 4, end - 4)) !== buffer.readUInt32BE(end - 4)) invalid("PNG: CRC no válido.");
    if (!header && (type !== "IHDR" || size !== 13)) invalid("PNG: cabecera no válida.");
    if (type === "IHDR") {
      if (header) invalid("PNG: cabecera duplicada.");
      const width = buffer.readUInt32BE(offset + 8), height = buffer.readUInt32BE(offset + 12);
      if (!width || !height || width > 4096 || height > 4096 || width * height > 8_000_000) invalid("PNG: dimensiones no admitidas.");
      header = true;
    } else if (type === "IDAT") data.push(buffer.subarray(offset + 8, end - 4));
    else if (type === "IEND") { if (size || end !== buffer.length) invalid("PNG: datos tras el cierre."); ended = true; offset = end; break; }
    else if (!["PLTE", "tRNS", "sRGB", "gAMA", "cHRM", "pHYs", "sBIT", "bKGD"].includes(type)) invalid("PNG: extensión no admitida.");
    offset = end;
  }
  if (!ended || offset !== buffer.length || !data.length) invalid("PNG incompleto.");
  try { inflateSync(Buffer.concat(data), { maxOutputLength: 64 * 1024 * 1024 }); } catch { invalid("PNG: imagen comprimida no válida."); }
}

export function sanitizeInteractiveAsset(input: { name: string; contentBase64: string; contentType: string }): Buffer {
  if (!INTERACTIVE_ASSET_NAME.test(input.name)) invalid("Usa un nombre simple en minúsculas terminado en .svg o .png.");
  if (!input.contentBase64 || input.contentBase64.length > Math.ceil(INTERACTIVE_ASSET_MAX_BYTES / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input.contentBase64)) invalid("Carga base64 no válida o demasiado grande.");
  const buffer = Buffer.from(input.contentBase64, "base64");
  if (!buffer.length || buffer.length > INTERACTIVE_ASSET_MAX_BYTES) invalid("Cada recurso admite como máximo 150 KB.");
  const svg = input.name.endsWith(".svg");
  if (input.contentType !== (svg ? "image/svg+xml" : "image/png")) invalid("El tipo del recurso no coincide con su extensión.");
  const sanitized = svg ? sanitizeInteractiveSvg(buffer) : (validatePng(buffer), buffer);
  if (sanitized.length > INTERACTIVE_ASSET_MAX_BYTES) invalid("El recurso saneado supera 150 KB.");
  return sanitized;
}
