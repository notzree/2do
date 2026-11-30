export class PlannerError extends Error {
  readonly status: 400 | 403 | 404 | 409 | 413;
  constructor(status: 400 | 403 | 404 | 409 | 413, message: string) {
    super(message);
    this.status = status;
  }
}
