import React, { useState } from 'react';
import { Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { syncEngine } from '../services/syncEngine';
import type { GitHubIssue, GitHubLabel, RepoRecord } from '../types/github';
import { getDisplayLabels } from '../utils/priority';

interface LabelsViewProps {
  labels: GitHubLabel[];
  issues: GitHubIssue[];
  repos: RepoRecord[];
  activeRepo: string | 'all';
  onFilterByLabel: (labelName: string) => void;
}

const COLOR_PRESETS = ['5e6ad2', 'e5484d', 'f59e0b', '22c55e', '06b6d4', 'ec4899', 'a855f7', '64748b'];

export const LabelsView: React.FC<LabelsViewProps> = ({
  labels,
  issues,
  repos,
  activeRepo,
  onFilterByLabel,
}) => {
  const [search, setSearch] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [newRepo, setNewRepo] = useState(activeRepo !== 'all' ? activeRepo : repos[0]?.fullName ?? '');
  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState('5e6ad2');
  const [newDesc, setNewDesc] = useState('');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editColor, setEditColor] = useState('');
  const [editDesc, setEditDesc] = useState('');

  const scopedLabels = labels
    .filter((l) => (activeRepo === 'all' ? true : l.repoFullName === activeRepo))
    .filter((l) => getDisplayLabels([l.name]).length > 0)
    .filter(
      (l) =>
        !search.trim() ||
        l.name.toLowerCase().includes(search.toLowerCase()) ||
        l.description.toLowerCase().includes(search.toLowerCase())
    )
    .sort((a, b) => a.name.localeCompare(b.name));

  const countForLabel = (label: GitHubLabel) =>
    issues.filter((i) => i.repoFullName === label.repoFullName && i.labels.includes(label.name)).length;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetRepo = newRepo || repos[0]?.fullName;
    if (!newName.trim() || !targetRepo) return;
    await syncEngine.createLabelLocal({
      repoFullName: targetRepo,
      name: newName.trim(),
      color: newColor,
      description: newDesc.trim(),
    });
    setNewName('');
    setNewDesc('');
    setShowCreate(false);
  };

  const handleSaveEdit = async (labelId: string) => {
    if (!editName.trim()) return;
    await syncEngine.updateLabelLocal(labelId, {
      name: editName.trim(),
      color: editColor,
      description: editDesc.trim(),
    });
    setEditingId(null);
  };

  return (
    <div className="flex-1 flex flex-col h-full bg-[var(--bg-canvas)] min-w-0">
      <header className="h-[46px] px-5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2">
          <h1 className="text-[14px] font-semibold text-[var(--text-primary)]">Labels</h1>
          <span className="text-[12px] text-[var(--text-muted)] tabular-nums">{scopedLabels.length}</span>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex items-center">
            <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2 pointer-events-none" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter labels..."
              className="h-[26px] w-[180px] pl-7 pr-2 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[12px] text-[var(--text-primary)] outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => setShowCreate((v) => !v)}
            className="flex items-center gap-1.5 h-[26px] px-2.5 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New label</span>
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto">
        {showCreate && (
          <form
            onSubmit={(e) => void handleCreate(e)}
            className="mx-5 my-4 p-4 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-default)] space-y-3"
          >
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                type="text"
                autoFocus
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Label name (e.g. security)"
                className="h-[32px] px-2.5 rounded-[6px] bg-[var(--bg-input)] border border-[var(--border-default)] text-[12.5px] text-[var(--text-primary)] outline-none"
              />
              <input
                type="text"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                placeholder="Description (optional)"
                className="h-[32px] px-2.5 rounded-[6px] bg-[var(--bg-input)] border border-[var(--border-default)] text-[12.5px] text-[var(--text-primary)] outline-none"
              />
              {repos.length > 1 && (
                <select
                  value={newRepo}
                  onChange={(e) => setNewRepo(e.target.value)}
                  className="h-[32px] px-2.5 rounded-[6px] bg-[var(--bg-input)] border border-[var(--border-default)] text-[12.5px] text-[var(--text-primary)] outline-none"
                >
                  {repos.map((r) => (
                    <option key={r.fullName} value={r.fullName} className="bg-[var(--bg-elevated)]">
                      {r.fullName}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="flex items-center justify-between flex-wrap gap-3">
              <div className="flex items-center gap-1.5">
                {COLOR_PRESETS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => setNewColor(hex)}
                    className={`w-5 h-5 rounded-full cursor-pointer transition-transform ${
                      newColor === hex ? 'scale-110 ring-2 ring-[var(--text-primary)]' : ''
                    }`}
                    style={{ backgroundColor: `#${hex}` }}
                  />
                ))}
                <input
                  type="text"
                  value={newColor}
                  onChange={(e) => setNewColor(e.target.value.replace(/^#/, ''))}
                  maxLength={6}
                  className="w-[74px] h-[26px] px-2 ml-2 rounded-[5px] bg-[var(--bg-input)] border border-[var(--border-default)] font-mono-tabular text-[12px] text-[var(--text-primary)] outline-none"
                />
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="h-[28px] px-3 rounded-[6px] text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="h-[28px] px-3.5 rounded-[6px] bg-[var(--accent)] text-white text-[12px] font-medium cursor-pointer"
                >
                  Create label
                </button>
              </div>
            </div>
          </form>
        )}

        <div className="divide-y divide-[var(--border-subtle)]">
          {scopedLabels.map((label) => {
            const isEditing = editingId === label.id;
            const count = countForLabel(label);

            if (isEditing) {
              return (
                <div key={label.id} className="px-5 py-3 bg-[var(--bg-surface)] flex items-center flex-wrap gap-2">
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="h-[28px] px-2 rounded-[5px] bg-[var(--bg-input)] border border-[var(--border-default)] text-[12.5px] text-[var(--text-primary)] outline-none"
                  />
                  <input
                    type="text"
                    value={editDesc}
                    onChange={(e) => setEditDesc(e.target.value)}
                    placeholder="Description"
                    className="flex-1 min-w-[180px] h-[28px] px-2 rounded-[5px] bg-[var(--bg-input)] border border-[var(--border-default)] text-[12.5px] text-[var(--text-primary)] outline-none"
                  />
                  <input
                    type="text"
                    value={editColor}
                    onChange={(e) => setEditColor(e.target.value.replace(/^#/, ''))}
                    maxLength={6}
                    className="w-[74px] h-[28px] px-2 rounded-[5px] bg-[var(--bg-input)] border border-[var(--border-default)] font-mono-tabular text-[12px] text-[var(--text-primary)] outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSaveEdit(label.id)}
                    className="h-[28px] px-3 rounded-[5px] bg-[var(--accent)] text-white text-[12px] font-medium cursor-pointer"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingId(null)}
                    className="h-[28px] px-2.5 rounded-[5px] text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              );
            }

            return (
              <div
                key={label.id}
                className="group px-5 h-[44px] flex items-center justify-between gap-4 hover:bg-[var(--bg-hover)] transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => onFilterByLabel(label.name)}
                    className="inline-flex items-center gap-1.5 h-[22px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] text-[12px] text-[var(--text-primary)] hover:border-[var(--border-strong)] shrink-0 cursor-pointer"
                  >
                    <span className="w-2 h-2 rounded-full" style={{ backgroundColor: `#${label.color}` }} />
                    <span>{label.name}</span>
                  </button>
                  <span className="text-[12.5px] text-[var(--text-muted)] truncate">
                    {label.description || '—'}
                  </span>
                </div>

                <div className="flex items-center gap-4 shrink-0">
                  <span className="text-[11.5px] font-mono-tabular text-[var(--text-faint)] hidden md:inline">
                    {label.repoFullName.split('/')[1]}
                  </span>
                  <span className="text-[12px] text-[var(--text-secondary)] tabular-nums w-[62px] text-right">
                    {count} issue{count === 1 ? '' : 's'}
                  </span>
                  <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(label.id);
                        setEditName(label.name);
                        setEditColor(label.color);
                        setEditDesc(label.description);
                      }}
                      title="Edit label"
                      className="w-6 h-6 flex items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-active)] cursor-pointer"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void syncEngine.deleteLabelLocal(label.id)}
                      title="Delete label"
                      className="w-6 h-6 flex items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--bg-active)] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
