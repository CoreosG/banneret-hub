import { create } from "zustand";

export const useMemoryModeRevision = create<Readonly<Record<string, number>>>(() => ({}));
