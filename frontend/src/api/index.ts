import type { MarketPulseApi } from "./contract";
import { HttpApi } from "./http";
import { MockApi } from "./mock/mockApi";

/**
 * The single API instance the whole UI uses. Switch adapters with VITE_API_MODE:
 *   live → HttpApi (real backend at VITE_API_BASE_URL)
 *   mock → MockApi (in-browser demo data; the UI shows a DEMO badge)
 */
// The comparison uses import.meta.env directly so production (live) builds drop the mock code entirely.
export const mockApi: MockApi | null = import.meta.env.VITE_API_MODE === "mock" ? new MockApi(undefined, { tickMs: 20000 }) : null;
export const api: MarketPulseApi = mockApi ?? new HttpApi();

export { PERSONAL } from "./contract";
export type { AccountRef, MarketPulseApi } from "./contract";
export { ApiError, isApiError, UNAUTHORIZED_EVENT } from "./errors";
