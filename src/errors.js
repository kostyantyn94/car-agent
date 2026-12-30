// Помилка, яку бачить клієнт API: { "error": { "code", "message" } }.
export class ApiError extends Error {
  constructor(status, code, message, { retryAfter } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

// Помилка, яку бачить модель: вона повертається як результат інструмента, щоб модель виправилася.
export class ToolError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
