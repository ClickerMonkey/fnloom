/**
 * The formula engine: IronCalc (`@ironcalc/nodejs`, MIT/Apache-2.0, a native addon; the system is hub-run, so it may
 * load one). Our JSON cell model is the source; each call builds an IronCalc model from it (sheets, named ranges,
 * cells as typed, formats, widths, frozen panes), evaluates it, and reads back what every cell shows and every cell's
 * error. XLSX goes through IronCalc too, which reads and writes files by path only: each conversion uses a folder of its
 * own under the machine's temp folder, removed after.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Model, type CellStyle } from '@ironcalc/nodejs';
import {
  a1, areaSize, areaText, cellsOf, colName, colNumber, isFormula, MAX_COL, MAX_ROW, parseCell, parseRange, type Area, type CellFormat, type CellInput,
  type SheetData, type Workbook,
} from '../../shared/sheet.ts';

/** IronCalc's cell type for an error value. */
const ERROR_TYPE = 16;
/** The most cells one format range may cover cell by cell (whole rows and columns are styled as rows and columns). */
export const MAX_STYLED_CELLS = 100_000;

/** What a cell holds after evaluating. */
export interface CellResult {
  readonly input: CellInput;
  readonly value: number | string | boolean | null;
  /** What it shows (its number format applied). */
  readonly text: string;
  /** Its error (`#DIV/0!`), when it shows one. */
  readonly error?: string;
}

/** A problem building the model (a name that doesn't read, a format range too big). */
export interface BuildProblem {
  readonly sheet?: string;
  readonly where?: string;
  readonly message: string;
}

/** A workbook evaluated: each sheet's cells by A1, and the workbook again with what each cell shows. */
export interface Evaluated {
  readonly book: Workbook;
  readonly sheets: ReadonlyArray<{ readonly name: string; readonly cells: ReadonlyMap<string, CellResult> }>;
  readonly problems: BuildProblem[];
}

/** An IronCalc model with every sheet, name, cell and format of a workbook. */
export function buildModel(book: Workbook, problems: BuildProblem[] = []): Model {
  const model = new Model('Workbook', 'en', 'UTC', 'en');
  book.sheets.forEach((sheet, index) => {
    if (index === 0) { model.renameSheet(0, sheet.name); } else { model.addSheet(sheet.name); }
  });
  for (const [name, ref] of Object.entries(book.names ?? {})) {
    try {
      model.newDefinedName(name, null, ref.startsWith('=') ? ref.slice(1) : ref);
    } catch (error) {
      problems.push({ where: name, message: `The named range ${name} (${ref}) can't be defined: ${messageOf(error)}.` });
    }
  }
  book.sheets.forEach((sheet, index) => {
    for (const { cell, input } of cellsOf(sheet)) {
      try {
        setInput(model, index, cell.row, cell.col, input);
      } catch (error) {
        problems.push({ sheet: sheet.name, where: `${sheet.name}!${a1(cell)}`, message: `${a1(cell)} can't be set: ${messageOf(error)}.` });
      }
    }
    applyLook(model, index, sheet, problems);
  });
  return model;
}

/** What went wrong, in words. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Put what was typed into a cell: numbers and true/false as they are, `'text` as text, the rest as a person types it. */
function setInput(model: Model, sheet: number, row: number, col: number, input: CellInput): void {
  if (typeof input === 'number') { model.updateCellWithNumber(sheet, row, col, input); return; }
  if (typeof input === 'boolean') { model.updateCellWithBool(sheet, row, col, input); return; }
  if (input.startsWith('\'')) { model.updateCellWithText(sheet, row, col, input.slice(1)); return; }
  model.setUserInput(sheet, row, col, input);
}

/** IronCalc's style with our format laid over it. */
function styled(base: CellStyle, format: CellFormat): CellStyle {
  const font = { ...base.font };
  if (format.bold !== undefined) { font.b = format.bold; }
  if (format.italic !== undefined) { font.i = format.italic; }
  if (format.underline !== undefined) { font.u = format.underline; }
  if (format.color !== undefined) { font.color = longHex(format.color); }
  const next: CellStyle = { ...base, font };
  if (format.fill !== undefined) { next.fill = { color: longHex(format.fill) }; }
  if (format.format !== undefined) { next.num_fmt = format.format; }
  if (format.align !== undefined || format.wrap !== undefined) {
    next.alignment = { horizontal: format.align ?? base.alignment?.horizontal ?? 'general', vertical: base.alignment?.vertical ?? 'bottom', wrap_text: format.wrap ?? base.alignment?.wrap_text ?? false };
  }
  return next;
}

