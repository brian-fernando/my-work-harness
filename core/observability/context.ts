import { AsyncLocalStorage } from 'node:async_hooks';

export interface SpanContext {
  id: string;
  traceId: string;
}

export const spanStorage = new AsyncLocalStorage<SpanContext>();
export const currentSpan = (): SpanContext | undefined => spanStorage.getStore();
