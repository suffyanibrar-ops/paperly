import { describe, expect, it } from "vitest";
import {
  columnAwareLines,
  detectColumnBands,
  linesToParagraphs,
  type ExtractedLine,
  type ExtractedPage,
  type LineItem,
  type TextSegment,
} from "@/lib/extract";
import { parseLocaleNumber, parseNumericCell, typeTableColumns } from "@/lib/tables";

/* ------------------------------------------------------------------ *
 * Fixtures
 * ------------------------------------------------------------------ */

function item(str: string, x: number, fontSize = 10): LineItem {
  return { str, x, width: str.length * fontSize * 0.5, fontSize, fontName: "g_f1" };
}

function line(y: number, segments: { text: string; x: number }[], fontSize = 10): ExtractedLine {
  const parts: TextSegment[] = segments.map((part) => {
    const items = [item(part.text, part.x, fontSize)];
    return { text: part.text, x: part.x, width: items[0].width, items };
  });
  const first = parts[0];
  const last = parts[parts.length - 1];
  return {
    text: parts.map((part) => part.text).join(" "),
    x: first.x,
    y,
    width: last.x + last.width - first.x,
    height: fontSize,
    fontSize,
    fontName: "g_f1",
    items: parts.flatMap((part) => part.items),
    segments: parts,
  };
}

function page(lines: ExtractedLine[], width = 595, height = 842): ExtractedPage {
  return { page: 1, width, height, lines, text: lines.map((entry) => entry.text).join("\n") };
}

/* ------------------------------------------------------------------ *
 * detectColumnBands / columnAwareLines
 * ------------------------------------------------------------------ */

describe("detectColumnBands", () => {
  it("returns no bands for single-column prose", () => {
    const single = [
      line(700, [{ text: "Report title spanning the page", x: 60 }]),
      line(680, [{ text: "A long paragraph line with many words on it", x: 60 }]),
      line(660, [{ text: "The continuation of the same paragraph here", x: 60 }]),
      line(640, [{ text: "And a final line to finish the paragraph", x: 60 }]),
    ];
    expect(detectColumnBands(page(single))).toEqual([]);
  });

  it("finds two column bands on a two-column page", () => {
    // A two-column page: most rows have left + right segments.
    const rows: ExtractedLine[] = [];
    for (let index = 0; index < 8; index++) {
      const y = 700 - index * 20;
      rows.push(line(y, [{ text: `Left column line ${index} words here`, x: 60 }, { text: `Right column line ${index} words`, x: 320 }]));
    }
    const spread = page([line(740, [{ text: "Article title", x: 60 }]), ...rows, line(20, [{ text: "Page 1 footer", x: 60 }])]);
    expect(detectColumnBands(spread)).toEqual([60, 320]);
  });

  it("ignores pages where only a small table is multi-segment", () => {
    const lines = [
      line(700, [{ text: "Prose paragraph line one continues", x: 60 }]),
      line(680, [{ text: "More prose that keeps flowing on", x: 60 }]),
      line(660, [{ text: "Even more prose text right here", x: 60 }]),
      line(640, [{ text: "A fourth prose line of the page", x: 60 }]),
      line(620, [{ text: "A fifth prose line of the page", x: 60 }]),
      line(560, [{ text: "Name", x: 60 }, { text: "Value", x: 300 }]),
      line(540, [{ text: "Alpha", x: 60 }, { text: "12", x: 300 }]),
    ];
    expect(detectColumnBands(page(lines))).toEqual([]);
  });
});