/** #abc as #AABBCC. */
function longHex(colour: string): string {
  const hex = colour.slice(1);
  return `#${(hex.length === 3 ? hex.split('').map((char) => char + char).join('') : hex).toUpperCase()}`;
}

/** A sheet's formats, widths and frozen panes, on the model. */
function applyLook(model: Model, index: number, sheet: SheetData, problems: BuildProblem[]): void {
  for (const [range, format] of Object.entries(sheet.styles ?? {})) {
    const parsed = parseRange(range);
    if (parsed === undefined || parsed.sheet !== undefined) {
      problems.push({ sheet: sheet.name, where: `${sheet.name}!${range}`, message: `The format range "${range}" on ${sheet.name} is not a range of this sheet (A1:D4, B:B or 2:2, without a sheet name).` });
      continue;
    }
    const area = parsed.area;
    if (area.top === 1 && area.bottom === MAX_ROW) {
      for (let col = area.left; col <= area.right; col += 1) { model.setColumnStyle(index, col, styled(model.getColumnStyle(index, col) ?? model.getCellStyle(index, MAX_ROW, col), format)); }
      continue;
    }
    if (area.left === 1 && area.right === MAX_COL) {
      for (let row = area.top; row <= area.bottom; row += 1) { model.setRowStyle(index, row, styled(model.getRowStyle(index, row) ?? model.getCellStyle(index, row, MAX_COL), format)); }
      continue;
    }
    if (areaSize(area) > MAX_STYLED_CELLS) {
      problems.push({ sheet: sheet.name, where: `${sheet.name}!${range}`, message: `The format range ${range} on ${sheet.name} covers ${String(areaSize(area))} cells; format whole columns (B:B) or a smaller range.` });
      continue;
    }
    for (let row = area.top; row <= area.bottom; row += 1) {
      for (let col = area.left; col <= area.right; col += 1) { model.setCellStyle(index, row, col, styled(model.getCellStyle(index, row, col), format)); }
    }
  }
  for (const [column, width] of Object.entries(sheet.widths ?? {})) {
    if (!/^[A-Za-z]{1,3}$/.test(column)) {
      problems.push({ sheet: sheet.name, where: `${sheet.name}!${column}`, message: `The width key "${column}" on ${sheet.name} is not a column letter (A, B, AA).` });
      continue;
    }
    model.setColumnWidth(index, colNumber(column), width);
  }
  if (sheet.frozen?.rows !== undefined) { model.setFrozenRowsCount(index, sheet.frozen.rows); }
  if (sheet.frozen?.cols !== undefined) { model.setFrozenColumnsCount(index, sheet.frozen.cols); }
}

/** What a typed input shows when nothing formats it. */
function plainText(input: CellInput): string {
  if (typeof input === 'string') { return input.startsWith('\'') ? input.slice(1) : input; }
  return typeof input === 'boolean' ? (input ? 'TRUE' : 'FALSE') : String(input);
}

/** Evaluate a workbook: every cell's value, error and shown text, and the workbook with `shown` written again. */
export function evaluate(book: Workbook): Evaluated {
  const problems: BuildProblem[] = [];
  const model = buildModel(book, problems);
  model.evaluate();
  const sheets = book.sheets.map((sheet, index) => {
    const cells = new Map<string, CellResult>();
    const shown: Record<string, string> = {};
    for (const { key, cell, input } of cellsOf(sheet)) {
      const value = model.getCellValue(index, cell.row, cell.col);
      const text = model.getFormattedCellValue(index, cell.row, cell.col);
      const type: number = model.getCellType(index, cell.row, cell.col);
      const error = type === ERROR_TYPE ? String(value) : undefined;
      cells.set(key, { input, value, text, ...(error === undefined ? {} : { error }) });
      if (isFormula(input) || text !== plainText(input)) { shown[key] = text; }
    }
    return { name: sheet.name, cells, shown };
  });
  const evaluated: Workbook = {
    ...book,
    sheets: book.sheets.map((sheet, index) => {
      const { shown: _old, ...rest } = sheet;
      const shown = sheets[index]?.shown ?? {};
      return Object.keys(shown).length === 0 ? rest : { ...rest, shown };
    }),
  };
  return { book: evaluated, sheets: sheets.map(({ name, cells }) => ({ name, cells })), problems };
}

