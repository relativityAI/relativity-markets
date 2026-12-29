/** Zod schemas for every structured output the workflow produces. */
import { z } from "zod";

/** One rating: a 0–10 score plus the reasoning behind it. No band words —
 *  the stars and the donut are drawn from the number. */
export const RatingSchema = z.object({
  score: z.number().min(0).max(10),
  rationale: z.string().min(1),
});
export type Rating = z.infer<typeof RatingSchema>;

/** Every subject in one document rated — the list the feed turns into cards. */
export const RatingEntrySchema = z.object({
  /** Exactly how the subject is named in the document (ticker or name). */
  subject: z.string().min(1).max(160),
  kind: z.enum(["stock", "industry"]),
  score: z.number().min(0).max(10),
  rationale: z.string().min(1),
});
export const RatingsSchema = z.object({
  ratings: z.array(RatingEntrySchema).min(1).max(60),
});
export type Ratings = z.infer<typeof RatingsSchema>;
export type RatingEntry = z.infer<typeof RatingEntrySchema>;

/** A dynamic table — the extraction model decides columns and rows. */
export const TableSchema = z.object({
  title: z.string(),
  columns: z.array(z.string().min(1).max(120)).min(1).max(30),
  rows: z.array(z.array(z.string().max(300))).max(60),
});
export type Table = z.infer<typeof TableSchema>;

/** Artifact record — what the state accumulates. */
export const ArtifactSchema = z.object({
  id: z.string(),
  kind: z.enum(["report", "table", "rating", "ratings"]),
  title: z.string(),
  nodeId: z.string(),
  uri: z.string(),
  mimeType: z.string(),
  nodeRunId: z.string().optional(),
});
export type ArtifactZod = z.infer<typeof ArtifactSchema>;
