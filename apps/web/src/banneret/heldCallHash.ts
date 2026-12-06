// Banneret Hub: the address fragment that points a thread at one held call's card. Kept apart from the
// held-call screens so a Needs you row can name a card without loading them.
export const heldCallHash = (callId: string) => `held-call-${callId}`;
