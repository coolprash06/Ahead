// Product name in one place so it's trivial to change.
export const APP_NAME = "Ahead";
export const TAGLINE = "Your Intro to LLMs tutor";

/** Shown wherever twin data or questions leave the browser. Keep in step with the providers in llm.ts and rag/qdrant.ts. */
export const PRIVACY_NOTE =
  "Your twin is saved only in this browser; Ahead keeps no copy on a server. When you use an AI feature, your messages or instructions and the parts of your twin that feature needs are sent to Groq, or to Google Gemini as a backup when Groq's daily quota is used up. Your questions are also sent to Qdrant to search the course material. Nothing is sent to your university.";
