/**
 * Which questions of a plan are still in play (`settlePlan`): a question under an option not picked is ruled out by
 * that answer; one under a question that was itself ruled out (never answered) no longer applies, naming the answer
 * that ruled out the question above, however far up; one under no question of the plan says so.
 */
import { describe, expect, it } from 'vitest';
import { PlanQuestion, settlePlan } from './context-plan.ts';
import { QualifiedName } from './primitives.ts';

const q = (name: string) => QualifiedName.parse(`plan/${name}`);
/** A question with two options (o1, o2), the first raising `raises`, under the edges given. */
function question(name: string, text: string, parents: Array<{ question: string; option: string }>, raises: string[] = [], picked: string[] = []): PlanQuestion {
  return PlanQuestion.parse({
    name: q(name), question: text, depth: parents.length === 0 ? 1 : 2, parents: parents.map((edge) => ({ question: q(edge.question), option: edge.option })),
    options: [{ id: 'o1', label: `${text} yes`, raises: raises.map(q) }, { id: 'o2', label: `${text} no`, raises: [] }], planned: true, picked, status: 'pending_plan',
  });
}

describe('settling a plan', () => {
  it('rules out under an answer, follows ruled-out questions up to the answer that ruled them out, and names an orphan', () => {
    const plan = {
      roots: [q('db')],
      questions: [
        // "Which database?" answered no: what sits under its yes is ruled out
        question('db', 'Postgres?', [], ['host'], ['o2']),
        question('host', 'Which host?', [{ question: 'db', option: 'o1' }], ['region']),
        question('region', 'Which region?', [{ question: 'host', option: 'o1' }], ['zone']),
        question('zone', 'Which zone?', [{ question: 'region', option: 'o1' }]),
        // under no question of the plan
        question('lost', 'Anything else?', [{ question: 'gone', option: 'o1' }]),
      ],
    };
    const settled = settlePlan(plan);
    expect(settled.get(q('db'))).toEqual({ live: true });
    expect(settled.get(q('host'))).toEqual({ live: false, reason: 'You chose "Postgres? no" for \'Postgres?\'' });
    expect(settled.get(q('region'))).toEqual({ live: false, reason: '\'Which host?\' no longer applies: you chose "Postgres? no" for \'Postgres?\'' });
    // two questions down, still the answer at the top
    expect(settled.get(q('zone'))).toEqual({ live: false, reason: '\'Which region?\' no longer applies: you chose "Postgres? no" for \'Postgres?\'' });
    expect(settled.get(q('lost'))).toEqual({ live: false, reason: 'It no longer sits under any question of the plan' });
  });

  it('keeps a first question raised by options too, until every option raising it was answered against', () => {
    const plan = {
      roots: [q('why'), q('veg')],
      questions: [
        question('why', 'What is the garden for?', [], ['veg']),
        question('veg', 'Which vegetables?', [{ question: 'why', option: 'o1' }]),
      ],
    };
    expect(settlePlan(plan).get(q('veg'))).toEqual({ live: true });
    const answered = { ...plan, questions: [question('why', 'What is the garden for?', [], ['veg'], ['o2']), ...plan.questions.slice(1)] };
    expect(settlePlan(answered).get(q('veg'))).toMatchObject({ live: false });
  });
});
