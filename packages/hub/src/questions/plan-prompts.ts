/**
 * What the plan model is told (`hub/ctx_plan`). It reads nothing but these calls, so each
 * prompt says what the harness is, what a plan is for, what happens to its answer next, and what a good answer looks
 * like. Two calls: the first questions of a request (`QUESTIONS_INSTRUCTIONS`), and one open question's options with
 * the questions each option raises (`OPTIONS_INSTRUCTIONS`). Each answer's shape is one `@aeye/schema` schema
 * (`models/structured.ts`), never spelled out in the prompt. General on purpose: no subject matter of any request.
 */
import { a } from '@aeye/schema';
import { CONTEXT_ASKERS, type ContextAskedBy } from '@fnloom/core';
import { structuredAnswer } from '../models/structured.ts';

/** The purpose the plan model's calls are recorded with. */
export const PLAN_PURPOSE = 'ctx_plan';

/** The most first questions, options per question, and questions per option kept from one answer. */
export const PLAN_MAX_ROOTS = 12;
export const PLAN_MAX_OPTIONS = 6;
export const PLAN_MAX_RAISED = 5;

/** A question as the model writes it. */
export interface WrittenQuestion {
  readonly question: string;
  readonly askedBy: ContextAskedBy;
}

/** An option as the model writes it. */
export interface WrittenOption {
  readonly label: string;
  readonly detail: string;
  readonly raises: readonly WrittenQuestion[];
}

const QuestionSchema = a.object({
  question: a.string().describe('The question, in one plain sentence ending with a question mark, that makes sense on its own.'),
  askedBy: a.enum(CONTEXT_ASKERS).describe('Who answers it: person, system or research.'),
});

/** The first call's answer. */
export const Questions = structuredAnswer(a.object({
  questions: a.array(QuestionSchema).describe('Every question that must be answered before the request can be planned, most fundamental first.'),
}));

/** The options call's answer. */
export const Options = structuredAnswer(a.object({
  options: a.array(a.object({
    label: a.string().describe('The option in a few words.'),
    detail: a.string().describe('What choosing it means, and what it costs or rules out, in one or two sentences.'),
    raises: a.array(QuestionSchema).describe('The new questions that must be answered if this option is chosen, and only because it is; empty when it raises none.'),
  })).describe('The realistic options for the question, the most common first.'),
}));

/** What every plan prompt says first: the harness, the plan, and what the answer is for. */
const PLAN_CONTEXT = [
  'You help plan work for an AI agent harness: a hub where people chat with AI agents, and the agents act by calling fns (the harness\'s word for the actions and lookups that connected systems offer: reading and writing files, querying data, calling services, and so on).',
  'Before an agent plans a request, the harness builds a decision tree: the questions that must be answered first, each with its options, and under each option the questions that choosing it would raise. The person sees the tree, picks options and adds detail; questions under options they did not pick are ruled out. Every answer is kept as a piece of context (one question and its answer), so the agents, and later plans, can find it by searching.',
  'Each question says who answers it:',
  '- person: a choice or a fact only the person (or their team) can give: what they want, their preferences, limits, budget, who is involved, what already exists on their side.',
  '- system: how the software should be set up or behave: which systems, data, settings, permissions or automations to use, how parts connect.',
  '- research: a fact about the world that can be looked up or checked (what a service supports, a rule, a price, a standard), without asking the person.',
  'Good questions: each asks one thing, in plain words, and makes sense on its own when read later without the tree (name the subject; never write "it", "this" or "the above"). They are concrete enough that options can be listed for them. They are not tasks ("Set up X") and not yes/no questions about doing the request at all.',
].join('\n');

/** The first call: the questions a request needs answered at its own level. */
export const QUESTIONS_INSTRUCTIONS = [
  PLAN_CONTEXT,
  '',
  'Your job now: list every question that must be answered at the level of the request below before a plan for it can be made. Think of questions for the person, questions about how the system should be set up, and questions that could be researched. Include only questions at this level: the next step looks for an existing answer to each of your questions and writes the options for each one that is still open, together with the deeper questions each option raises, so leave the details of particular options to that step.',
  `Do not list a question the request already answers. Write at most ${PLAN_MAX_ROOTS}, the most fundamental first.`,
].join('\n');

/** The options call: one open question's options, and what each raises. */
export const OPTIONS_INSTRUCTIONS = [
  PLAN_CONTEXT,
  '',
  'Your job now: for one open question of the tree, write its options: the realistic, distinct answers someone could choose, the most common first, at most ' + `${PLAN_MAX_OPTIONS}` + '. Several options may be chosen together when they can apply at once; say so in the detail when they usually go together. For each option, list the new questions that must be answered if it is chosen, and only because it is chosen (at most ' + `${PLAN_MAX_RAISED}` + ' per option; none is fine). A question every option would raise belongs to every option. A question may well come up under several options or branches: write it each time it applies (the harness keeps one copy and links it). An option never raises the question it answers (the one you are writing options for) or any of the questions above it, in the same or other words: choosing an option answers its question, so asking that question again under it, or a question above it, makes no sense. Do not ask what the request or an earlier answer already settles either.',
  'Take the request and the answers above into account: options that contradict a choice already made are not options.',
].join('\n');

/** One question above the one being planned, as the options prompt shows it. */
export interface AncestorLine {
  readonly question: string;
  /** The options picked, when the person answered it. */
  readonly picked?: readonly string[];
  /** The person's own words with the answer. */
  readonly text?: string;
  /** The option this branch sits under (when it isn't picked yet). */
  readonly via?: string;
  /** The options it offers. */
  readonly offered: readonly string[];
}

/** The first call's user message. */
export function questionsPrompt(description: string): string {
  return ['The request:', description.trim()].join('\n');
}

/** The options call's user message: the request, the questions above (nearest last), and the question. */
export function optionsPrompt(description: string, ancestors: readonly AncestorLine[], question: string): string {
  const above = ancestors.map((line, index) => {
    const answer = line.picked !== undefined && line.picked.length > 0
      ? `answered: ${line.picked.join('; ')}${line.text === undefined ? '' : ` (${line.text})`}`
      : line.text !== undefined ? `answered in the person's words: ${line.text}` : `not answered yet; options: ${line.offered.join(' / ')}${line.via === undefined ? '' : `; this branch is for "${line.via}"`}`;
    return `${index + 1}. ${line.question} — ${answer}`;
  });
  return [
    'The request:', description.trim(), '',
    ...(above.length === 0 ? ['The question is one of the first questions of the tree.'] : ['The questions above it, from the top:', ...above]), '',
    'The question to write options for:', question,
  ].join('\n');
}
