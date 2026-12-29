/** Node type registry — add a type here and definitions can use it. */
import type { NodeType } from "./types.js";
import { agentNode } from "./agent.js";
import { tableNode } from "./table.js";
import { ratingNode } from "./rating.js";
import { ratingsNode } from "./ratings.js";
import { reportNode } from "./report.js";

// `any` at the boundary: each node type carries its own config schema, and
// the executor's ctx is contravariant in it — the registry is the one place
// the concrete schemas meet.
export const NODE_TYPES: Record<string, NodeType<any>> = {
  agent: agentNode,
  table: tableNode,
  rating: ratingNode,
  ratings: ratingsNode,
  report: reportNode,
};
