import { z } from 'zod';

const identifierSchema = z.string().min(1);

/** A highlighted range in `text`, UTF-16 code units, `end` exclusive. */
export const snippetRangeSchema = z
  .strictObject({ start: z.number().int().nonnegative(), end: z.number().int().positive() })
  .refine(({ start, end }) => end > start);

/** Plain text plus structured highlight ranges. It is never markup. */
export const searchSnippetSchema = z
  .strictObject({
    text: z.string(),
    ranges: z.array(snippetRangeSchema),
    leadingEllipsis: z.boolean(),
    trailingEllipsis: z.boolean(),
  })
  .refine(({ text, ranges }) => ranges.every(({ end }) => end <= text.length));

export const searchHitSchema = z.strictObject({
  kind: z.enum(['title', 'user', 'assistant']),
  messageId: identifierSchema.optional(),
  turnId: identifierSchema.optional(),
  snippet: searchSnippetSchema,
});

export const searchResultSchema = z.strictObject({
  sessionId: identifierSchema,
  projectId: identifierSchema,
  projectName: identifierSchema,
  sessionTitle: z.string(),
  archived: z.boolean(),
  hits: z.array(searchHitSchema).min(1),
});

/** The response of `GET /search/sessions`. */
export const searchResponseSchema = z.strictObject({
  query: z.string(),
  mode: z.enum(['fts5', 'scan']),
  truncated: z.boolean(),
  results: z.array(searchResultSchema),
});

export type SnippetRange = z.infer<typeof snippetRangeSchema>;
export type SearchSnippet = z.infer<typeof searchSnippetSchema>;
export type SearchHit = z.infer<typeof searchHitSchema>;
export type SearchResult = z.infer<typeof searchResultSchema>;
export type SearchResponse = z.infer<typeof searchResponseSchema>;
