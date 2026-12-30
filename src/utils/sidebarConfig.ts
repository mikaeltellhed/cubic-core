import type { RepoNavItemKey, SidebarConfig, WorkspaceNavItemKey } from '../types/github';

export const WORKSPACE_NAV_ITEMS: readonly { key: WorkspaceNavItemKey; label: string }[] = [
  { key: 'all_issues', label: 'All issues' },
  { key: 'pull_requests', label: 'Pull requests' },
  { key: 'reports', label: 'Reports' },
  { key: 'projects', label: 'Projects' },
  { key: 'milestones', label: 'Milestones' },
  { key: 'labels', label: 'Labels' },
] as const;

export const REPO_NAV_ITEMS: readonly { key: RepoNavItemKey; label: string }[] = [
  { key: 'issues', label: 'Issues' },
  { key: 'pull_requests', label: 'Pull requests' },
  { key: 'reports', label: 'Reports' },
  { key: 'milestones', label: 'Milestones' },
  { key: 'projects', label: 'Projects' },
] as const;

const WORKSPACE_ORDER: WorkspaceNavItemKey[] = WORKSPACE_NAV_ITEMS.map((i) => i.key);
const REPO_ORDER: RepoNavItemKey[] = REPO_NAV_ITEMS.map((i) => i.key);

function normalizeRepoKey(repoFullName: string): string {
  return repoFullName.trim().toLowerCase();
}

function normalizeWorkspaceHidden(keys?: readonly WorkspaceNavItemKey[]): WorkspaceNavItemKey[] {
  if (!keys || keys.length === 0) return [];
  const set = new Set(keys);
  return WORKSPACE_ORDER.filter((k) => set.has(k));
}

function normalizeRepoHidden(keys?: readonly RepoNavItemKey[]): RepoNavItemKey[] {
  if (!keys || keys.length === 0) return [];
  const set = new Set(keys);
  return REPO_ORDER.filter((k) => set.has(k));
}

