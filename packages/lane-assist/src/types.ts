import { z } from "zod";

export const AssistTaskSchema = z.enum(["format", "tags", "links", "title"]);
export type AssistTask = z.infer<typeof AssistTaskSchema>;

export const AssistContextSchema = z.object({
  note_titles: z.array(z.string()).max(80).optional(),
  tags: z.array(z.string()).max(120).optional(),
});

export type AssistContext = z.infer<typeof AssistContextSchema>;

export const AssistCompleteInputSchema = z.object({
  task: AssistTaskSchema,
  text: z.string().min(1).max(20_000),
  context: AssistContextSchema.optional(),
  caller: z.string().min(1).max(64).optional(),
});

export type AssistCompleteInput = z.infer<typeof AssistCompleteInputSchema>;

export type AssistLinkSuggestion = {
  title: string;
  reason: string;
};

export type AssistSuggestions =
  | { markdown: string }
  | { tags: string[] }
  | { links: AssistLinkSuggestion[] }
  | { titles: string[] };

export type AssistCompleteResult = {
  task: AssistTask;
  suggestions: AssistSuggestions;
  prompt_version: string;
  execution_meta: {
    model_used: string;
    provider: string;
    failover_occurred: boolean;
    primary_provider_error?: string;
    usage?: {
      input_tokens_estimate: number;
      output_tokens_estimate: number;
      cost_eur_estimate: number;
    };
  };
};