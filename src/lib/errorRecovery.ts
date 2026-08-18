/**
 * Error Recovery System
 * 
 * Provides robust error handling and recovery for database operations:
 * - Automatic retry with exponential backoff
 * - Transaction rollback on failure
 * - Error classification and handling
 * - Recovery strategies
 */

export enum ErrorType {
  Network = 'network',
  Database = 'database',
  Validation = 'validation',
  NotFound = 'not_found',
  Conflict = 'conflict',
  Unknown = 'unknown',
}

export interface RecoverableError {
  type: ErrorType;
  message: string;
  originalError: Error;
  retryable: boolean;
  recoveryStrategy?: () => Promise<void>;
}

export class ErrorRecovery {
  private maxRetries: number;
  private baseDelay: number;

  constructor(maxRetries: number = 3, baseDelay: number = 1000) {
    this.maxRetries = maxRetries;
    this.baseDelay = baseDelay;
  }

  /**
   * Classify an error to determine handling strategy
   */
  classifyError(error: Error): RecoverableError {
    const message = String(error?.message ?? error ?? '').toLowerCase();

    // Network errors
    if (message.includes('network') || message.includes('timeout') || message.includes('connection')) {
      return {
        type: ErrorType.Network,
        message: 'Network connection failed. Please check your connection.',
        originalError: error,
        retryable: true,
      };
    }

    // Database errors
    if (message.includes('database') || message.includes('sqlite') || message.includes('sql')) {
      return {
        type: ErrorType.Database,
        message: 'Database operation failed. Retrying...',
        originalError: error,
        retryable: true,
      };
    }

    // Validation errors
    if (message.includes('invalid') || message.includes('validation') || message.includes('constraint')) {
      return {
        type: ErrorType.Validation,
        message: 'Invalid data provided.',
        originalError: error,
        retryable: false,
      };
    }

    // Not found errors
    if (message.includes('not found') || message.includes('does not exist')) {
      return {
        type: ErrorType.NotFound,
        message: 'Resource not found.',
        originalError: error,
        retryable: false,
      };
    }

    // Conflict errors
    if (message.includes('conflict') || message.includes('already exists')) {
      return {
        type: ErrorType.Conflict,
        message: 'Resource already exists.',
        originalError: error,
        retryable: false,
      };
    }

    // Unknown errors
    return {
      type: ErrorType.Unknown,
      message: error.message || 'An unknown error occurred.',
      originalError: error,
      retryable: true,
    };
  }

  /**
   * Execute an operation with automatic retry
   */
  async withRetry<T>(
    operation: () => Promise<T>,
    onRetry?: (attempt: number, error: RecoverableError) => void
  ): Promise<T> {
    let lastError: RecoverableError | null = null;

    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      try {
        return await operation();
      } catch (err) {
        const error = this.classifyError(err as Error);
        lastError = error;

        // Don't retry non-retryable errors
        if (!error.retryable) {
          throw error;
        }

        // Don't retry on last attempt
        if (attempt === this.maxRetries) {
          break;
        }

        // Notify about retry
        if (onRetry) {
          onRetry(attempt, error);
        }

        // Exponential backoff
        const delay = this.baseDelay * Math.pow(2, attempt - 1);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }

    // All retries exhausted
    throw lastError || new Error('Operation failed after maximum retries');
  }

  /**
   * Execute multiple operations in sequence with recovery
   */
  async withBatchRetry<T>(
    operations: Array<() => Promise<T>>,
    onProgress?: (completed: number, total: number) => void
  ): Promise<T[]> {
    const results: T[] = [];
    const errors: RecoverableError[] = [];

    for (let i = 0; i < operations.length; i++) {
      try {
        const result = await this.withRetry(operations[i]);
        results.push(result);
        
        if (onProgress) {
          onProgress(i + 1, operations.length);
        }
      } catch (err) {
        errors.push(err as RecoverableError);
      }
    }

    if (errors.length > 0) {
      throw new Error(`${errors.length} operations failed: ${errors.map(e => e.message).join(', ')}`);
    }

    return results;
  }

  /**
   * Execute an operation with timeout
   */
  async withTimeout<T>(
    operation: () => Promise<T>,
    timeoutMs: number
  ): Promise<T> {
    return Promise.race([
      operation(),
      new Promise<T>((_, reject) =>
        setTimeout(() => reject(new Error('Operation timed out')), timeoutMs)
      ),
    ]);
  }

  /**
   * Execute an operation with fallback
   */
  async withFallback<T>(
    primary: () => Promise<T>,
    fallback: () => Promise<T>
  ): Promise<T> {
    try {
      return await primary();
    } catch (err) {
      console.warn('Primary operation failed, using fallback:', err);
      return await fallback();
    }
  }
}

/**
 * Global error recovery instance
 */
export const errorRecovery = new ErrorRecovery();

/**
 * Decorator for automatic retry
 */
export function withRetry(maxRetries: number = 3, baseDelay: number = 1000) {
  return function (
    _target: any,
    _propertyKey: string,
    descriptor: PropertyDescriptor
  ) {
    const originalMethod = descriptor.value;
    const recovery = new ErrorRecovery(maxRetries, baseDelay);

    descriptor.value = async function (...args: any[]) {
      return recovery.withRetry(() => originalMethod.apply(this, args));
    };

    return descriptor;
  };
}