describe("columnAwareLines", () => {
  it("keeps single-column pages untouched", () => {
    const lines = [
      line(700, [{ text: "First paragraph line", x: 60 }]),
      line(680, [{ text: "Second paragraph line", x: 60 }]),
    ];
    const spread = page(lines);
    expect(columnAwareLines(spread)).toEqual(lines);
  });

  it("reads a two-column page column by column, titles first", () => {
    const rows: ExtractedLine[] = [];
    for (let index = 0; index < 6; index++) {
      const y = 700 - index * 20;
      rows.push(line(y, [{ text: `L${index}`, x: 60 }, { text: `R${index}`, x: 320 }]));
    }
    const title = line(760, [{ text: "Big title that stretches across the entire width of the page", x: 60 }]);
    const footer = line(20, [{ text: "footer", x: 60 }]);
    const ordered = columnAwareLines(page([footer, title, ...rows]));
    const texts = ordered.map((entry) => entry.text);
    expect(texts[0]).toBe("Big title that stretches across the entire width of the page");
    expect(texts.slice(1, 7).every((entry) => entry.startsWith("L"))).toBe(true);
    expect(texts.slice(7, 13).every((entry) => entry.startsWith("R"))).toBe(true);
    expect(texts[13]).toBe("footer");
  });

  it("orders each column top to bottom", () => {
    const rows: ExtractedLine[] = [];
    for (let index = 0; index < 5; index++) {
      const y = 700 - index * 20;
      rows.push(line(y, [{ text: `left-${index}`, x: 60 }, { text: `right-${index}`, x: 320 }]));
    }
    const ordered = columnAwareLines(page(rows));
    expect(ordered.map((entry) => entry.text).join(" ")).toBe(
      "left-0 left-1 left-2 left-3 left-4 right-0 right-1 right-2 right-3 right-4",
    );
  });
});

describe("linesToParagraphs", () => {
  it("keeps hanging-indent continuations in one paragraph", () => {
    const lines = [
      line(700, [{ text: "• First bullet point that wraps", x: 60 }]),
      line(690, [{ text: "around onto the next line", x: 72 }]),
      line(670, [{ text: "• Second bullet point", x: 60 }]),
    ];
    const paragraphs = linesToParagraphs(lines);
    expect(paragraphs).toEqual(["• First bullet point that wraps around onto the next line", "• Second bullet point"]);
  });

  it("still splits on a genuinely large indent", () => {
    const lines = [
      line(700, [{ text: "Regular body text of a paragraph", x: 60 }]),
      line(680, [{ text: "An intentionally indented block quote", x: 110 }]),
    ];
    expect(linesToParagraphs(lines)).toHaveLength(2);
  });
});

/* ------------------------------------------------------------------ *
 * Numeric cells
 * ------------------------------------------------------------------ */

describe("parseLocaleNumber", () => {
  it("parses US grouping and plain decimals", () => {
    expect(parseLocaleNumber("1,234")).toBe(1234);
    expect(parseLocaleNumber("1,234,567.89")).toBe(1234567.89);
    expect(parseLocaleNumber("-3.14")).toBe(-3.14);
    expect(parseLocaleNumber("12")).toBe(12);
  });

  it("parses European grouping", () => {
    expect(parseLocaleNumber("1.234,56")).toBe(1234.56);
    expect(parseLocaleNumber("1.234")).toBe(1234);
  });

  it("rejects ambiguous or non-numeric values", () => {
    expect(parseLocaleNumber("12,34")).toBeNull();
    expect(parseLocaleNumber("abc")).toBeNull();
    expect(parseLocaleNumber("")).toBeNull();
    expect(parseLocaleNumber("12.3.4")).toBeNull();
  });
});

describe("parseNumericCell", () => {
  it("keeps ambiguous and textual values as text", () => {
    expect(parseNumericCell("12,34")).toBe("12,34");
    expect(parseNumericCell("Invoice 7")).toBe("Invoice 7");
    expect(parseNumericCell("")).toBe("");
  });

  it("strips currency symbols and percent signs", () => {
    expect(parseNumericCell("$1,250")).toBe(1250);
    expect(parseNumericCell("€1.250,50")).toBe(1250.5);
    expect(parseNumericCell("-£500")).toBe(-500);
    expect(parseNumericCell("12%")).toBe(0.12);
    expect(parseNumericCell("₹2,500")).toBe(2500);
  });
});

describe("typeTableColumns", () => {
  it("types consistently numeric columns only, honouring the header row", () => {
    const typed = typeTableColumns(
      [
        ["Item", "Qty", "Note"],
        ["Widget", "12", "12,34"],
        ["Gadget", "1,250", "text"],
        ["Gizmo", "3.5", ""],
      ],
      { skipHeaderRow: true },
    );
    expect(typed[0][1]).toBe("Qty");
    expect(typed[1][1]).toBe(12);
    expect(typed[2][1]).toBe(1250);
    expect(typed[3][1]).toBe(3.5);
    expect(typed[1][2]).toBe("12,34");
    expect(typed[0][0]).toBe("Item");
  });

  it("leaves an all-text grid untouched", () => {
    const rows = [
      ["a", "b"],
      ["c", "d"],
    ];
    expect(typeTableColumns(rows)).toEqual(rows);
  });
});
