import { AppError } from "../../lib/errors.js";

/**
 * A small, deliberately strict XML reader for supplier feeds. Supplier XML is untrusted input, so instead of a
 * general parser it refuses the features that XML attacks rely on:
 *   - any DOCTYPE or ENTITY declaration (this blocks XXE file/URL reads and "billion laughs" expansion): the document
 *     is rejected outright, nothing is ever defined or fetched;
 *   - only the five built-in entities and numeric character references are decoded, anything else stays as plain text;
 *   - limits on total size, nesting depth and element count, so a hostile file cannot exhaust memory or the stack.
 * It reads elements, attributes, text and CDATA. Namespaces are not interpreted (a prefix is just part of the name).
 */
export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_DEPTH = 40;
const MAX_ELEMENTS = 600_000;
const MAX_ATTRS = 30;
const NAME = /^[A-Za-z_][A-Za-z0-9_.:-]*$/;

const bad = (message: string): AppError => new AppError(400, "XML_INVALID", message);

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|amp|lt|gt|quot|apos);/g, (m, e: string) => {
    if (e === "amp") return "&";
    if (e === "lt") return "<";
    if (e === "gt") return ">";
    if (e === "quot") return '"';
    if (e === "apos") return "'";
    const code = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    if (!Number.isFinite(code) || code < 9 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) || (code < 32 && code !== 9 && code !== 10 && code !== 13)) return "";
    return String.fromCodePoint(code);
  });
}

function parseAttrs(src: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gy;
  let i = 0;
  let count = 0;
  const s = src.trim();
  while (i < s.length) {
    re.lastIndex = i;
    const m = re.exec(s);
    if (!m) throw bad("Malformed attribute in the XML");
    if (++count > MAX_ATTRS) throw bad("Too many attributes on one element");
    out[m[1]!] = decodeEntities(m[2] ?? m[3] ?? "");
    i = re.lastIndex;
    while (i < s.length && /\s/.test(s[i]!)) i += 1;
  }
  return out;
}

export function parseXml(input: string): XmlNode {
  if (Buffer.byteLength(input, "utf8") > MAX_BYTES) throw new AppError(413, "XML_TOO_LARGE", "The XML file is too large");
  const s = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  if (/<!DOCTYPE/i.test(s) || /<!ENTITY/i.test(s)) throw bad("XML with a DOCTYPE or ENTITY declaration is refused");
  const root: XmlNode = { name: "#document", attrs: {}, children: [], text: "" };
  const stack: XmlNode[] = [root];
  let i = 0;
  let elements = 0;
  while (i < s.length) {
    const lt = s.indexOf("<", i);
    const top = stack[stack.length - 1]!;
    if (lt === -1) {
      top.text += decodeEntities(s.slice(i));
      break;
    }
    if (lt > i) top.text += decodeEntities(s.slice(i, lt));
    if (s.startsWith("<!--", lt)) {
      const end = s.indexOf("-->", lt + 4);
      if (end === -1) throw bad("Unterminated comment");
      i = end + 3;
    } else if (s.startsWith("<![CDATA[", lt)) {
      const end = s.indexOf("]]>", lt + 9);
      if (end === -1) throw bad("Unterminated CDATA section");
      top.text += s.slice(lt + 9, end);
      i = end + 3;
    } else if (s.startsWith("<?", lt)) {
      const end = s.indexOf("?>", lt + 2);
      if (end === -1) throw bad("Unterminated processing instruction");
      i = end + 2;
    } else if (s.startsWith("<!", lt)) {
      throw bad("Unsupported XML declaration");
    } else if (s.startsWith("</", lt)) {
      const end = s.indexOf(">", lt);
      if (end === -1) throw bad("Unterminated closing tag");
      const name = s.slice(lt + 2, end).trim();
      if (stack.length < 2 || top.name !== name) throw bad(`Unexpected closing tag </${name.slice(0, 40)}>`);
      stack.pop();
      i = end + 1;
    } else {
      // an opening tag: find its end, ignoring ">" inside quoted attribute values
      let j = lt + 1;
      let quote = "";
      while (j < s.length) {
        const c = s[j]!;
        if (quote) { if (c === quote) quote = ""; } else if (c === '"' || c === "'") quote = c; else if (c === ">") break;
        j += 1;
      }
      if (j >= s.length) throw bad("Unterminated tag");
      let body = s.slice(lt + 1, j);
      const selfClosing = body.endsWith("/");
      if (selfClosing) body = body.slice(0, -1);
      const sp = body.search(/\s/);
      const name = (sp === -1 ? body : body.slice(0, sp)).trim();
      if (!NAME.test(name)) throw bad("Invalid element name");
      if (++elements > MAX_ELEMENTS) throw new AppError(413, "XML_TOO_LARGE", "The XML file has too many elements");
      const node: XmlNode = { name, attrs: sp === -1 ? {} : parseAttrs(body.slice(sp)), children: [], text: "" };
      top.children.push(node);
      if (!selfClosing) {
        if (stack.length > MAX_DEPTH) throw bad("The XML is nested too deeply");
        stack.push(node);
      }
      i = j + 1;
    }
  }
  if (stack.length !== 1) throw bad("The XML ended before every tag was closed");
  const doc = root.children;
  if (doc.length !== 1) throw bad("An XML document needs exactly one root element");
  return doc[0]!;
}

export const textOf = (n: XmlNode | undefined): string | undefined => {
  const t = n?.text.trim();
  return t ? t : undefined;
};
export const child = (n: XmlNode, name: string): XmlNode | undefined => n.children.find((c) => c.name === name);
export const childrenNamed = (n: XmlNode, name: string): XmlNode[] => n.children.filter((c) => c.name === name);
