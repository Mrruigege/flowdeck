import React, { useState } from 'react';
import { FolderGit2, GitBranch, Plus, Trash2, X } from 'lucide-react';
import { fetchAPI } from '../api';
import type { Project } from '../types';

interface ProjectsManageModalProps {
  open: boolean;
  defaultScope?: 'PERSONAL' | 'TEAM';
  projects: Project[];
  canWrite: boolean;
  onClose: () => void;
  onChanged: () => void;
}

export function ProjectsManageModal({
  open,
  defaultScope = 'TEAM',
  projects,
  canWrite,
  onClose,
  onChanged,
}: ProjectsManageModalProps) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [description, setDescription] = useState('');
  const [repoPath, setRepoPath] = useState('');
  const [baseBranch, setBaseBranch] = useState('main');
  const [projectRules, setProjectRules] = useState('');
  const [repoDraft, setRepoDraft] = useState<{ projectUid: string; name: string; repoPath: string; repoRole: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  if (!open) return null;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setErr(null);
    try {
      await fetchAPI('/api/v1/projects', {
        method: 'POST',
        body: JSON.stringify({
          scope: defaultScope,
          name: name.trim(),
          code: code.trim(),
          description: description.trim(),
          repoPath: repoPath.trim(),
          baseBranch: baseBranch.trim() || 'main',
          projectRules: projectRules.trim(),
        }),
      });
      setName('');
      setCode('');
      setDescription('');
      setRepoPath('');
      setProjectRules('');
      setCreating(false);
      onChanged();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '创建项目失败');
    }
  };

  const handleAddRepo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!repoDraft || !repoDraft.name.trim() || !repoDraft.repoPath.trim()) return;
    setErr(null);
    try {
      await fetchAPI(`/api/v1/projects/${repoDraft.projectUid}/repos`, {
        method: 'POST',
        body: JSON.stringify({
          name: repoDraft.name.trim(),
          repoPath: repoDraft.repoPath.trim(),
          repoRole: repoDraft.repoRole,
          primaryRepo: false,
        }),
      });
      setRepoDraft(null);
      onChanged();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '绑定仓库失败');
    }
  };

  const handleDeleteProject = async (uid: string) => {
    if (!window.confirm('确定删除该项目？（不会删除磁盘上的 Git 仓库）')) return;
    try {
      await fetchAPI(`/api/v1/projects/${uid}`, { method: 'DELETE' });
      onChanged();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '删除项目失败');
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-sheet modal-sheet-lg" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <FolderGit2 size={16} />
            <strong>项目空间管理（Projects & 多仓库）</strong>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            {canWrite && (
              <button type="button" className="btn btn-ink btn-xs" onClick={() => setCreating((v) => !v)}>
                <Plus size={12} /> {creating ? '收起新建' : '新建项目'}
              </button>
            )}
            <button type="button" className="icon-btn" onClick={onClose}>
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="dialog-body">
          {err && <div className="alert-strip">{err}</div>}

          {creating && canWrite && (
            <form className="panel-box" onSubmit={handleCreate}>
              <div className="field-row">
                <label className="field">
                  <span>项目名称</span>
                  <input className="input" placeholder="例如：订单中心" value={name} onChange={(e) => setName(e.target.value)} required />
                </label>
                <label className="field">
                  <span>项目标识 Code</span>
                  <input className="input mono" placeholder="order-center" value={code} onChange={(e) => setCode(e.target.value)} />
                </label>
              </div>
              <div className="field-row">
                <label className="field" style={{ flex: 2 }}>
                  <span>主仓库路径 / Remote URL</span>
                  <input className="input mono" placeholder="/path/to/repo 或 https://github.com/..." value={repoPath} onChange={(e) => setRepoPath(e.target.value)} />
                </label>
                <label className="field" style={{ flex: 0.7 }}>
                  <span>默认主干分支</span>
                  <input className="input mono" value={baseBranch} onChange={(e) => setBaseBranch(e.target.value)} />
                </label>
              </div>
              <label className="field">
                <span>项目简介</span>
                <input className="input" placeholder="一句话说明项目业务边界" value={description} onChange={(e) => setDescription(e.target.value)} />
              </label>
              <label className="field">
                <span>项目级规范 Rules（自动注入到该项目下所有需求群聊与 Agent 提示词）</span>
                <textarea className="textarea" rows={3} placeholder="例如：Spring Boot 3 + MyBatis，禁止在 Controller 层写 SQL..." value={projectRules} onChange={(e) => setProjectRules(e.target.value)} />
              </label>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn btn-xs" onClick={() => setCreating(false)}>取消</button>
                <button type="submit" className="btn btn-ink btn-xs">保存项目</button>
              </div>
            </form>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {projects.map((p) => (
              <div key={p.uid} className="panel-box">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <strong style={{ fontSize: 13.5 }}>{p.name}</strong>
                      <span className="pill mono">{p.code}</span>
                      <span className="pill">{p.scope}</span>
                      <span className="pill mono"><GitBranch size={10} /> {p.baseBranch}</span>
                    </div>
                    {p.description && <div className="muted" style={{ marginTop: 4 }}>{p.description}</div>}
                    {p.repoPath && <div className="muted mono" style={{ marginTop: 3, fontSize: 11 }}>{p.repoPath}</div>}
                  </div>
                  {canWrite && (
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => setRepoDraft({ projectUid: p.uid, name: '', repoPath: '', repoRole: 'BACKEND' })}
                      >
                        <Plus size={11} /> 绑仓库
                      </button>
                      <button type="button" className="btn btn-xs btn-danger" onClick={() => handleDeleteProject(p.uid)}>
                        <Trash2 size={11} />
                      </button>
                    </div>
                  )}
                </div>

                {p.repositories && p.repositories.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                    {p.repositories.map((r) => (
                      <span key={r.uid} className="pill mono">
                        {r.name} ({r.repoRole}) · {r.baseBranch}
                      </span>
                    ))}
                  </div>
                )}

                {repoDraft?.projectUid === p.uid && (
                  <form onSubmit={handleAddRepo} style={{ display: 'flex', gap: 6, marginTop: 8, alignItems: 'center' }}>
                    <input
                      className="input"
                      placeholder="仓库名"
                      value={repoDraft.name}
                      onChange={(e) => setRepoDraft({ ...repoDraft, name: e.target.value })}
                      required
                    />
                    <input
                      className="input mono"
                      placeholder="仓库路径或 Git URL"
                      value={repoDraft.repoPath}
                      onChange={(e) => setRepoDraft({ ...repoDraft, repoPath: e.target.value })}
                      required
                    />
                    <select
                      className="select"
                      style={{ width: 120 }}
                      value={repoDraft.repoRole}
                      onChange={(e) => setRepoDraft({ ...repoDraft, repoRole: e.target.value })}
                    >
                      <option value="BACKEND">BACKEND</option>
                      <option value="FRONTEND">FRONTEND</option>
                      <option value="FULLSTACK">FULLSTACK</option>
                      <option value="GENERAL">GENERAL</option>
                    </select>
                    <button type="submit" className="btn btn-ink btn-xs">绑定</button>
                    <button type="button" className="btn btn-xs" onClick={() => setRepoDraft(null)}>取消</button>
                  </form>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
