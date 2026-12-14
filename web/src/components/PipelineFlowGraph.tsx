import React, { useMemo } from 'react';
import { ArrowRight, Bot, GitBranch, RotateCcw, ShieldCheck, Terminal } from 'lucide-react';
import type { StageExecution } from '../types';

interface GraphNode {
  key: string;
  name?: string;
  type: 'ai' | 'auto_gate' | 'human_gate' | 'parallel' | string;
  role?: string;
  cmd?: string;
  captureDiff?: boolean;
  maxRetries?: number;
  retryTarget?: string;
  rejectTarget?: string;
  branches?: GraphNode[];
}

interface PipelineFlowGraphProps {
  graphJson: string;
  stages?: StageExecution[];
}

export function PipelineFlowGraph({ graphJson, stages = [] }: PipelineFlowGraphProps) {
  const nodes = useMemo<GraphNode[]>(() => {
    try {
      const parsed = JSON.parse(graphJson) as { nodes?: GraphNode[] };
      return parsed.nodes || [];
    } catch {
      return [];
    }
  }, [graphJson]);

  const latestByKey = useMemo(() => {
    const map = new Map<string, StageExecution>();
    for (const s of stages) {
      map.set(s.nodeKey, s);
    }
    return map;
  }, [stages]);

  const renderSingleNode = (n: GraphNode) => {
    const exec = latestByKey.get(n.key);
    const statusCls = exec ? `is-${exec.status.toLowerCase()}` : '';
    return (
      <div key={n.key} className={`flow-node is-${n.type} ${statusCls}`}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 600, fontSize: 12 }}>
            {n.type === 'human_gate' ? (
              <ShieldCheck size={13} />
            ) : n.type === 'auto_gate' ? (
              <Terminal size={13} />
            ) : (
              <Bot size={13} />
            )}
            {n.name || n.key}
          </span>
          {exec && (
            <span
              className={`pill ${
                exec.status === 'COMPLETED'
                  ? 'is-green'
                  : exec.status === 'RUNNING'
                  ? 'is-blue'
                  : exec.status === 'WAITING_APPROVAL'
                  ? 'is-amber'
                  : exec.status === 'FAILED' || exec.status === 'REJECTED'
                  ? 'is-red'
                  : ''
              }`}
            >
              #{exec.attempt} {exec.status}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', fontSize: 11 }} className="muted">
          <span className="mono">{n.type}</span>
          {n.role && <span className="mono">role:{n.role}</span>}
          {n.captureDiff && <span className="pill is-cyan">Diff</span>}
          {n.maxRetries ? (
            <span className="pill is-amber">
              <RotateCcw size={10} /> retry→{n.retryTarget || 'implement'} (×{n.maxRetries})
            </span>
          ) : null}
          {n.rejectTarget && (
            <span className="pill is-red">
              <RotateCcw size={10} /> reject→{n.rejectTarget}
            </span>
          )}
        </div>
      </div>
    );
  };

  if (nodes.length === 0) {
    return <div className="empty-state">无法解析流程模板 Graph JSON</div>;
  }

  return (
    <div className="flow-graph-wrap">
      {nodes.map((node, i) => (
        <React.Fragment key={node.key}>
          {i > 0 && <ArrowRight size={15} className="flow-arrow" />}
          {node.type === 'parallel' ? (
            <div className="flow-node is-parallel-box">
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, fontWeight: 600, color: 'var(--cyan)' }}>
                <GitBranch size={12} /> 并行 Fan-out / Fan-in：{node.name || node.key}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {(node.branches || []).map((b) => renderSingleNode(b))}
              </div>
            </div>
          ) : (
            renderSingleNode(node)
          )}
        </React.Fragment>
      ))}
    </div>
  );
}
