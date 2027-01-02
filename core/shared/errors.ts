export type ErrorCode =
  | 'CONFIG_INVALID'
  | 'MIGRATION_FAILED'
  | 'NOT_FOUND'
  | 'INVALID_INPUT'
  | 'INVALID_OUTPUT'
  | 'NOT_ENABLED'
  | 'PERMISSION_DENIED'
  | 'APPROVAL_REQUIRED'
  | 'UNAUTHENTICATED'
  | 'RATE_LIMITED'
  | 'LIMIT_REACHED'
  | 'CANCELLED'
  | 'UNAVAILABLE'
  | 'CONFLICT'
  | 'TIMEOUT';

export class HarnessError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'HarnessError';
    this.code = code;
  }
}

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
