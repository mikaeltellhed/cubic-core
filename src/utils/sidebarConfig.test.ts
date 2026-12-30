import { describe, expect, it } from 'vitest';
import {
  applyRepoConfigToAll,
  clearRepoOverrides,
  countCustomRepoOverrides,
  getHiddenRepoDefaults,
  getHiddenRepoItems,
  getHiddenWorkspaceItems,
  hasAnySidebarCustomization,
  hasRepoOverride,
  isRepoItemVisible,
  isWorkspaceItemVisible,
  resetSidebarConfig,
  showAllRepoItems,
  showAllWorkspaceItems,
  toggleRepoDefaultItem,
  toggleRepoItem,
  toggleWorkspaceItem,
} from './sidebarConfig';

describe('sidebarConfig helpers', () => {
  it('shows all workspace and repo items by default', () => {
    expect(isWorkspaceItemVisible(undefined, 'milestones')).toBe(true);
    expect(isRepoItemVisible(undefined, 'Org/Repo', 'milestones')).toBe(true);
    expect(hasAnySidebarCustomization(undefined)).toBe(false);
  });

  it('toggles workspace items and resets them cleanly', () => {
    let cfg = toggleWorkspaceItem(undefined, 'milestones');
    expect(isWorkspaceItemVisible(cfg, 'milestones')).toBe(false);
    expect(isWorkspaceItemVisible(cfg, 'labels')).toBe(true);
    expect(getHiddenWorkspaceItems(cfg)).toEqual(['milestones']);
    expect(hasAnySidebarCustomization(cfg)).toBe(true);

    cfg = toggleWorkspaceItem(cfg, 'labels');
    expect(getHiddenWorkspaceItems(cfg)).toEqual(['milestones', 'labels']);

    cfg = toggleWorkspaceItem(cfg, 'milestones');
    expect(getHiddenWorkspaceItems(cfg)).toEqual(['labels']);

    cfg = showAllWorkspaceItems(cfg);
    expect(getHiddenWorkspaceItems(cfg)).toEqual([]);
    expect(hasAnySidebarCustomization(cfg)).toBe(false);
  });

  it('supports per-repo overrides (case-insensitive) and removes redundant overrides', () => {
    let cfg = toggleRepoItem(undefined, 'MadeTrail/Core', 'milestones');
    expect(isRepoItemVisible(cfg, 'madetrail/core', 'milestones')).toBe(false);
    expect(isRepoItemVisible(cfg, 'madetrail/other', 'milestones')).toBe(true);
    expect(hasRepoOverride(cfg, 'madetrail/core')).toBe(true);
    expect(countCustomRepoOverrides(cfg)).toBe(1);

    // Toggling back matches default ([]) and cleans up the override entry
    cfg = toggleRepoItem(cfg, 'madetrail/core', 'milestones');
    expect(hasRepoOverride(cfg, 'madetrail/core')).toBe(false);
    expect(countCustomRepoOverrides(cfg)).toBe(0);
    expect(hasAnySidebarCustomization(cfg)).toBe(false);
  });

  it('applies a single repo layout to all repos and clears overrides', () => {
    let cfg = toggleRepoItem(undefined, 'madetrail/core', 'milestones');
    cfg = toggleRepoItem(cfg, 'madetrail/evals', 'reports');
    expect(countCustomRepoOverrides(cfg)).toBe(2);

    cfg = applyRepoConfigToAll(cfg, 'madetrail/core');
    expect(getHiddenRepoDefaults(cfg)).toEqual(['milestones']);
    expect(countCustomRepoOverrides(cfg)).toBe(0);
    expect(isRepoItemVisible(cfg, 'madetrail/evals', 'milestones')).toBe(false);
    expect(isRepoItemVisible(cfg, 'madetrail/evals', 'reports')).toBe(true);
    expect(isRepoItemVisible(cfg, 'madetrail/brand-new', 'milestones')).toBe(false);
  });

  it('allows a repo to override default hidden items back to visible via showAllRepoItems', () => {
    let cfg = toggleRepoDefaultItem(undefined, 'milestones');
    expect(isRepoItemVisible(cfg, 'madetrail/core', 'milestones')).toBe(false);

    cfg = showAllRepoItems(cfg, 'madetrail/core');
    expect(isRepoItemVisible(cfg, 'madetrail/core', 'milestones')).toBe(true);
    expect(isRepoItemVisible(cfg, 'madetrail/other', 'milestones')).toBe(false);
    expect(getHiddenRepoItems(cfg, 'madetrail/core')).toEqual([]);
    expect(countCustomRepoOverrides(cfg)).toBe(1);

    cfg = clearRepoOverrides(cfg);
    expect(countCustomRepoOverrides(cfg)).toBe(0);
    expect(isRepoItemVisible(cfg, 'madetrail/core', 'milestones')).toBe(false);
  });

  it('resets everything cleanly', () => {
    const cfg = resetSidebarConfig();
    expect(hasAnySidebarCustomization(cfg)).toBe(false);
    expect(getHiddenWorkspaceItems(cfg)).toEqual([]);
    expect(getHiddenRepoDefaults(cfg)).toEqual([]);
  });
});
