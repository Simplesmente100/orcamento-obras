export interface BatcherState {
  queuedQuestions: string[];
  remainingMs: number;
}

export const ASSISTANT_DEBOUNCE_MS = 10_000;

/** Groups user questions within a rolling 10-second window before sending one single API request. */
export class QuestionBatcher {
  private queue: string[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private tickInterval: ReturnType<typeof setInterval> | null = null;
  private deadline = 0;
  private readonly delayMs: number;
  private readonly onFlush: (questions: string[]) => void;
  private readonly onStateChange?: (state: BatcherState) => void;

  constructor(options: {
    delayMs?: number;
    onFlush: (questions: string[]) => void;
    onStateChange?: (state: BatcherState) => void;
  }) {
    this.delayMs = options.delayMs ?? ASSISTANT_DEBOUNCE_MS;
    this.onFlush = options.onFlush;
    this.onStateChange = options.onStateChange;
  }

  enqueue(question: string): void {
    const trimmed = question.trim();
    if (!trimmed) return;
    this.queue.push(trimmed);
    this.resetTimer();
    this.emitState();
  }

  flushNow(): void {
    if (this.queue.length === 0) return;
    const batch = [...this.queue];
    this.queue = [];
    this.clearTimers();
    this.emitState();
    this.onFlush(batch);
  }

  clear(): void {
    this.queue = [];
    this.clearTimers();
    this.emitState();
  }

  getQueuedQuestions(): string[] {
    return [...this.queue];
  }

  private resetTimer(): void {
    this.clearTimers();
    this.deadline = Date.now() + this.delayMs;
    this.timer = setTimeout(() => {
      this.flushNow();
    }, this.delayMs);
    if (this.onStateChange) {
      this.tickInterval = setInterval(() => {
        this.emitState();
      }, 250);
    }
  }

  private clearTimers(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.tickInterval !== null) {
      clearInterval(this.tickInterval);
      this.tickInterval = null;
    }
    this.deadline = 0;
  }

  private emitState(): void {
    const remainingMs = this.deadline > 0 ? Math.max(0, this.deadline - Date.now()) : 0;
    this.onStateChange?.({
      queuedQuestions: [...this.queue],
      remainingMs,
    });
  }
}