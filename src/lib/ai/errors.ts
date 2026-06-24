export const AI_QUOTA_MESSAGE =
  "AI provider quota exceeded. Change model/API key or use another provider.";

export class AIProviderError extends Error {
  status?: number;
  code?: string;

  constructor(message: string, options: { status?: number; code?: string } = {}) {
    super(message);
    this.name = "AIProviderError";
    this.status = options.status;
    this.code = options.code;
  }
}

export function isQuotaError(status: number, message: string) {
  return (
    status === 429 ||
    /quota|rate limit|resource_exhausted|generate_content_free_tier_requests/i.test(message)
  );
}
