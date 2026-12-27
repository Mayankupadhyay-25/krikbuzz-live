export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode: number, code = 'APP_ERROR') {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
  }

  static badRequest(message: string): AppError {
    return new AppError(message, 400, 'BAD_REQUEST');
  }

  static unauthorized(message = 'Authentication required'): AppError {
    return new AppError(message, 401, 'UNAUTHORIZED');
  }

  static forbidden(message = 'Insufficient permissions'): AppError {
    return new AppError(message, 403, 'FORBIDDEN');
  }

  static notFound(message = 'Resource not found'): AppError {
    return new AppError(message, 404, 'NOT_FOUND');
  }

  static conflict(message: string): AppError {
    return new AppError(message, 409, 'CONFLICT');
  }

  static unprocessableEntity(message: string): AppError {
    return new AppError(message, 422, 'UNPROCESSABLE_ENTITY');
  }

  static tooManyRequests(message = 'Too many requests, please try again later'): AppError {
    return new AppError(message, 429, 'RATE_LIMITED');
  }

  static serviceUnavailable(
    message = 'Service temporarily unavailable',
  ): AppError {
    return new AppError(message, 503, 'SERVICE_UNAVAILABLE');
  }
}
