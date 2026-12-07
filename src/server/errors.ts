/** Typed application errors mapped to HTTP responses by the API layer. */
export type ErrorCode =
  | "UNAUTHENTICATED"
  | "EMAIL_NOT_VERIFIED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION_FAILED"
  | "CONFLICT"
  | "PAYLOAD_TOO_LARGE"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "CSRF_REJECTED"
  | "UNAVAILABLE"
  | "REAUTH_REQUIRED"
  | "INTERNAL";

export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const unauthenticated = () => new AppError("UNAUTHENTICATED", 401, "Authentication required");
export const emailNotVerified = () => new AppError("EMAIL_NOT_VERIFIED", 403, "Email address not verified");
export const forbidden = (message = "You do not have permission for this action") =>
  new AppError("FORBIDDEN", 403, message);
/** Used for missing AND unauthorised workspaces so IDs cannot be probed. */
export const notFound = (message = "Not found") => new AppError("NOT_FOUND", 404, message);
export const validationFailed = (details: unknown) =>
  new AppError("VALIDATION_FAILED", 400, "Request validation failed", details);
export const conflict = (message: string) => new AppError("CONFLICT", 409, message);
