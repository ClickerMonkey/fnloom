/** Sheets: our JSON cell model evaluated by IronCalc, changed by A1 range, checked, read as grids, and made into files. */
export { checkAssertions, checkSheet, problemsOf, type Assertion } from './check.ts';
export { evaluate, fromCsv, fromXlsx, looksLikeCsv, parseCsv, toCsv, toXlsx, type CellResult, type Evaluated } from './engine.ts';
export { evaluatedOf, makeSheetFile, normalizeSheet, sourceOf } from './files.ts';
export {
  addSheet, clearRange, defineName, fillRange, findRange, findSheet, formatRange, removeSheet, renameSheet, restructure, setCells, setChart, setFrozen, setWidths,
  sortRange, type Changed,
} from './ops.ts';
export { outlineBook, rangeTable, readGrid, sheetText, type Grid, type GridShow } from './read.ts';
export { copyFormula, shiftFormula } from './refs.ts';
