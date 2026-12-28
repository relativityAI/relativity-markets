/** Node type registry — add a type here and definitions can use it. */
import type { NodeType } from "./types.js";
import { agentNode } from "./agent.js";
import { tableNode } from "./table.js";
import { ratingNode } from "./rating.js";
import { reportNode } from "./report.js";

export const NODE_TYPES: Record<string, NodeType> = {
  agent: agentNode,
  table: tableNode,
  rating: ratingNode,
  report: reportNode,
};
