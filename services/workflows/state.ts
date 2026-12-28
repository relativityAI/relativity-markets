/** Zod schemas for every structured output the workflow produces. */
import { z } from "zod";
import { VERDICTS } from "../harness/report/verdict.js";

/** Five-band verdict — the app's own scale (report/verdict.ts). */
export const RatingSchema = z.object({
  verdict: z.enum(VERDICTS),
});
export type Rating = z.infer<typeof RatingSchema>;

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
  kind: z.enum(["report", "table", "rating"]),
  title: z.string(),
  nodeId: z.string(),
  uri: z.string(),
  mimeType: z.string(),
  nodeRunId: z.string().optional(),
});
export type ArtifactZod = z.infer<typeof ArtifactSchema>;
