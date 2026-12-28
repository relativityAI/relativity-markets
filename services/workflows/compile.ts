/** Compiler — validates a definition, returns the parsed pieces. */
import { parseWorkflowDef, type WorkflowDef } from "./dsl.js";
import { collectRefs } from "./refs.js";
import { NODE_TYPES } from "./nodes/registry.js";
import type { NodeType } from "./nodes/types.js";

export interface CompiledNode {
  name: string;
  type: NodeType;
  config: unknown;
}

export interface CompiledWorkflow {
  def: WorkflowDef;
  nodes: CompiledNode[];
}

/** Validate a definition and return its parsed nodes. Throws on error. */
export function compileWorkflow(raw: unknown): CompiledWorkflow {
  const def = parseWorkflowDef(raw);
  const nodeNames = new Set(def.nodes.map((n) => n.name));
  const nodes: CompiledNode[] = [];

  for (const node of def.nodes) {
    const type = NODE_TYPES[node.function];
    if (!type) {
      throw new Error(`workflow "${def.slug}": unknown node type "${node.function}" on node "${node.name}"`);
    }
    const config = type.configSchema.parse(node);
    for (const ref of collectRefs(config)) {
      const m = ref.match(/^\$nodes\.([A-Za-z0-9_]+)\./);
      if (m && !nodeNames.has(m[1])) {
        throw new Error(`workflow "${def.slug}": node "${node.name}" references unknown node "${m[1]}"`);
      }
    }
    nodes.push({ name: node.name, type, config });
  }

  for (const edge of def.edges) {
    if (edge.source !== "START" && !nodeNames.has(edge.source)) {
      throw new Error(`workflow "${def.slug}": edge source "${edge.source}" not found`);
    }
    if (edge.target !== "END" && !nodeNames.has(edge.target)) {
      throw new Error(`workflow "${def.slug}": edge target "${edge.target}" not found`);
    }
  }

  return { def, nodes };
}
