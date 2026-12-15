import React from 'react';
import { ArrowRight, BookOpen, Bot, Plug, Sparkles, Workflow } from 'lucide-react';
import type { BotAgent, MemoryItem } from '../types';
import { MarketplaceView } from './MarketplaceView';
import { McpCenterView } from './McpCenterView';
import { SkillsCenterView } from './SkillsCenterView';

export type CapabilitySubTab = 'bots' | 'skills' | 'mcp' | 'memories';

interface AiCapabilitiesHubProps {
  activeTab: CapabilitySubTab;
  onChangeTab: (t: CapabilitySubTab) => void;
  bots: BotAgent[];
  memories: MemoryItem[];
  canWrite: boolean;
  onDataChanged: () => void;
  onGoPipelines: () => void;
}

export function AiCapabilitiesHub({
  activeTab,
  onChangeTab,
  bots,
  memories,
  canWrite,
  onDataChanged,
  onGoPipelines,
}: AiCapabilitiesHubProps) {
  return (
    <div className="hub-shell">
      {/* Compact Header explaining how Bots, Skills, MCP, and Memories work together */}
      <div className="hub-header">
        <div className="hub-tabs">
          <button
            type="button"
            className={`hub-tab ${activeTab === 'bots' ? 'active' : ''}`}
            onClick={() => onChangeTab('bots')}
          >
            <Bot size={14} /> 机器人池 <span className="hub-tab-count">{bots.length}</span>
          </button>
          <button
            type="button"
            className={`hub-tab ${activeTab === 'skills' ? 'active' : ''}`}
            onClick={() => onChangeTab('skills')}
          >
            <Sparkles size={14} /> Skills 技能
          </button>
          <button
            type="button"
            className={`hub-tab ${activeTab === 'mcp' ? 'active' : ''}`}
            onClick={() => onChangeTab('mcp')}
          >
            <Plug size={14} /> MCP 工具
          </button>
          <button
            type="button"
            className={`hub-tab ${activeTab === 'memories' ? 'active' : ''}`}
            onClick={() => onChangeTab('memories')}
          >
            <BookOpen size={14} /> 记忆规范 <span className="hub-tab-count">{memories.length}</span>
          </button>
        </div>

        <div className="hub-relation-hint">
          <span className="muted" style={{ fontSize: 11.5 }}>装配关系：</span>
          <span className="pill is-violet">机器人</span>
          <span className="muted">← 挂载</span>
          <span className="pill">Skills</span>
          <span className="muted">+</span>
          <span className="pill">MCP</span>
          <span className="muted">+</span>
          <span className="pill">记忆</span>
          <ArrowRight size={12} className="muted" />
          <button type="button" className="btn btn-xs" onClick={onGoPipelines}>
            <Workflow size={11} /> 去流程模板挂载
          </button>
        </div>
      </div>

      {/* Embedded active sub-module without nested scrollbars */}
      <div className="hub-body">
        {activeTab === 'bots' && (
          <MarketplaceView section="bots" bots={bots} memories={memories} canWrite={canWrite} onDataChanged={onDataChanged} />
        )}
        {activeTab === 'skills' && (
          <SkillsCenterView bots={bots} canWrite={canWrite} onDataChanged={onDataChanged} />
        )}
        {activeTab === 'mcp' && (
          <McpCenterView canWrite={canWrite} onDataChanged={onDataChanged} />
        )}
        {activeTab === 'memories' && (
          <MarketplaceView section="memories" bots={bots} memories={memories} canWrite={canWrite} onDataChanged={onDataChanged} />
        )}
      </div>
    </div>
  );
}
