import type { ScopedThreadRef } from "@t3tools/contracts";
import { createContext } from "react";

// The workspace router has already checked which chat can appear beneath Settings.
export const ModalThread = createContext<ScopedThreadRef | null>(null);
