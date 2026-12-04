/**
 * Decks: Markdown slides (the dialect is in parse.ts), changed by slide id, checked (with how full each slide is),
 * and made into PDF and PNG slides (Typst), an editable PowerPoint file (pptxgenjs), one HTML file and Markdown.
 */
export {
  DECK_LAYOUTS, DECK_SIZES, DECK_THEMES, SLIDE_ID, deckOutline, deckText, normalizeDeck, parseDeck, splitDeck,
  type DeckFront, type DeckLayout, type DeckSize, type DeckTheme, type Directive, type ParsedDeck, type Slide,
} from './parse.ts';
export { insertSlide, moveSlide, readSlide, removeSlide, replaceSlide, setDeckStyle, setSlideNotes, slideText, type DeckEdit, type SlideParts } from './ops.ts';
export { checkDeck, SLIDE_WORDS } from './check.ts';
export { makeDeckFile, type DeckFormat } from './make.ts';
export { SLIDE_SIZES, THEMES, measureDeck } from './typst.ts';
