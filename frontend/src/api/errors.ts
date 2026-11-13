import type { ApiErrorBody } from "../types/models";

/** Every failed API call (live or mock) rejects with this. `message` is safe to show to users. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code: string, readonly detail?: ApiErrorBody["error"]) {
    super(message);
    this.name = "ApiError";
  }
}

export const isApiError = (e: unknown): e is ApiError => e instanceof ApiError;

/** Fired on 401 so the session layer can sign the user out. */
export const UNAUTHORIZED_EVENT = "mp:unauthorized";
