import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Bot, FolderGit2, GitBranch, Play, ShieldCheck, Sparkles, UserCheck, Users, Workflow, X } from 'lucide-react';
import { fetchAPI } from '../api';
import type { AuthUser, BotAgent, Project, Requirement, WorkflowRun, WorkflowTemplate } from '../types';
import { parseTemplateGraph, resolveBotForNode } from '../utils/workflow';

interface LaunchGroupModalProps {
  open: boolean;
  activeScope?: 'PERSONAL' | 'TEAM';
  defaultProjectUid?: string;
  teamUsers?: AuthUser[];
  currentUser?: AuthUser | null;
  projects: Project[];
  templates: WorkflowTemplate[];
  bots: BotAgent[];
  onClose: () => void;
  onLaunched: (req: Requirement, run?: WorkflowRun | null) => void;
}

export function LaunchGroupModal({
  open,
  activeScope = 'PERSONAL',
  defaultProjectUid,
  teamUsers = [],
  currentUser = null,
  projects,
  templates,
  bots,
  onClose,
  onLaunched,
}: LaunchGroupModalProps) {
  const [projectUid, setProjectUid] = useState(defaultProjectUid || projects[0]?.uid || '');
  const [templateUid, setTemplateUid] = useState(templates[0]?.uid || '');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<'HIGH' | 'MEDIUM' | 'LOW'>('MEDIUM');
  const [assigneeUid, setAssigneeUid] = useState(currentUser?.uid || '');
  const [reviewerUid, setReviewerUid] = useState('');
  const [submitting, setSubmitting] = useState<'run' | 'draft' | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const activeTeamUsers = useMemo(
    () => teamUsers.filter((u) => u.active !== false),
    [teamUsers],
  );
  const isTeam = activeScope === 'TEAM';

  useEffect(() => {
    if (!open) return;
    setErr(null);
    setProjectUid(defaultProjectUid || projects[0]?.uid || '');
    setTemplateUid((prev) => (prev && templates.some((t) => t.uid === prev) ? prev : templates[0]?.uid || ''));
    if (isTeam) {
      setAssigneeUid((prev) => {
        if (prev && activeTeamUsers.some((u) => u.uid === prev)) return prev;
        return currentUser?.uid || activeTeamUsers[0]?.uid || '';
      });
      setReviewerUid('');
    }
  }, [open, defaultProjectUid, projects, templates, isTeam, currentUser, activeTeamUsers]);

  const selectedProject = useMemo(
    () => projects.find((p) => p.uid === projectUid) || null,
    [projects, projectUid],
  );

  const primaryRepoPath = useMemo(
    () =>
      selectedProject?.repositories?.find((r) => r.primaryRepo)?.repoPath ||
      selectedProject?.repositories?.[0]?.repoPath ||
      selectedProject?.repoPath ||
      '',
    [selectedProject],
  );

  const selectedTemplate = useMemo(
    () => templates.find((t) => t.uid === templateUid) || templates[0] || null,
    [templates, templateUid],
  );

  const templateNodes = useMemo(
    () => parseTemplateGraph(selectedTemplate?.graphJson),
    [selectedTemplate],
  );

  if (!open) return null;

  const submitLaunch = async (autoStart: boolean) => {
    if (!title.trim() && !description.trim()) {
      setErr('请填写需求标题或需求描述');
      return;
    }
    if (isTeam && activeTeamUsers.length > 0 && !assigneeUid) {
      setErr('团队空间需求必须指定一位负责人');
      return;
    }
    if (submitting) return;
    setSubmitting(autoStart ? 'run' : 'draft');
    setErr(null);
    try {
      const res = await fetchAPI<{ requirement: Requirement; run?: WorkflowRun | null }>(
        '/api/v1/requirements/launch-group',
        {
          method: 'POST',
          body: JSON.stringify({
            scope: activeScope,
            projectUid,
            title: title.trim(),
            description: description.trim(),
            priority,
            assigneeUid: isTeam ? assigneeUid : undefined,
            reviewerUid: isTeam && reviewerUid ? reviewerUid : undefined,
            repoPath: primaryRepoPath,
            templateUid: selectedTemplate?.uid || '',
            autoStart,
            dryRun: false,
          }),
        },
      );
      setTitle('');
      setDescription('');
      onLaunched(res.requirement, res.run);
      onClose();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '创建需求失败');
    } finally {
      setSubmitting(null);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submitLaunch(true);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Sparkles size={15} />
            <strong>新建需求</strong>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={15} />
          </button>
        </div>

        <form className="dialog-body" onSubmit={handleSubmit}>
          {err && <div className="alert-strip">{err}</div>}

          <div className="field-row">
            <label className="field">
              <span>所属项目</span>
              <select className="select" value={projectUid} onChange={(e) => setProjectUid(e.target.value)}>
                {projects.map((p) => (
                  <option key={p.uid} value={p.uid}>
                    {p.name} ({p.code})
                  </option>
                ))}
              </select>
            </label>

            <label className="field" style={{ flex: 0.55 }}>
              <span>优先级</span>
              <select
                className="select"
                value={priority}
                onChange={(e) => setPriority(e.target.value as 'HIGH' | 'MEDIUM' | 'LOW')}
              >
                <option value="HIGH">高</option>
                <option value="MEDIUM">中</option>
                <option value="LOW">低</option>
              </select>
            </label>
          </div>

          {isTeam && (
            <div className="field-row">
              <label className="field">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <UserCheck size={12} /> 需求负责人 <em style={{ color: 'var(--red)', fontStyle: 'normal' }}>*</em>
                </span>
                <select
                  className="select"
                  value={assigneeUid}
                  onChange={(e) => setAssigneeUid(e.target.value)}
                  required={activeTeamUsers.length > 0}
                >
                  {activeTeamUsers.length === 0 ? (
                    <option value={currentUser?.uid || ''}>
                      {currentUser ? `${currentUser.displayName || currentUser.username} (我)` : '当前用户'}
                    </option>
                  ) : (
                    activeTeamUsers.map((u) => (
                      <option key={u.uid} value={u.uid}>
                        {u.displayName || u.username} (@{u.username})
                        {currentUser?.uid === u.uid ? ' · 我' : ''}
                      </option>
                    ))
                  )}
                </select>
              </label>

              <label className="field">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <Users size={12} /> 卡点审批人（可选）
                </span>
                <select
                  className="select"
                  value={reviewerUid}
                  onChange={(e) => setReviewerUid(e.target.value)}
                >
                  <option value="">不单独指定（负责人/维护者可审）</option>
                  {activeTeamUsers.map((u) => (
                    <option key={u.uid} value={u.uid}>
                      {u.displayName || u.username} (@{u.username})
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}

          {primaryRepoPath && (
            <div className="launch-repo-badge">
              <FolderGit2 size={12} />
              <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {primaryRepoPath}
              </span>
              {selectedProject?.baseBranch && (
                <span className="pill mono" style={{ marginLeft: 'auto', flexShrink: 0 }}>
                  <GitBranch size={10} /> {selectedProject.baseBranch}
                </span>
              )}
            </div>
          )}

          <label className="field">
            <span>需求标题</span>
            <input
              className="input"
              placeholder="例如：新增用户欢迎语接口并补充单元测试"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
              autoFocus
            />
          </label>

          <label className="field">
            <span>需求描述（将直接发给流程中的 Bot 执行）</span>
            <textarea
              className="textarea"
              rows={3}
              placeholder="写清目标接口、验收条件、边界情况或希望改动的模块..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>

          {/* Clean Template Picker + Read-only Flow Preview (no redundant bot dropdowns!) */}
          <div className="launch-template-card">
            <label className="field">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Workflow size={12} /> 流程模版（按模版内置的节点与 Bot 依次执行）
              </span>
              <select
                className="select"
                value={templateUid}
                onChange={(e) => setTemplateUid(e.target.value)}
              >
                {templates.map((t) => (
                  <option key={t.uid} value={t.uid}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>

            {templateNodes.length > 0 && (
              <div className="launch-flow-preview">
                {templateNodes.map((node, idx) => {
                  const boundBot = node.type === 'ai' ? resolveBotForNode(node, bots) : null;
                  return (
                    <React.Fragment key={node.key}>
                      <div className={`launch-flow-step is-${node.type}`}>
                        <span className="launch-step-num">{idx + 1}</span>
                        <div style={{ minWidth: 0 }}>
                          <div className="launch-step-name">{node.name}</div>
                          <div className="launch-step-sub">
                            {node.type === 'ai' ? (
                              <>
                                <Bot size={10} /> {boundBot?.name || node.role || 'AI'}
                              </>
                            ) : node.type === 'human_gate' ? (
                              <>
                                <ShieldCheck size={10} /> 人工确认
                              </>
                            ) : node.type === 'parallel' ? (
                              <span>并行 {node.branches?.length || 0} 分支</span>
                            ) : (
                              <span>自动门禁</span>
                            )}
                          </div>
                        </div>
                      </div>
                      {idx < templateNodes.length - 1 && <ArrowRight size={12} className="muted" style={{ flexShrink: 0 }} />}
                    </React.Fragment>
                  );
                })}
              </div>
            )}
          </div>

          <div className="dialog-foot">
            <button type="button" className="btn" onClick={onClose} disabled={submitting !== null}>
              取消
            </button>
            <button
              type="button"
              className="btn"
              disabled={submitting !== null}
              onClick={() => submitLaunch(false)}
            >
              {submitting === 'draft' ? '创建中...' : '仅建群暂不运行'}
            </button>
            <button type="submit" className="btn btn-ink" disabled={submitting !== null}>
              <Play size={12} />
              {submitting === 'run' ? '正在启动...' : '创建并启动流程'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
