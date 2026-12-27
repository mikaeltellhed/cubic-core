import React, { useEffect, useRef, useState } from 'react';
import { FolderGit2, Pencil, Plus, RefreshCw, Search, Tag, Trash2, X } from 'lucide-react';
import { syncEngine } from '../services/syncEngine';
import type { GitHubIssue, GitHubLabel, RepoRecord } from '../types/github';
import { getDisplayLabels } from '../utils/priority';
import { ConfirmModal } from './ConfirmModal';
import { ModalDialog } from './ModalDialog';
import { SelectMenu } from './SelectMenu';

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
  const [refreshing, setRefreshing] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [labelRepo, setLabelRepo] = useState(activeRepo !== 'all' ? activeRepo : repos[0]?.fullName ?? '');
  const [labelName, setLabelName] = useState('');
  const [labelColor, setLabelColor] = useState('5e6ad2');
  const [labelDesc, setLabelDesc] = useState('');
  const [pendingDelete, setPendingDelete] = useState<{ label: GitHubLabel; count: number } | null>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setLabelRepo(activeRepo !== 'all' ? activeRepo : repos[0]?.fullName ?? '');
    void syncEngine.syncAllMetadata(activeRepo);
  }, [activeRepo, repos.length]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (modalOpen) {
      setTimeout(() => nameInputRef.current?.focus(), 20);
    }
  }, [modalOpen]);

  const openCreateModal = () => {
    setEditingId(null);
    setLabelRepo(activeRepo !== 'all' ? activeRepo : repos[0]?.fullName ?? '');
    setLabelName('');
    setLabelColor('5e6ad2');
    setLabelDesc('');
    setModalOpen(true);
  };

  const openEditModal = (label: GitHubLabel) => {
    setEditingId(label.id);
    setLabelRepo(label.repoFullName);
    setLabelName(label.name);
    setLabelColor(label.color);
    setLabelDesc(label.description);
    setModalOpen(true);
  };

  const scopedLabels = labels
    .filter((l) =>
      activeRepo === 'all' ? true : l.repoFullName.toLowerCase() === activeRepo.toLowerCase()
    )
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

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!labelName.trim()) return;
    if (editingId) {
      await syncEngine.updateLabelLocal(editingId, {
        name: labelName.trim(),
        color: labelColor || '5e6ad2',
        description: labelDesc.trim(),
      });
    } else {
      const targetRepo = labelRepo || repos[0]?.fullName;
      if (!targetRepo) return;
      await syncEngine.createLabelLocal({
        repoFullName: targetRepo,
        name: labelName.trim(),
        color: labelColor || '5e6ad2',
        description: labelDesc.trim(),
      });
    }
    setModalOpen(false);
    setEditingId(null);
    setLabelName('');
    setLabelDesc('');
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
            onClick={async () => {
              setRefreshing(true);
              try {
                await syncEngine.syncAllMetadata(activeRepo);
              } finally {
                setRefreshing(false);
              }
            }}
            title="Refresh labels from GitHub"
            aria-label="Refresh labels"
            className="w-[28px] h-[28px] flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin text-[var(--accent-fg)]' : ''}`} />
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="h-[28px] px-2.5 rounded-[7px] text-[12.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New label</span>
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto">
        <ModalDialog
          open={modalOpen}
          onClose={() => setModalOpen(false)}
          ariaLabel={editingId ? 'Edit label' : 'Create new label'}
          maxWidthClass="w-[min(92vw,660px)]"
        >
          <form
            onSubmit={(e) => void handleSubmit(e)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && labelName.trim()) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            className="flex flex-col"
          >
            {/* Top Row: Repo pill + Close X (aligned with CreateIssueModal) */}
            <div className="flex items-center justify-between px-5 pt-4 pb-1">
              <div className="flex items-center gap-1.5 text-[12px]">
                {!editingId && repos.length > 1 ? (
                  <SelectMenu
                    ariaLabel="Select repository"
                    variant="pill"
                    menuWidth={240}
                    value={labelRepo}
                    onChange={setLabelRepo}
                    triggerClassName="h-[25px] text-[12px]"
                    options={repos.map((r) => ({
                      value: r.fullName,
                      label: r.fullName,
                      icon: <FolderGit2 className="w-3 h-3 text-[var(--accent-fg)]" />,
                    }))}
                  />
                ) : (
                  <span className="text-[12px] text-[var(--text-muted)] font-mono-tabular">
                    {labelRepo}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Close"
                className="w-7 h-7 flex items-center justify-center rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Label Name & Description */}
            <div className="px-5 pt-1 pb-4 space-y-2">
              <input
                ref={nameInputRef}
                type="text"
                required
                value={labelName}
                onChange={(e) => setLabelName(e.target.value)}
                placeholder="Label name"
                className="w-full bg-transparent border-none outline-none focus-visible:outline-none text-[18px] font-semibold tracking-[-0.02em] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />

              <input
                type="text"
                value={labelDesc}
                onChange={(e) => setLabelDesc(e.target.value)}
                placeholder="Add description…"
                className="w-full bg-transparent border-none outline-none focus-visible:outline-none text-[14px] text-[var(--text-secondary)] placeholder:text-[var(--text-faint)]"
              />
            </div>

            {/* Capsule Property Pills Row: Live preview + Color swatches + Hex */}
            <div className="px-5 pb-4 flex items-center flex-wrap gap-2">
              <span className="inline-flex items-center gap-1.5 h-[26px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] text-[12px] text-[var(--text-primary)]">
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: `#${labelColor || '5e6ad2'}` }}
                />
                <span>{labelName.trim() || 'Preview'}</span>
              </span>

              <div className="flex items-center gap-1.5">
                {COLOR_PRESETS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    aria-label={`Color #${hex}`}
                    onClick={() => setLabelColor(hex)}
                    className={`w-4 h-4 rounded-full cursor-pointer transition-transform ${
                      labelColor.toLowerCase() === hex ? 'scale-115 ring-2 ring-[var(--text-primary)]' : ''
                    }`}
                    style={{ backgroundColor: `#${hex}` }}
                  />
                ))}
              </div>

              <div className="inline-flex items-center h-[26px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] text-[12px] font-mono-tabular text-[var(--text-muted)]">
                <span>#</span>
                <input
                  type="text"
                  aria-label="Hex color"
                  value={labelColor}
                  onChange={(e) => setLabelColor(e.target.value.replace(/^#/, ''))}
                  maxLength={6}
                  className="w-[52px] bg-transparent border-none outline-none text-[var(--text-primary)]"
                />
              </div>
            </div>

            {/* Footer */}
            <div className="px-5 py-3 border-t border-[var(--border-subtle)] flex items-center justify-between">
              <span className="text-[11.5px] text-[var(--text-muted)] flex items-center gap-1.5">
                <kbd className="kbd-key">⌘↵</kbd>
                <span>to save</span>
              </span>
              <button
                type="submit"
                disabled={!labelName.trim()}
                className="h-[34px] px-4 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-45 text-white text-[13px] font-medium transition-colors cursor-pointer"
              >
                {editingId ? 'Save label' : 'Create label'}
              </button>
            </div>
          </form>
        </ModalDialog>

        {scopedLabels.length === 0 ? (
          <div className="py-20 px-6 flex flex-col items-center justify-center text-center gap-3">
            <Tag className="w-7 h-7 text-[var(--text-faint)]" />
            <div className="space-y-1">
              <p className="text-[13.5px] font-medium text-[var(--text-primary)]">No labels found</p>
              <p className="text-[12.5px] text-[var(--text-muted)] max-w-[340px]">
                Create color-coded labels to categorize and filter issues across your repositories.
              </p>
            </div>
            <button
              type="button"
              onClick={openCreateModal}
              className="mt-1 h-[30px] px-3.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12.5px] font-medium cursor-pointer"
            >
              New label
            </button>
          </div>
        ) : (
        <div className="divide-y divide-[var(--border-subtle)]">
          {scopedLabels.map((label) => {
            const count = countForLabel(label);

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
                      onClick={() => openEditModal(label)}
                      title="Edit label"
                      className="w-6 h-6 flex items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-active)] cursor-pointer"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingDelete({ label, count })}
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
        )}
      </div>

      <ConfirmModal
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        tone="danger"
        title={`Delete label "${pendingDelete?.label.name ?? ''}"?`}
        description={
          <>
            This permanently removes the label from{' '}
            <code className="font-mono-tabular text-[12px]">{pendingDelete?.label.repoFullName}</code> on GitHub and{' '}
            <strong>cannot be undone</strong>.
            {pendingDelete && pendingDelete.count > 0 && (
              <>
                {' '}
                It will also be removed from {pendingDelete.count} issue{pendingDelete.count === 1 ? '' : 's'}.
              </>
            )}
          </>
        }
        confirmLabel="Delete label"
        onConfirm={async () => {
          if (!pendingDelete) return;
          await syncEngine.deleteLabelLocal(pendingDelete.label.id);
        }}
      />
    </div>
  );
};
