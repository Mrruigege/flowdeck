import type { BotAgent, GraphNode } from '../types';

export function parseTemplateGraph(graphJson?: string): GraphNode[] {
  if (!graphJson) return [];
  try {
    const parsed = JSON.parse(graphJson) as { nodes?: GraphNode[] };
    if (Array.isArray(parsed.nodes)) {
      return parsed.nodes.map((n, i) => ({
        ...n,
        key: n.key || `stage_${i + 1}`,
        name: n.name || n.key || `阶段 ${i + 1}`,
        type: (['ai', 'auto_gate', 'human_gate', 'parallel'].includes(n.type) ? n.type : 'ai') as GraphNode['type'],
        branches: Array.isArray(n.branches)
          ? n.branches.map((b, bi) => ({
              ...b,
              key: b.key || `branch_${bi + 1}`,
              name: b.name || b.key || `分支 ${bi + 1}`,
              type: (b.type === 'auto_gate' ? 'auto_gate' : 'ai') as GraphNode['type'],
            }))
          : undefined,
      }));
    }
  } catch {
    // ignore invalid json
  }
  return [];
}

export function flattenAINodes(nodes: GraphNode[]): GraphNode[] {
  const out: GraphNode[] = [];
  for (const n of nodes) {
    if (n.type === 'ai') out.push(n);
    if (n.type === 'parallel' && Array.isArray(n.branches)) {
      for (const b of n.branches) {
        if (b.type === 'ai') out.push(b);
      }
    }
  }
  return out;
}

export function resolveBotForNode(
  node: GraphNode,
  bots: BotAgent[],
  overrides?: Record<string, string>,
): BotAgent | null {
  const overrideUid = overrides?.[node.key]?.trim();
  if (overrideUid) {
    const found = bots.find((b) => b.uid === overrideUid);
    if (found) return found;
  }
  if (node.botUid) {
    const found = bots.find((b) => b.uid === node.botUid);
    if (found) return found;
  }
  if (node.role) {
    const personal = bots.find((b) => b.roleKey === node.role && b.scope === 'PERSONAL' && b.enabled);
    if (personal) return personal;
    const matched = bots.find((b) => b.roleKey === node.role && b.enabled);
    if (matched) return matched;
  }
  return bots.find((b) => b.enabled) || bots[0] || null;
}

export function executorMeta(kind?: string): { label: string; short: string; cls: string; isLocal: boolean } {
  switch (kind) {
    case 'local_cli':
      return { label: '本机 CLI', short: '本地', cls: 'is-cyan', isLocal: true };
    case 'remote_runner':
      return { label: '本地 Runner', short: 'Runner', cls: 'is-cyan', isLocal: true };
    case 'local_ollama':
      return { label: '本机 Ollama', short: 'Ollama', cls: 'is-green', isLocal: true };
    case 'builtin_api':
    default:
      return { label: '云端 API', short: '云端', cls: 'is-violet', isLocal: false };
  }
}

export function botAvatarColor(roleOrName?: string): string {
  const key = (roleOrName || '').toLowerCase();
  if (key.includes('pmo') || key.includes('arch') || key.includes('设计')) return '#7c3aed';
  if (key.includes('dev') || key.includes('coder') || key.includes('研发')) return '#2563eb';
  if (key.includes('qa') || key.includes('codex') || key.includes('测') || key.includes('审')) return '#0891b2';
  if (key.includes('ops') || key.includes('jenkins') || key.includes('部署')) return '#d97706';
  return '#4f46e5';
}
