import type { ComponentType } from "react";

export interface Scene {
  /** The real page the mockup sits on. */
  readonly path: (state: string) => string;
  /** Fake server answers and client state, applied before the app starts. */
  readonly setup?: (state: string) => void | Promise<void>;
  /** New UI laid over the real page: dialogs, and pieces injected into it. */
  readonly Layer?: ComponentType<{ readonly state: string }>;
}
