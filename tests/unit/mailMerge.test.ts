import { describe, expect, it } from "vitest";
import { PDFDocument, PDFCheckBox, PDFDropdown, PDFRadioGroup, PDFTextField } from "@cantoo/pdf-lib";
import { classifyChoice, fillRow, matchFields, normalizeHeader, outputNameFor, parseCsv } from "@/lib/mailMerge";

describe("parseCsv", () => {
  it("parses plain rows and strips the BOM", () => {
    const table = parseCsv("\uFEFFName,City\nAda,London\nGrace,NYC\n");
    expect(table.headers).toEqual(["Name", "City"]);
    expect(table.rows).toEqual([
      ["Ada", "London"],
      ["Grace", "NYC"],
    ]);
    expect(table.problems).toEqual([]);
  });

  it("handles quoted cells, escaped quotes and embedded commas/newlines", () => {
    const table = parseCsv('Name,Note\nSmith,"said ""hi"", twice"\nAda,"line1\nline2"\n');
    expect(table.rows[0][1]).toBe('said "hi", twice');
    expect(table.rows[1][1]).toBe("line1\nline2");
  });

  it("handles CRLF and a missing trailing newline", () => {
    const table = parseCsv("A,B\r\n1,2\r\n3,4");
    expect(table.rows).toEqual([
      ["1", "2"],
      ["3", "4"],
    ]);
  });

  it("flags ragged rows and normalises their width", () => {
    const table = parseCsv("A,B,C\n1,2\n3,4,5,6\n");
    expect(table.problems).toContain("inconsistent-column-count");
    expect(table.rows[0]).toEqual(["1", "2", ""]);
    expect(table.rows[1]).toEqual(["3", "4", "5"]);
  });

  it("flags an unterminated quote", () => {
    const table = parseCsv('A\n"open\n');
    expect(table.problems).toContain("unterminated-quote");
  });

  it("skips fully empty rows", () => {
    const table = parseCsv("A,B\n1,2\n\n\n3,4\n\n");
    expect(table.rows).toHaveLength(2);
    expect(table.skippedEmptyRows).toBeGreaterThan(0);
  });
});

describe("matchFields", () => {
  it("matches exact, normalized, and leaves the rest unmapped", () => {
    const matches = matchFields(["Full Name", "email", "Date of Birth"], ["full name", "email", "dob"]);
    expect(matches[0]).toMatchObject({ field: "Full Name", header: "full name", via: "normalized" });
    expect(matches[1]).toMatchObject({ field: "email", header: "email", via: "exact" });
    expect(matches[2]).toMatchObject({ field: "Date of Birth", header: null, via: "none" });
  });

  it("normalizes punctuation and case", () => {
    expect(normalizeHeader("Ship-to Address")).toBe("shiptoaddress");
    const matches = matchFields(["ShipToAddress"], ["ship-to  address"]);
    expect(matches[0].header).toBe("ship-to  address");
  });

  it("never claims one header for two fields", () => {
    const matches = matchFields(["Name", "name"], ["Name"]);
    expect(matches[0].header).toBe("Name");
    expect(matches[1].header).toBeNull();
  });
});

describe("classifyChoice", () => {
  it("reads the common true/false spellings", () => {
    expect(classifyChoice("yes")).toBe("on");
    expect(classifyChoice("X")).toBe("on");
    expect(classifyChoice("TRUE")).toBe("on");
    expect(classifyChoice("")).toBe("off");
    expect(classifyChoice("no")).toBe("off");
    expect(classifyChoice("maybe")).toBe("leave");
  });
});

describe("fillRow", () => {
  async function makeForm() {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 300]);
    const form = doc.getForm();
    form.createTextField("Name");
    form.createTextField("City");
    form.createCheckBox("Subscribe").addToPage(page);
    form.createDropdown("Colour").addOptions(["Red", "Green", "Blue"]);
    const sizes = form.createRadioGroup("Size");
    sizes.addOptionToPage("S", page);
    sizes.addOptionToPage("M", page);
    return doc;
  }

  it("fills text, checkbox, dropdown and radio fields from a row", async () => {
    const doc = await makeForm();
    const outcome = await fillRow(doc, {
      Name: "Ada Lovelace",
      City: "London",
      Subscribe: "yes",
      Colour: "blue",
      Size: "M",
    });
    expect(outcome.warnings).toEqual([]);
    const form = doc.getForm();
    expect(form.getTextField("Name").getText()).toBe("Ada Lovelace");
    expect(form.getCheckBox("Subscribe").isChecked()).toBe(true);
    expect(form.getDropdown("Colour").getSelected()[0]).toBe("Blue");
    expect(form.getRadioGroup("Size").getSelected()).toBe("M");
    expect(outcome.filled).toHaveLength(5);
  });

  it("leaves unmatched columns alone and reports nothing", async () => {
    const doc = await makeForm();
    const outcome = await fillRow(doc, { Name: "Grace" });
    expect(outcome.warnings).toEqual([]);
    expect(doc.getForm().getTextField("City").getText()).toBeUndefined();
  });

  it("warns instead of throwing on invalid dropdown options", async () => {
    const doc = await makeForm();
    const outcome = await fillRow(doc, { Colour: "Purple" });
    expect(outcome.filled).not.toContain("Colour");
    expect(outcome.warnings.some((w) => w.startsWith("Colour:"))).toBe(true);
  });

  it("reports empty cells in strict mode only", async () => {
    const doc = await makeForm();
    const relaxed = await fillRow(doc, { Name: "" });
    expect(relaxed.warnings).toEqual([]);
    const strict = await fillRow(await makeForm(), { Name: "" }, { strict: true });
    expect(strict.warnings.some((w) => w.includes("Name"))).toBe(true);
  });

  it("flattens the form when asked", async () => {
    const doc = await makeForm();
    await fillRow(doc, { Name: "Ada" }, { flatten: true });
    expect(doc.getForm().getFields().filter((f) => f instanceof PDFTextField || f instanceof PDFCheckBox || f instanceof PDFDropdown || f instanceof PDFRadioGroup)).toHaveLength(0);
  });
});

describe("outputNameFor", () => {
  it("uses the name column and sanitises it", () => {
    expect(outputNameFor({ Title: "Invoice #42" }, 0, { nameColumn: "Title", base: "form" })).toBe("Invoice #42.pdf");
    expect(outputNameFor({ Title: "a/b:c?" }, 0, { nameColumn: "Title", base: "form" })).toBe("a_b_c_.pdf");
  });

  it("falls back to numbered names", () => {
    expect(outputNameFor({ Title: "" }, 2, { nameColumn: "Title", base: "form" })).toBe("form-003.pdf");
    expect(outputNameFor({}, 0, { base: "form" })).toBe("form-001.pdf");
  });
});
