export const defaultMemoryCapture = {
  enabled: true,
  userMessages: 10,
  taskEnd: true,
  /** Learning from idle chats makes model calls nobody asked for, so the person turns it on. */
  idleLearning: false,
  idleMinutes: 30,
};
