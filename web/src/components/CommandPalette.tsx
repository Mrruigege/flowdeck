import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Bot,
  Clock,
  FolderGit2,
  Home,
  MessageSquare,
  Moon,
  Plug,
  Plus,
  Search,
  Sparkles,
  Sun,
  Workflow,
  Zap,
} from 'lucide-react';
import type { BotAgent, ChatSession, Project, Requirement, WorkflowTemplate } from '../types';
import type { PersonalNavTab } from './HomeOverview';

interface PaletteEntry {
  id: string;
  group: string;
  title: string;
  subtitle?: string;
  keywords: string;
  icon: React.ReactNode;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  theme: 'dark' | 'light';
  projects: Project[];
  requirements: Requirement[];
  chatSessions: ChatSession[];
  bots: BotAgent[];
  templates: WorkflowTemplate[];
  onNavigate: (tab: PersonalNavTab) => void;
  onOpenProject: (projectUid: string, reqUid?: string) => void;
  onOpenChatSession: (sessionUid: string) => void;
  onLaunchGroup: (projectUid?: string) => void;
  onAddProject: () => void;
  onToggleTheme: () => void;
}

export function CommandPalette({
  open,
  onClose,
  theme,
  projects,
  requirements,
  chatSessions,
  bots,
  templates,
  onNavigate,
  onOpenProject,
  onOpenChatSession,
  onLaunchGroup,
  onAddProject,
  onToggleTheme,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIdx(0);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const entries = useMemo<PaletteEntry[]>(() => {
    const list: PaletteEntry[] = [
      // Quick actions
      {
        id: 'act-launch-group',
        group: '快捷操作',
        title: '发起新需求群',
        subtitle: '拉起多 Agent 协作需求群与流程模板',
        keywords: 'new requirement launch group 发起 需求',
        icon: <Plus size={14} color="var(--accent)" />,
        run: () => onLaunchGroup(projects[0]?.uid),
      },
      {
        id: 'act-new-chat',
        group: '快捷操作',
        title: '新建 Agent 对话',
        subtitle: '与任意本地 CLI / ACP / API 机器人开启持久化对话',
        keywords: 'chat agent conversation 新建 对话',
        icon: <MessageSquare size={14} color="var(--cyan)" />,
        run: () => {
          onOpenChatSession('__new__');
        },
      },
      {
        id: 'act-add-proj',
        group: '快捷操作',
        title: '添加本地项目',
        subtitle: '绑定本机 Git 仓库目录',
        keywords: 'add project git repo 添加 项目',
        icon: <FolderGit2 size={14} color="var(--green)" />,
        run: () => onAddProject(),
      },
      {
        id: 'act-theme',
        group: '快捷操作',
        title: theme === 'dark' ? '切换为浅色主题' : '切换为深色主题',
        subtitle: '即时切换界面外观',
        keywords: 'theme dark light 主题 浅色 深色',
        icon: theme === 'dark' ? <Sun size={14} color="var(--amber)" /> : <Moon size={14} color="var(--violet)" />,
        run: () => onToggleTheme(),
      },

      // Views
      { id: 'nav-overview', group: '工作台导航', title: '个人概览', keywords: 'overview home 概览 首页', icon: <Home size={14} />, run: () => onNavigate('overview') },
      { id: 'nav-projects', group: '工作台导航', title: '我的项目', keywords: 'projects repo 项目', icon: <FolderGit2 size={14} />, run: () => onNavigate('projects') },
      { id: 'nav-chat', group: '工作台导航', title: 'Agent 对话', keywords: 'chat agent 对话', icon: <MessageSquare size={14} />, run: () => onNavigate('chat') },
      { id: 'nav-automations', group: '工作台导航', title: '定时任务', keywords: 'cron schedule autopilot automation 定时 自动化', icon: <Clock size={14} />, run: () => onNavigate('automations') },
      { id: 'nav-usage', group: '工作台导航', title: '用量监控', subtitle: 'Token 消耗、成本估算、调用耗时与 MCP 健康度', keywords: 'usage token monitor analytics cost metrics 用量 监控 消耗 统计', icon: <BarChart3 size={14} />, run: () => onNavigate('usage') },
      { id: 'nav-bots', group: '工作台导航', title: '我的 BOTS', keywords: 'bots agents cli acp 机器人', icon: <Bot size={14} />, run: () => onNavigate('bots') },
      { id: 'nav-pipelines', group: '工作台导航', title: '流程模版', keywords: 'pipelines workflow templates 流程 模板', icon: <Workflow size={14} />, run: () => onNavigate('pipelines') },
      { id: 'nav-mcp', group: '工作台导航', title: 'MCP 中心', keywords: 'mcp servers tools http 中心', icon: <Plug size={14} />, run: () => onNavigate('mcp') },
      { id: 'nav-skills', group: '工作台导航', title: 'SKILLS', keywords: 'skills 技能', icon: <Sparkles size={14} />, run: () => onNavigate('skills') },
      { id: 'nav-memories', group: '工作台导航', title: '规范记忆', keywords: 'memories rules 规范 记忆', icon: <BookOpen size={14} />, run: () => onNavigate('memories') },
    ];

    for (const p of projects) {
      list.push({
        id: `proj-${p.uid}`,
        group: '项目',
        title: p.name,
        subtitle: p.repoPath || p.description || '本地项目',
        keywords: `${p.name} ${p.repoPath || ''} ${p.description || ''}`,
        icon: <FolderGit2 size={14} color="var(--accent)" />,
        run: () => onOpenProject(p.uid),
      });
    }

    for (const r of requirements.slice(0, 30)) {
      list.push({
        id: `req-${r.uid}`,
        group: '需求群聊',
        title: r.title,
        subtitle: `${r.code || r.uid} · ${r.status}`,
        keywords: `${r.title} ${r.code || ''} ${r.description || ''}`,
        icon: <Zap size={14} color="var(--amber)" />,
        run: () => onOpenProject(r.projectUid || projects[0]?.uid || '', r.uid),
      });
    }

    for (const cs of chatSessions.slice(0, 30)) {
      list.push({
        id: `chat-${cs.uid}`,
        group: 'Agent 对话记录',
        title: cs.title || '未命名对话',
        subtitle: cs.summary ? `${cs.summary} · ${cs.botName}` : `${cs.botName} · ${cs.messageCount} 条消息`,
        keywords: `${cs.title} ${cs.summary || ''} ${cs.botName}`,
        icon: <MessageSquare size={14} color="var(--cyan)" />,
        run: () => onOpenChatSession(cs.uid),
      });
    }

    for (const b of bots) {
      list.push({
        id: `bot-${b.uid}`,
        group: '我的 BOTS',
        title: b.name,
        subtitle: `@${b.roleKey} · ${b.provider || b.executorKind}${b.model ? ` / ${b.model}` : ''}`,
        keywords: `${b.name} ${b.roleKey} ${b.provider || ''} ${b.model || ''}`,
        icon: <Bot size={14} color="var(--violet)" />,
        run: () => onNavigate('bots'),
      });
    }

    for (const t of templates) {
      list.push({
        id: `tpl-${t.uid}`,
        group: '流程模版',
        title: t.name,
        subtitle: t.description || t.uid,
        keywords: `${t.name} ${t.uid} ${t.description || ''}`,
        icon: <Workflow size={14} color="var(--green)" />,
        run: () => onNavigate('pipelines'),
      });
    }

    return list;
  }, [projects, requirements, chatSessions, bots, templates, theme, onNavigate, onOpenProject, onOpenChatSession, onLaunchGroup, onAddProject, onToggleTheme]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries.slice(0, 20);
    const tokens = q.split(/\s+/).filter(Boolean);
    return entries
      .filter((e) => {
        const hay = `${e.title} ${e.subtitle || ''} ${e.keywords} ${e.group}`.toLowerCase();
        return tokens.every((tk) => hay.includes(tk));
      })
      .slice(0, 30);
  }, [entries, query]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  if (!open) return null;

  const execSelected = (idx: number) => {
    const item = filtered[idx];
    if (!item) return;
    onClose();
    item.run();
  };

  return (
    <div className="modal-backdrop cmdk-backdrop" onClick={onClose}>
      <div className="cmdk-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="cmdk-input-row">
          <Search size={15} className="muted" />
          <input
            ref={inputRef}
            className="cmdk-input"
            placeholder="搜索项目、需求群、Agent 对话、Bot、流程或快捷操作..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIdx((i) => (filtered.length ? (i + 1) % filtered.length : 0));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIdx((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                execSelected(selectedIdx);
              }
            }}
          />
          <kbd className="cmdk-kbd">ESC</kbd>
        </div>

        <div className="cmdk-list">
          {filtered.length === 0 ? (
            <div className="muted" style={{ textAlign: 'center', padding: '26px 12px', fontSize: 12.5 }}>
              未找到匹配项
            </div>
          ) : (
            filtered.map((item, idx) => {
              const showGroup = idx === 0 || filtered[idx - 1].group !== item.group;
              return (
                <React.Fragment key={item.id}>
                  {showGroup && <div className="cmdk-group">{item.group}</div>}
                  <button
                    type="button"
                    className={`cmdk-item ${idx === selectedIdx ? 'active' : ''}`}
                    onMouseEnter={() => setSelectedIdx(idx)}
                    onClick={() => execSelected(idx)}
                  >
                    <span className="cmdk-item-icon">{item.icon}</span>
                    <div className="cmdk-item-text">
                      <strong>{item.title}</strong>
                      {item.subtitle && <span className="cmdk-item-sub">{item.subtitle}</span>}
                    </div>
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>

        <div className="cmdk-foot muted">
          <span>↑↓ 选择</span>
          <span>↵ 打开</span>
          <span>ESC 关闭</span>
        </div>
      </div>
    </div>
  );
}
