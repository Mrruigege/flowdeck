import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, Eye, EyeOff, KeyRound, Plus, ShieldCheck, Trash2, X } from 'lucide-react';
import { fetchAPI } from '../api';
import type { MCPHttpGroup } from '../types';

interface McpHttpGroupConfigModalProps {
  open: boolean;
  group: MCPHttpGroup | null; // null => create new group
  onClose: () => void;
  onSaved: (saved: MCPHttpGroup) => void;
}

interface VarDraftRow {
  key: string;
  value: string;
  existingHint?: string;
  isNew?: boolean;
}

export function McpHttpGroupConfigModal({ open, group, onClose, onSaved }: McpHttpGroupConfigModalProps) {
  const isNew = !group;
  const [slug, setSlug] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [description, setDescription] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [authType, setAuthType] = useState<'none' | 'bearer' | 'basic' | 'api_key'>('none');
  const [authHeaderName, setAuthHeaderName] = useState('');
  const [authUsername, setAuthUsername] = useState('');
  const [authSecret, setAuthSecret] = useState('');
  const [clearAuthSecret, setClearAuthSecret] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  const [headersJson, setHeadersJson] = useState('');
  const [varRows, setVarRows] = useState<VarDraftRow[]>([]);
  const [deletedVarKeys, setDeletedVarKeys] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErr(null);
    setShowSecret(false);
    setClearAuthSecret(false);
    setAuthSecret('');
    setDeletedVarKeys([]);
    if (group) {
      setSlug(group.slug);
      setDisplayName(group.displayName || group.slug);
      setDescription(group.description || '');
      setBaseUrl(group.baseUrl || '');
      const at = (group.authType || 'none').toLowerCase();
      setAuthType(at === 'bearer' || at === 'basic' || at === 'api_key' ? at : 'none');
      setAuthHeaderName(group.authHeaderName || (at === 'api_key' ? 'X-API-Key' : 'Authorization'));
      setAuthUsername(group.authUsername || '');
      setHeadersJson(group.headersJson || '');

      const rows: VarDraftRow[] = (group.variableKeys || []).map((k) => ({
        key: k,
        value: '',
        existingHint: group.variableHints?.[k] || '••••',
      }));
      setVarRows(rows);
    } else {
      setSlug('');
      setDisplayName('');
      setDescription('');
      setBaseUrl('');
      setAuthType('bearer');
      setAuthHeaderName('Authorization');
      setAuthUsername('');
      setHeadersJson('');
      setVarRows([]);
    }
  }, [open, group]);

  if (!open) return null;

  const ensureVarRow = (varKey: string) => {
    setDeletedVarKeys((prev) => prev.filter((k) => k !== varKey));
    setVarRows((prev) => {
      if (prev.some((r) => r.key === varKey)) return prev;
      return [...prev, { key: varKey, value: '', isNew: true }];
    });
  };

  const removeVarRow = (idx: number) => {
    const row = varRows[idx];
    if (row?.existingHint && row.key) {
      setDeletedVarKeys((prev) => (prev.includes(row.key) ? prev : [...prev, row.key]));
    }
    setVarRows((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetSlug = (isNew ? slug : group!.slug).trim().toLowerCase();
    if (!targetSlug) {
      setErr('请输入服务分组英文标识（如 jenkins、jira、crm）');
      return;
    }
    if (headersJson.trim()) {
      try {
        JSON.parse(headersJson.trim());
      } catch {
        setErr('公共 Headers JSON 格式无效，请检查');
        return;
      }
    }

    const setVariables: Record<string, string> = {};
    for (const r of varRows) {
      const k = r.key.trim();
      const v = r.value.trim();
      if (k && v) {
        setVariables[k] = v;
      }
    }

    setSaving(true);
    setErr(null);
    try {
      const payload = {
        slug: targetSlug,
        displayName: displayName.trim() || targetSlug,
        description: description.trim(),
        baseUrl: baseUrl.trim(),
        authType,
        authHeaderName:
          authType === 'api_key'
            ? authHeaderName.trim() || 'X-API-Key'
            : authType === 'none'
              ? ''
              : authHeaderName.trim() || 'Authorization',
        authUsername: authType === 'basic' ? authUsername.trim() : '',
        authSecret: authSecret.trim() || undefined,
        clearAuthSecret,
        headersJson: headersJson.trim(),
        setVariables,
        deleteVariables: deletedVarKeys,
      };
      const saved = await fetchAPI<MCPHttpGroup>(
        isNew ? '/api/v1/mcp/http-groups' : `/api/v1/mcp/http-groups/${encodeURIComponent(targetSlug)}`,
        {
          method: isNew ? 'POST' : 'PUT',
          body: JSON.stringify(payload),
        },
      );
      onSaved(saved);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '保存分组配置失败');
    } finally {
      setSaving(false);
    }
  };

  const missingVars = group?.missingVariables || [];
  const requiredVars = group?.requiredVariables || [];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-sheet modal-sheet-lg" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <KeyRound size={15} style={{ color: 'var(--accent)' }} />
            <strong>
              {isNew ? '新建 HTTP 服务分组' : `服务分组鉴权与变量配置：${group.displayName} (${group.slug})`}
            </strong>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <form className="dialog-body" onSubmit={handleSubmit}>
          {err && <div className="alert-strip">{err}</div>}

          {/* Section 1: Basic Group Info */}
          <div className="inspector-section">
            <span className="inspector-section-title">1. 服务分组信息</span>
            <div className="field-row">
              {isNew && (
                <label className="field" style={{ flex: 0.7 }}>
                  <span>分组标识（英文）</span>
                  <input
                    className="input mono"
                    value={slug}
                    onChange={(e) => setSlug(e.target.value)}
                    placeholder="如 jenkins / jira / crm"
                    required
                  />
                </label>
              )}
              <label className="field">
                <span>服务显示名称</span>
                <input
                  className="input"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="如 Jenkins CI/CD"
                />
              </label>
              <label className="field" style={{ flex: 1.3 }}>
                <span>公共 Base URL（可选，相对路径接口自动拼接）</span>
                <input
                  className="input mono"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="http://42.193.21.128:8090"
                />
              </label>
            </div>
          </div>

          {/* Section 2: Unified Auth */}
          <div className="inspector-section">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span className="inspector-section-title">2. 统一鉴权方式（对本组全部接口生效）</span>
              {group?.hasAuthSecret && !clearAuthSecret && (
                <span className="pill is-green">
                  <ShieldCheck size={11} /> 已保存密钥 {group.authSecretHint}
                </span>
              )}
            </div>

            <div className="ws-pane-tabs">
              {(
                [
                  { id: 'none', label: '无需鉴权' },
                  { id: 'bearer', label: 'Bearer Token' },
                  { id: 'basic', label: 'Basic Auth（Jenkins 推荐）' },
                  { id: 'api_key', label: 'API Key / 自定义 Header' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`ws-tab ${authType === opt.id ? 'active' : ''}`}
                  onClick={() => {
                    setAuthType(opt.id);
                    if (opt.id === 'api_key' && (!authHeaderName || authHeaderName === 'Authorization')) {
                      setAuthHeaderName('X-API-Key');
                    } else if (opt.id === 'bearer' || opt.id === 'basic') {
                      setAuthHeaderName('Authorization');
                    }
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {authType === 'bearer' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="muted" style={{ fontSize: 11.5 }}>
                  网关会自动注入 <code>Authorization: Bearer &lt;Token&gt;</code>，并自动接管组内接口中未解析的 <code>Authorization</code> 占位符。
                </div>
                <label className="field">
                  <span>Bearer Token</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="input mono"
                      type={showSecret ? 'text' : 'password'}
                      value={authSecret}
                      onChange={(e) => {
                        setAuthSecret(e.target.value);
                        setClearAuthSecret(false);
                      }}
                      placeholder={
                        group?.hasAuthSecret && !clearAuthSecret
                          ? `已保存 (${group.authSecretHint})，留空保持不变，输入新值可覆盖`
                          : '粘贴你的 Bearer Token（无需加 Bearer 前缀）'
                      }
                    />
                    <button type="button" className="btn btn-xs" onClick={() => setShowSecret((v) => !v)} title="显示/隐藏">
                      {showSecret ? <EyeOff size={12} /> : <Eye size={12} />}
                    </button>
                    {group?.hasAuthSecret && !clearAuthSecret && (
                      <button type="button" className="btn btn-xs btn-danger" onClick={() => setClearAuthSecret(true)}>
                        清空
                      </button>
                    )}
                  </div>
                </label>
              </div>
            )}

            {authType === 'basic' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="muted" style={{ fontSize: 11.5, lineHeight: 1.5 }}>
                  自动执行 <code>Base64(用户名:密码/Token)</code> 并注入 <code>Authorization: Basic ...</code>。
                  <strong>Jenkins 用法</strong>：填你的 Jenkins 登录用户名 + Jenkins 右上角「个人设置 → API Token」生成的 Token 即可，无需手动 Base64 编码，组内所有 6 个 Jenkins 工具立即可用。
                </div>
                <div className="field-row">
                  <label className="field" style={{ flex: 0.85 }}>
                    <span>用户名（Username）</span>
                    <input
                      className="input mono"
                      value={authUsername}
                      onChange={(e) => setAuthUsername(e.target.value)}
                      placeholder="例如：admin"
                    />
                  </label>
                  <label className="field" style={{ flex: 1.15 }}>
                    <span>密码 / API Token</span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        className="input mono"
                        type={showSecret ? 'text' : 'password'}
                        value={authSecret}
                        onChange={(e) => {
                          setAuthSecret(e.target.value);
                          setClearAuthSecret(false);
                        }}
                        placeholder={
                          group?.hasAuthSecret && !clearAuthSecret
                            ? `已保存 (${group.authSecretHint})，留空保持不变`
                            : '粘贴 Jenkins API Token 或登录密码'
                        }
                      />
                      <button type="button" className="btn btn-xs" onClick={() => setShowSecret((v) => !v)} title="显示/隐藏">
                        {showSecret ? <EyeOff size={12} /> : <Eye size={12} />}
                      </button>
                      {group?.hasAuthSecret && !clearAuthSecret && (
                        <button type="button" className="btn btn-xs btn-danger" onClick={() => setClearAuthSecret(true)}>
                          清空
                        </button>
                      )}
                    </div>
                  </label>
                </div>
              </div>
            )}

            {authType === 'api_key' && (
              <div className="field-row">
                <label className="field" style={{ flex: 0.8 }}>
                  <span>Header 名称</span>
                  <input
                    className="input mono"
                    value={authHeaderName}
                    onChange={(e) => setAuthHeaderName(e.target.value)}
                    placeholder="X-API-Key"
                  />
                </label>
                <label className="field" style={{ flex: 1.2 }}>
                  <span>Header 值 / API Key</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="input mono"
                      type={showSecret ? 'text' : 'password'}
                      value={authSecret}
                      onChange={(e) => {
                        setAuthSecret(e.target.value);
                        setClearAuthSecret(false);
                      }}
                      placeholder={
                        group?.hasAuthSecret && !clearAuthSecret
                          ? `已保存 (${group.authSecretHint})，留空保持不变`
                          : '输入 API Key 值'
                      }
                    />
                    <button type="button" className="btn btn-xs" onClick={() => setShowSecret((v) => !v)}>
                      {showSecret ? <EyeOff size={12} /> : <Eye size={12} />}
                    </button>
                  </div>
                </label>
              </div>
            )}
          </div>

          {/* Section 3: ${VAR} Variable Injection */}
          <div className="inspector-section">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <span className="inspector-section-title">3. 环境变量注入（供接口 Header / URL / Body 中的 `${'{VAR}'}` 引用）</span>
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => setVarRows((prev) => [...prev, { key: '', value: '', isNew: true }])}
              >
                <Plus size={11} /> 添加变量
              </button>
            </div>

            {requiredVars.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 11.5 }}>
                <span className="muted">本组工具检测到的引用变量：</span>
                {requiredVars.map((vName) => {
                  const authConfiguredNow =
                    (authType === 'bearer' && (Boolean(authSecret.trim()) || (Boolean(group?.hasAuthSecret) && !clearAuthSecret))) ||
                    (authType === 'basic' && (Boolean(authUsername.trim()) || Boolean(authSecret.trim()) || (Boolean(group?.hasAuthSecret) && !clearAuthSecret)));
                  const coveredByAuthNow = authConfiguredNow && /auth|token|bearer|basic/i.test(vName);
                  const isMissing = missingVars.includes(vName) && !coveredByAuthNow;
                  return (
                    <button
                      key={vName}
                      type="button"
                      className={`pill mono ${isMissing ? 'is-amber' : 'is-green'}`}
                      style={{ cursor: 'pointer', border: 'none' }}
                      onClick={() => ensureVarRow(vName)}
                      title={
                        coveredByAuthNow
                          ? '已由上方统一鉴权自动接管，无需在此重复填写'
                          : isMissing
                            ? '点击添加到下方注入值'
                            : '已配置或已由上方统一鉴权覆盖'
                      }
                    >
                      {isMissing ? <AlertTriangle size={10} /> : <Check size={10} />}
                      {'${' + vName + '}'}
                      {coveredByAuthNow ? ' · 统一鉴权已接管（无需再填）' : isMissing ? ' · 点此注入' : ' · 已就绪'}
                    </button>
                  );
                })}
              </div>
            )}

            {varRows.length === 0 ? (
              <div className="muted" style={{ fontSize: 11.5 }}>
                暂无自定义变量。若工具的自定义请求头写了 <code>Authorization: Bearer {'${API_TOKEN}'}</code> 或 <code>Basic {'${JENKINS_BASIC_AUTH}'}</code>，可直接在上方配置「统一鉴权」，或点右侧「添加变量」注入对应键值。
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {varRows.map((row, idx) => (
                  <div key={idx} className="kv-table-row">
                    <input
                      className="input mono"
                      style={{ padding: '5px 8px', fontSize: 12 }}
                      value={row.key}
                      disabled={Boolean(row.existingHint)}
                      onChange={(e) =>
                        setVarRows((prev) => prev.map((x, i) => (i === idx ? { ...x, key: e.target.value } : x)))
                      }
                      placeholder="变量名（如 API_TOKEN 或 JENKINS_BASIC_AUTH）"
                    />
                    <input
                      className="input mono"
                      type="password"
                      style={{ padding: '5px 8px', fontSize: 12 }}
                      value={row.value}
                      onChange={(e) =>
                        setVarRows((prev) => prev.map((x, i) => (i === idx ? { ...x, value: e.target.value } : x)))
                      }
                      placeholder={
                        row.existingHint
                          ? `已注入 (${row.existingHint})，留空不变，输入新值可更新`
                          : '输入要注入的实际值（仅存在本机，接口不回显明文）'
                      }
                    />
                    <button type="button" className="btn btn-xs" onClick={() => removeVarRow(idx)} title="移除变量">
                      <Trash2 size={11} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Optional Shared Headers */}
          <details className="inspector-section" style={{ padding: '9px 12px' }}>
            <summary className="muted" style={{ fontSize: 11.5, cursor: 'pointer', listStyle: 'none' }}>
              高级：分组公共 Headers JSON（可选，对组内全部接口生效）
            </summary>
            <div style={{ marginTop: 8 }}>
              <textarea
                className="textarea mono"
                rows={3}
                value={headersJson}
                onChange={(e) => setHeadersJson(e.target.value)}
                placeholder='{"X-Tenant-Id": "prod", "Accept": "application/json"}'
              />
            </div>
          </details>

          <div className="dialog-foot">
            <button type="button" className="btn" onClick={onClose}>
              取消
            </button>
            <button type="submit" className="btn btn-ink" disabled={saving}>
              {saving ? '保存中...' : '保存分组配置'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