function sameKeyList<T extends string>(a: readonly T[], b: readonly T[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function getHiddenWorkspaceItems(config?: SidebarConfig): WorkspaceNavItemKey[] {
  return normalizeWorkspaceHidden(config?.hiddenWorkspaceItems);
}

export function isWorkspaceItemVisible(
  config: SidebarConfig | undefined,
  key: WorkspaceNavItemKey
): boolean {
  return !config?.hiddenWorkspaceItems?.includes(key);
}

export function getHiddenRepoDefaults(config?: SidebarConfig): RepoNavItemKey[] {
  return normalizeRepoHidden(config?.hiddenRepoDefaults);
}

export function getHiddenRepoItems(
  config: SidebarConfig | undefined,
  repoFullName: string
): RepoNavItemKey[] {
  const rk = normalizeRepoKey(repoFullName);
  const overrides = config?.repoHiddenOverrides;
  if (overrides && Object.prototype.hasOwnProperty.call(overrides, rk)) {
    return normalizeRepoHidden(overrides[rk]);
  }
  return getHiddenRepoDefaults(config);
}

export function isRepoItemVisible(
  config: SidebarConfig | undefined,
  repoFullName: string,
  key: RepoNavItemKey
): boolean {
  return !getHiddenRepoItems(config, repoFullName).includes(key);
}

export function hasRepoOverride(
  config: SidebarConfig | undefined,
  repoFullName: string
): boolean {
  const rk = normalizeRepoKey(repoFullName);
  const overrides = config?.repoHiddenOverrides;
  if (!overrides || !Object.prototype.hasOwnProperty.call(overrides, rk)) return false;
  return !sameKeyList(normalizeRepoHidden(overrides[rk]), getHiddenRepoDefaults(config));
}

export function countCustomRepoOverrides(config?: SidebarConfig): number {
  const overrides = config?.repoHiddenOverrides;
  if (!overrides) return 0;
  const defaults = getHiddenRepoDefaults(config);
  let count = 0;
  for (const key of Object.keys(overrides)) {
    if (!sameKeyList(normalizeRepoHidden(overrides[key]), defaults)) {
      count++;
    }
  }
  return count;
}

export function hasAnySidebarCustomization(config?: SidebarConfig): boolean {
  return (
    getHiddenWorkspaceItems(config).length > 0 ||
    getHiddenRepoDefaults(config).length > 0 ||
    countCustomRepoOverrides(config) > 0
  );
}

export function toggleWorkspaceItem(
  config: SidebarConfig | undefined,
  key: WorkspaceNavItemKey
): SidebarConfig {
  const current = getHiddenWorkspaceItems(config);
  const next = current.includes(key)
    ? current.filter((k) => k !== key)
    : normalizeWorkspaceHidden([...current, key]);
  return {
    ...config,
    hiddenWorkspaceItems: next,
  };
}

export function showAllWorkspaceItems(config?: SidebarConfig): SidebarConfig {
  return {
    ...config,
    hiddenWorkspaceItems: [],
  };
}

export function toggleRepoDefaultItem(
  config: SidebarConfig | undefined,
  key: RepoNavItemKey
): SidebarConfig {
  const current = getHiddenRepoDefaults(config);
  const next = current.includes(key)
    ? current.filter((k) => k !== key)
    : normalizeRepoHidden([...current, key]);

  // Prune any per-repo overrides that now match the new defaults
  const nextOverrides: Record<string, RepoNavItemKey[]> = {};
  if (config?.repoHiddenOverrides) {
    for (const [rk, list] of Object.entries(config.repoHiddenOverrides)) {
      const normalized = normalizeRepoHidden(list);
      if (!sameKeyList(normalized, next)) {
        nextOverrides[rk] = normalized;
      }
    }
  }

  return {
    ...config,
    hiddenRepoDefaults: next,
    repoHiddenOverrides: nextOverrides,
  };
}

export function toggleRepoItem(
  config: SidebarConfig | undefined,
  repoFullName: string,
  key: RepoNavItemKey
): SidebarConfig {
  const rk = normalizeRepoKey(repoFullName);
  const current = getHiddenRepoItems(config, repoFullName);
  const next = current.includes(key)
    ? current.filter((k) => k !== key)
    : normalizeRepoHidden([...current, key]);

  const defaults = getHiddenRepoDefaults(config);
  const nextOverrides: Record<string, RepoNavItemKey[]> = { ...(config?.repoHiddenOverrides ?? {}) };

  if (sameKeyList(next, defaults)) {
    delete nextOverrides[rk];
  } else {
    nextOverrides[rk] = next;
  }

  return {
    ...config,
    repoHiddenOverrides: nextOverrides,
  };
}

export function showAllRepoItems(
  config: SidebarConfig | undefined,
  repoFullName: string
): SidebarConfig {
  const rk = normalizeRepoKey(repoFullName);
  const defaults = getHiddenRepoDefaults(config);
  const nextOverrides: Record<string, RepoNavItemKey[]> = { ...(config?.repoHiddenOverrides ?? {}) };

  if (defaults.length === 0) {
    delete nextOverrides[rk];
  } else {
    nextOverrides[rk] = [];
  }

  return {
    ...config,
    repoHiddenOverrides: nextOverrides,
  };
}

export function applyRepoConfigToAll(
  config: SidebarConfig | undefined,
  repoFullName: string
): SidebarConfig {
  const hidden = getHiddenRepoItems(config, repoFullName);
  return {
    ...config,
    hiddenRepoDefaults: hidden,
    repoHiddenOverrides: {},
  };
}

export function clearRepoOverrides(config?: SidebarConfig): SidebarConfig {
  return {
    ...config,
    repoHiddenOverrides: {},
  };
}

export function resetSidebarConfig(): SidebarConfig {
  return {
    hiddenWorkspaceItems: [],
    hiddenRepoDefaults: [],
    repoHiddenOverrides: {},
  };
}
