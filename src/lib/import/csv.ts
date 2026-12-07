/**
 * CSV reading for statement import (M07-F02). Pure, no dependencies.
 * Handles quoted fields ("" escapes, embedded newlines and delimiters), CRLF/LF,
 * a UTF-8 BOM, and auto-detects the delimiter (, ; tab |) from the first lines
 * unless one is given. Values are returned as text; nothing is evaluated.
 */
export type Delimiter = "," | ";" | "\t" | "|";

export function detectDelimiter(text: string): Delimiter {
  const sample = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 10);
  let best: Delimiter = ",";
  let bestScore = -1;
  for (const d of [",", ";", "\t", "|"] as Delimiter[]) {
    const counts = sample.map((l) => splitLine(l, d).length);
    if (!counts.length || counts[0] < 2) continue;
    const consistent = counts.filter((c) => c === counts[0]).length;
    const score = consistent * 100 + counts[0];
    if (score > bestScore) {
      bestScore = score;
      best = d;
    }
  }
  return best;
}

function splitLine(line: string, d: string) {
  return parseCsv(line, d as Delimiter)[0] ?? [];
}

export function parseCsv(input: string, delimiter?: Delimiter): string[][] {
  const text = input.replace(/^﻿/, "");
  const d = delimiter ?? detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"' && field === "") quoted = true;
    else if (c === d) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.map((r) => r.map((x) => x.trim())).filter((r) => r.some((x) => x !== ""));
}

/** Decodes bytes as UTF-8, or Windows-1256 (Arabic) when asked or when UTF-8 is clearly invalid. */
export function decodeText(bytes: Uint8Array, encoding: "auto" | "utf-8" | "windows-1256" = "auto"): { text: string; encoding: "utf-8" | "windows-1256" } {
  if (encoding !== "windows-1256") {
    try {
      return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "utf-8" };
    } catch {
      if (encoding === "utf-8") throw new Error("The file is not valid UTF-8");
    }
  }
  return { text: new TextDecoder("windows-1256").decode(bytes), encoding: "windows-1256" };
}