/** A temp folder for one conversion, removed after `work`. */
function withTemp<T>(work: (folder: string) => T): T {
  const folder = mkdtempSync(join(tmpdir(), 'fnloom-sheet-'));
  try {
    return work(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The workbook as an XLSX file (with every formula's value cached, so viewers show numbers before recalculating). */
export function toXlsx(book: Workbook): Uint8Array {
  const model = buildModel(book);
  model.evaluate();
  return withTemp((folder) => {
    const file = join(folder, 'book.xlsx');
    model.saveToXlsx(file);
    return new Uint8Array(readFileSync(file));
  });
}

/** Our format of an IronCalc style, keeping only what differs from a plain cell. */
function formatOf(style: CellStyle): CellFormat {
  const format: Record<string, unknown> = {};
  if (style.num_fmt !== '' && style.num_fmt.toLowerCase() !== 'general') { format['format'] = style.num_fmt; }
  if (style.font.b) { format['bold'] = true; }
  if (style.font.i) { format['italic'] = true; }
  if (style.font.u) { format['underline'] = true; }
  if (typeof style.font.color === 'string' && !/^#0{6}$/.test(style.font.color)) { format['color'] = style.font.color; }
  if (typeof style.fill.color === 'string' && style.fill.color.toUpperCase() !== '#FFFFFF') { format['fill'] = style.fill.color; }
  const horizontal = style.alignment?.horizontal;
  if (horizontal === 'left' || horizontal === 'center' || horizontal === 'right') { format['align'] = horizontal; }
  if (style.alignment?.wrap_text === true) { format['wrap'] = true; }
  return format;
}

/** Cells with the same format, gathered into as few ranges as a simple sweep finds (runs in a row, then stacked rows). */
export function rangesOf(cells: ReadonlyArray<{ row: number; col: number; format: CellFormat }>): Record<string, CellFormat> {
  const byFormat = new Map<string, { format: CellFormat; cells: Array<{ row: number; col: number }> }>();
  for (const cell of cells) {
    const key = JSON.stringify(cell.format);
    if (key === '{}') { continue; }
    const group = byFormat.get(key) ?? { format: cell.format, cells: [] };
    group.cells.push(cell);
    byFormat.set(key, group);
  }
  const out: Record<string, CellFormat> = {};
  for (const { format, cells: group } of byFormat.values()) {
    group.sort((x, y) => x.row - y.row || x.col - y.col);
    // runs along each row
    const runs: Area[] = [];
    for (const cell of group) {
      const last = runs[runs.length - 1];
      if (last !== undefined && last.top === cell.row && last.right === cell.col - 1) { runs[runs.length - 1] = { ...last, right: cell.col }; } else { runs.push({ top: cell.row, bottom: cell.row, left: cell.col, right: cell.col }); }
    }
    // the same run on the next row grows the area down
    const areas: Area[] = [];
    for (const run of runs) {
      const index = areas.findIndex((area) => area.left === run.left && area.right === run.right && area.bottom === run.top - 1);
      const found = index < 0 ? undefined : areas[index];
      if (found !== undefined) { areas[index] = { ...found, bottom: run.bottom }; } else { areas.push(run); }
    }
    for (const area of areas) { out[areaText(area)] = format; }
  }
  return out;
}

/** An XLSX file read into a workbook, with what it left out. */
export function fromXlsx(bytes: Uint8Array): { book: Workbook; lost: string[] } {
  return withTemp((folder) => {
    const file = join(folder, 'book.xlsx');
    writeFileSync(file, bytes);
    const model = Model.fromXlsx(file, 'en', 'UTC', 'en');
    model.evaluate();
    const plainWidth = new Model('w', 'en', 'UTC', 'en').getColumnWidth(0, 1);
    const lost = ['Charts, pictures, comments, borders, merged cells, conditional formats and data validation are not kept.'];
    const props = model.getWorksheetsProperties();
    const sheets: SheetData[] = props.map((prop) => ({ name: prop.name, cells: {} }));
    const styledCells: Array<Array<{ row: number; col: number; format: CellFormat }>> = props.map(() => []);
    for (const [sheet, row, col] of model.getAllCells()) {
      const target = sheets[sheet];
      if (target === undefined) { continue; }
      const formula = model.getCellFormula(sheet, row, col);
      const value = model.getCellValue(sheet, row, col);
      let input: CellInput | undefined;
      if (formula !== null && formula !== '') { input = formula.startsWith('=') ? formula : `=${formula}`; }
      else if (typeof value === 'number' || typeof value === 'boolean') { input = value; }
      else if (typeof value === 'string' && value !== '') { input = /^[=']/.test(value) || parseNumber(value) !== undefined ? `'${value}` : value; }
      if (input !== undefined) { target.cells[a1({ row, col })] = input; }
      styledCells[sheet]?.push({ row, col, format: formatOf(model.getCellStyle(sheet, row, col)) });
    }
    sheets.forEach((sheet, index) => {
      const styles = rangesOf(styledCells[index] ?? []);
      if (Object.keys(styles).length > 0) { sheet.styles = styles; }
      const [, , , maxCol] = model.getSheetDimensions(index);
      const widths: Record<string, number> = {};
      for (let col = 1; col <= Math.min(maxCol, 200); col += 1) {
        const width = model.getColumnWidth(index, col);
        if (Math.abs(width - plainWidth) > 0.5) { widths[colName(col)] = Math.round(width); }
      }
      if (Object.keys(widths).length > 0) { sheet.widths = widths; }
      const rows = model.getFrozenRowsCount(index);
      const cols = model.getFrozenColumnsCount(index);
      if (rows > 0 || cols > 0) { sheet.frozen = { ...(rows > 0 ? { rows } : {}), ...(cols > 0 ? { cols } : {}) }; }
    });
    const names: Record<string, string> = {};
    for (const name of model.getDefinedNameList()) {
      if (name.scope === undefined) { names[name.name] = name.formula; } else { lost.push(`The sheet-scoped name ${name.name} was left out.`); }
    }
    const hidden = props.filter((prop) => prop.state !== 'visible').map((prop) => prop.name);
    if (hidden.length > 0) { lost.push(`Hidden sheets came in as plain sheets: ${hidden.join(', ')}.`); }
    return { book: { sheets, ...(Object.keys(names).length > 0 ? { names } : {}) }, lost };
  });
}

/** A number from text a CSV holds (`1200`, `-3.5`, `1e3`), or undefined. */
export function parseNumber(text: string): number | undefined {
  return /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(text.trim()) ? Number(text.trim()) : undefined;
}

/** A sheet's cells as CSV: each cell's value (numbers unformatted, formulas as their result), rows to the used area. */
export function toCsv(evaluated: Evaluated, sheetName: string): string {
  const index = evaluated.book.sheets.findIndex((sheet) => sheet.name.toLowerCase() === sheetName.toLowerCase());
  const sheet = evaluated.book.sheets[index];
  const cells = evaluated.sheets[index]?.cells;
  if (sheet === undefined || cells === undefined) { return ''; }
  const used = cellsOf(sheet);
  const bottom = Math.max(0, ...used.map((entry) => entry.cell.row));
  const right = Math.max(0, ...used.map((entry) => entry.cell.col));
  const lines: string[] = [];
  for (let row = 1; row <= bottom; row += 1) {
    const values: string[] = [];
    for (let col = 1; col <= right; col += 1) {
      const result = cells.get(a1({ row, col }));
      const value = result === undefined ? '' : result.error ?? (result.value === null ? '' : typeof result.value === 'boolean' ? (result.value ? 'TRUE' : 'FALSE') : String(result.value));
      values.push(/[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
    }
    lines.push(values.join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** CSV text read as rows of fields (quoted fields, "" inside quotes, CRLF or LF; `,`, `;` or tab, whichever the first line uses most). */
export function parseCsv(text: string): string[][] {
  const body = text.replace(/^\uFEFF/, '');
  const head = body.split(/\r?\n/, 1)[0] ?? '';
  const counts = [',', ';', '\t'].map((mark) => ({ mark, count: head.split(mark).length }));
  const delimiter = counts.sort((x, y) => y.count - x.count)[0]?.mark ?? ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let at = 0; at < body.length; at += 1) {
    const char = body[at] ?? '';
    if (quoted) {
      if (char === '"') {
        if (body[at + 1] === '"') { field += '"'; at += 1; } else { quoted = false; }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"' && field === '') { quoted = true; }
    else if (char === delimiter) { row.push(field); field = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && body[at + 1] === '\n') { at += 1; }
      row.push(field); rows.push(row); row = []; field = '';
    } else { field += char; }
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

/** CSV text as a one-sheet workbook: numbers as numbers, text as text (never a formula: `=` stays text). */
export function fromCsv(text: string, name = 'Sheet1'): Workbook {
  const cells: Record<string, CellInput> = {};
  parseCsv(text).forEach((fields, rowIndex) => {
    fields.forEach((field, colIndex) => {
      if (field === '') { return; }
      const number = parseNumber(field);
      const key = a1({ row: rowIndex + 1, col: colIndex + 1 });
      cells[key] = number ?? (/^['=+\-@]/.test(field) ? `'${field}` : field);
    });
  });
  return { sheets: [{ name, cells }] };
}

/** Whether a source looks like CSV rather than our JSON (for create and import from text). */
export function looksLikeCsv(source: string): boolean {
  const trimmed = source.trim();
  return trimmed !== '' && !trimmed.startsWith('{') && /[,;\t]/.test(trimmed.split(/\r?\n/, 1)[0] ?? '');
}

/** Whether an A1 key is a cell. */
export function isCellKey(key: string): boolean {
  return parseCell(key) !== undefined && !key.includes('$');
}
