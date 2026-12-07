import { inflateRawSync } from "node:zlib";

/**
 * Minimal, read-only .xlsx reader for statement import (M07-F03). No dependencies.
 * Reads the ZIP central directory, inflates only the workbook, shared strings and
 * sheet XML parts, and returns cell TEXT. Formulas are never evaluated: a formula
 * cell yields its cached value when the file has one, otherwise the formula text
 * itself (as data). Macros (vbaProject.bin) are never opened.
 */
const MAX_ENTRY = 20 * 1024 * 1024;

function entries(buf: Buffer) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Not an .xlsx file");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, { method: number; size: number; offset: number; compressed: number }>();
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("Damaged .xlsx file");
    const method = buf.readUInt16LE(p + 10);
    const compressed = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extra = buf.readUInt16LE(p + 30);
    const comment = buf.readUInt16LE(p + 32);
    const offset = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    out.set(name, { method, size, offset, compressed });
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

function read(buf: Buffer, list: ReturnType<typeof entries>, name: string): string | null {
  const e = list.get(name);
  if (!e) return null;
  if (e.size > MAX_ENTRY) throw new Error("The spreadsheet is too large");
  const local = e.offset;
  if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error("Damaged .xlsx file");
  const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
  const data = buf.subarray(start, start + e.compressed);
  const raw = e.method === 0 ? data : e.method === 8 ? inflateRawSync(data, { maxOutputLength: MAX_ENTRY }) : null;
  if (!raw) throw new Error("Unsupported compression in .xlsx");
  return raw.toString("utf8");
}

const unescape = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, "&");
const textOf = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unescape(m[1])).join("");

function colIndex(ref: string) {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? "A";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** Excel serial date → YYYY-MM-DD (1900 system). */
export function excelDate(serial: number): string {
  const ms = Math.round((serial - 25569) * 86_400_000);
  return new Date(ms).toISOString().slice(0, 10);
}

export interface Sheet {
  name: string;
  rows: string[][];
}

export function readXlsx(data: Uint8Array): Sheet[] {
  const buf = Buffer.from(data);
  const list = entries(buf);
  const wb = read(buf, list, "xl/workbook.xml");
  if (!wb) throw new Error("Not an .xlsx workbook");
  const rels = read(buf, list, "xl/_rels/workbook.xml.rels") ?? "";
  const target = new Map([...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => [/Id="([^"]+)"/.exec(m[0])?.[1] ?? "", /Target="([^"]+)"/.exec(m[0])?.[1] ?? ""]));
  const sst = read(buf, list, "xl/sharedStrings.xml");
  const shared = sst ? [...sst.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1])) : [];
  const styles = read(buf, list, "xl/styles.xml") ?? "";
  // Date-formatted styles: built-in 14-22, 45-47 and custom formats containing d/m/y.
  const custom = new Map([...styles.matchAll(/<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)].map((m) => [Number(m[1]), m[2]]));
  const xfs = /<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] ?? "";
  const dateStyle = [...xfs.matchAll(/<xf\b[^>]*>/g)].map((m) => {
    const id = Number(/numFmtId="(\d+)"/.exec(m[0])?.[1] ?? 0);
    return (id >= 14 && id <= 22) || (id >= 45 && id <= 47) || /[dmy]/i.test((custom.get(id) ?? "").replace(/"[^"]*"|\[[^\]]*\]/g, ""));
  });
  const sheets: Sheet[] = [];
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    const name = unescape(/name="([^"]*)"/.exec(m[0])?.[1] ?? "Sheet");
    const rid = /r:id="([^"]+)"/.exec(m[0])?.[1] ?? "";
    const t = target.get(rid);
    if (!t) continue;
    const path = t.startsWith("/") ? t.slice(1) : `xl/${t.replace(/^\.\//, "")}`;
    const xml = read(buf, list, path);
    if (!xml) continue;
    const rows: string[][] = [];
    for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>|<row\b[^>]*\/>/g)) {
      const row: string[] = [];
      for (const c of (r[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1];
        const body = c[2] ?? "";
        const ref = /r="([A-Z]+\d+)"/.exec(attrs)?.[1];
        const idx = ref ? colIndex(ref) : row.length;
        const type = /t="([^"]+)"/.exec(attrs)?.[1];
        const s = Number(/s="(\d+)"/.exec(attrs)?.[1] ?? -1);
        const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        const f = /<f\b[^>]*>([\s\S]*?)<\/f>/.exec(body)?.[1];
        let val = "";
        if (type === "s" && v !== undefined) val = shared[Number(v)] ?? "";
        else if (type === "inlineStr") val = textOf(body);
        else if (v !== undefined) val = unescape(v);
        else if (f !== undefined) val = `=${unescape(f)}`; // no cached value: keep the formula as text, never run it
        if (val && type !== "s" && type !== "str" && type !== "inlineStr" && dateStyle[s] && /^\d+(\.\d+)?$/.test(val)) val = excelDate(Number(val));
        while (row.length < idx) row.push("");
        row[idx] = val.trim();
      }
      if (row.some((x) => x !== "")) rows.push(row);
    }
    sheets.push({ name, rows });
  }
  return sheets;
}
