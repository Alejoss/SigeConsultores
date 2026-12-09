import { createElement as reactCreateElement, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

const ELEMENTS = new Set([
  "div", "section", "span", "p", "br", "strong", "b", "em", "i", "u", "s", "mark",
  "blockquote", "ul", "ol", "li", "dl", "dt", "dd", "h1", "h2", "h3", "h4", "h5", "h6",
  "details", "summary", "table", "caption", "thead", "tbody", "tfoot", "tr", "th", "td", "a", "img",
]);

const STYLE_NAMES: Record<string, keyof CSSProperties> = {
  color: "color", background: "background", backgroundColor: "backgroundColor",
  border: "border", borderTop: "borderTop", borderRight: "borderRight", borderBottom: "borderBottom", borderLeft: "borderLeft",
  borderColor: "borderColor", borderWidth: "borderWidth", borderStyle: "borderStyle", borderRadius: "borderRadius",
  margin: "margin", marginTop: "marginTop", marginRight: "marginRight", marginBottom: "marginBottom", marginLeft: "marginLeft",
  padding: "padding", paddingTop: "paddingTop", paddingRight: "paddingRight", paddingBottom: "paddingBottom", paddingLeft: "paddingLeft",
  gap: "gap", rowGap: "rowGap", columnGap: "columnGap", display: "display", flex: "flex", flexDirection: "flexDirection",
  flexWrap: "flexWrap", flexGrow: "flexGrow", flexShrink: "flexShrink", alignItems: "alignItems", alignContent: "alignContent",
  alignSelf: "alignSelf", justifyContent: "justifyContent", justifyItems: "justifyItems", grid: "grid", gridTemplateColumns: "gridTemplateColumns",
  gridTemplateRows: "gridTemplateRows", gridColumn: "gridColumn", gridRow: "gridRow", gridGap: "gridGap", font: "font", fontFamily: "fontFamily",
  fontSize: "fontSize", fontWeight: "fontWeight", fontStyle: "fontStyle", lineHeight: "lineHeight", letterSpacing: "letterSpacing",
  textAlign: "textAlign", textDecoration: "textDecoration", textTransform: "textTransform", whiteSpace: "whiteSpace", wordBreak: "wordBreak",
  overflow: "overflow", overflowX: "overflowX", overflowY: "overflowY", width: "width", maxWidth: "maxWidth", minWidth: "minWidth",
  height: "height", maxHeight: "maxHeight", verticalAlign: "verticalAlign",
};

function safeStyle(value: string, ownerDocument: Document): CSSProperties | undefined {
  const style = ownerDocument.createElement("span").style;
  style.cssText = value;
  const output: CSSProperties = {};
  for (let index = 0; index < style.length; index += 1) {
    const property = style.item(index);
    const reactName = STYLE_NAMES[property.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())];
    const cssValue = style.getPropertyValue(property).trim();
    if (reactName && cssValue && !/[;{}]|url\s*\(|expression\s*\(|javascript\s*:|behavior\s*:/i.test(cssValue)) {
      output[reactName] = cssValue as never;
    }
  }
  return Object.keys(output).length ? output : undefined;
}

function safeUrl(value: string, ownerDocument: Document, image = false): string | undefined {
  if(/[\u0000-\u0020\u007f]/.test(value)) return undefined;
  const URLConstructor = ownerDocument.defaultView?.URL;
  if (!URLConstructor) return undefined;
  try {
    const parsed = new URLConstructor(value, ownerDocument.baseURI || undefined);
    const protocol = parsed.protocol.toLowerCase();
    if (image ? protocol !== "https:" : !["http:", "https:", "mailto:", "tel:"].includes(protocol)) return undefined;
    return parsed.href;
  } catch { return undefined; }
}

function toReact(node: Node, ownerDocument: Document, key: string): ReactNode {
  if (node.nodeType === 3) return node.nodeValue;
  if (node.nodeType !== 1) return null;
  const element = node as Element;
  const tag = element.localName.toLowerCase();
  if (!ELEMENTS.has(tag)) return null;
  const children = Array.from(element.childNodes).map((child, index) => toReact(child, ownerDocument, `${key}-${index}`));
  const props: Record<string, unknown> = { key };
  const style = element.getAttribute("style");
  if (style) props.style = safeStyle(style, ownerDocument);
  if (tag === "a") {
    const href = element.getAttribute("href");
    const safe = href ? safeUrl(href, ownerDocument) : undefined;
    if (safe) { props.href = safe; props.target = "_blank"; props.rel = "noopener noreferrer"; }
  }
  if (tag === "img") {
    const src = element.getAttribute("src");
    const safe = src ? safeUrl(src, ownerDocument, true) : undefined;
    if (!safe) return null;
    props.src = safe; props.alt = element.getAttribute("alt") || ""; props.loading = "lazy";
  }
  return reactCreateElement(tag, props, ...children);
}

export default function CourseLessonHtml({ html }: { html: string }) {
  const [content, setContent] = useState<ReactNode>(null);
  const container = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const ownerDocument = container.current?.ownerDocument;
    if (!ownerDocument) { setContent(null); return; }
    const Parser = ownerDocument.defaultView?.DOMParser;
    if (!Parser) { setContent(null); return; }
    const parsed = new Parser().parseFromString(html, "text/html");
    setContent(Array.from(parsed.body.childNodes).map((node, index) => toReact(node, ownerDocument, String(index))));
  }, [html]);
  return <div ref={container} className="course-lesson-html break-words overflow-x-auto [&_a]:underline [&_img]:h-auto [&_img]:max-w-full [&_ol]:list-decimal [&_ol]:pl-6 [&_ul]:list-disc [&_ul]:pl-6 [&_table]:w-full [&_table]:border-collapse [&_th]:border [&_th]:p-2 [&_td]:border [&_td]:p-2 [&_details]:my-3 [&_summary]:cursor-pointer">{content}</div>;
}
