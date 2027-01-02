import type { Usage } from '../../core/agent-runtime/prices.ts';
import type { Conversation, ModelProvider, ModelTurn, ToolOutcome, ToolSpec } from '../../core/agent-runtime/provider.ts';

export const REPORT = {
  status: 'completed', summary: 'Done', questions: [], deliverables: ['A plan'], knownIssues: [], risks: [], recommendations: [], nextSteps: [],
};
export const usage = (input = 100, output = 50): Usage => ({ input, output, cacheRead: 0, cacheWrite: 0 });
export const report = (changes: object = {}, used = usage()): ModelTurn => ({
  stop: 'tools', calls: [{ id: 'r', name: 'submit_report', input: { ...REPORT, ...changes } }], usage: used,
});
export const use = (name: string, input: unknown, used = usage()): ModelTurn => ({ stop: 'tools', calls: [{ id: 'c', name, input }], usage: used });

type Step = ModelTurn | Error | ((signal: AbortSignal) => Promise<ModelTurn>);

/** Plays back prepared answers and remembers what it was told. */
export class FakeProvider implements ModelProvider {
  readonly name = 'fake';
  readonly model = 'fake-1';
  readonly prices = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };
  readonly steps: Step[];
  /** What the provider says the input counts. */
  counted = 1_000;
  system = '';
  tools: readonly ToolSpec[] = [];
  readonly said: string[] = [];
  readonly answers: ToolOutcome[] = [];
  readonly notes: string[] = [];
  readonly asked: number[] = [];

  constructor(...steps: Step[]) {
    this.steps = steps;
  }

  start({ system, tools }: { system: string; tools: readonly ToolSpec[] }): Conversation {
    this.system = system;
    this.tools = tools;
    return {
      say: (text) => void this.said.push(text),
      answer: (outcomes, note) => {
        this.answers.push(...outcomes);
        if (note) this.notes.push(note);
      },
      countInput: async () => this.counted,
      next: async ({ maxOutputTokens, signal }) => {
        this.asked.push(maxOutputTokens);
        const step = this.steps.shift() ?? report();
        if (step instanceof Error) throw step;
        return typeof step === 'function' ? step(signal) : step;
      },
    };
  }
}

/** An answer that never comes, until the run is stopped. */
export const never = (signal: AbortSignal): Promise<ModelTurn> =>
  new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true }));
