/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_API_MODE?: string;
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_AUTH_STRATEGY?: string;
  readonly VITE_NOTIFICATION_POLL_MS?: string;
  readonly VITE_MAX_QUOTE_AGE_MINUTES?: string;
  readonly VITE_DISABLED_FEATURES?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
