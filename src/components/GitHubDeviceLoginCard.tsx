import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, ExternalLink, Github, Loader2, LogOut, Sparkles } from 'lucide-react';
import { updateSettings } from '../db/database';
import {
  clearOAuthSessionOnly,
  getEffectiveToken,
  hasLocalSession,
  prepareForAccountSwitch,
  signOutAll,
  startOAuthLogin,
  useAuthSession,
  waitForAuthConfig,
} from '../services/authSession';
import { githubApi } from '../services/githubApi';
import {
  DEFAULT_GITHUB_APP_SLUG,
  DEFAULT_GITHUB_CLIENT_ID,
  pollForDeviceToken,
  requestDeviceCode,
  type DeviceCodeResponse,
} from '../services/githubDeviceAuth';
import type { AppSettings, GitHubUser } from '../types/github';
import { UserAvatar } from './Icons';

interface GitHubDeviceLoginCardProps {
  settings: AppSettings;
  onSignedIn: (
    viewer: GitHubUser,
    repos: { full_name: string; description: string; private: boolean; open_issues_count: number }[]
  ) => void;
}

export const GitHubDeviceLoginCard: React.FC<GitHubDeviceLoginCardProps> = ({ settings, onSignedIn }) => {
  const auth = useAuthSession();
  const effectiveToken = getEffectiveToken(settings.githubToken);
  const hasStoredSession = hasLocalSession(settings);
  const [clientId, setClientId] = useState(
    () => settings.githubClientId || DEFAULT_GITHUB_CLIENT_ID || ''
  );
  const [createdAppSlug, setCreatedAppSlug] = useState<string | null>(null);
  const [device, setDevice] = useState<DeviceCodeResponse | null>(null);
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Sync clientId input if updated externally (e.g. via 1-click GitHub App Manifest callback)
  useEffect(() => {
    if (settings.githubClientId && settings.githubClientId !== clientId) {
      setClientId(settings.githubClientId);
    }
  }, [settings.githubClientId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const slug = sessionStorage.getItem('cubic_created_app_slug');
    if (slug) {
      setCreatedAppSlug(slug);
    }
  }, []);

  const manifestJson = JSON.stringify({
    name: 'Cubic Issues',
    description: 'Local-first, high-speed open-source frontend for GitHub Issues.',
    url: 'https://github.com/mikaeltellhed/cubic-issues',
    redirect_url: `${window.location.origin}/?cubic_manifest_cb=1`,
    public: true,
    hook_attributes: {
      url: 'https://github.com/mikaeltellhed/cubic-issues',
      active: false,
    },
    default_permissions: {
      issues: 'write',
      metadata: 'read',
    },
    default_events: [],
  });

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  const handleStartDeviceLogin = async () => {
    if (auth.configStatus !== 'ready') {
      setLoading(true);
      const cfg = await waitForAuthConfig({ force: true });
      if (cfg.oauthEnabled) {
        startOAuthLogin();
        return;
      }
      setLoading(false);
      if (cfg.configStatus !== 'ready') {
        setError('Could not reach the authentication server. Please try again.');
        return;
      }
      if (cfg.patPolicyStatus !== 'allowed') {
        setError(
          'GitHub OAuth is not configured on this host, and Personal Access Tokens are disabled.'
        );
        return;
      }
    }
    if (auth.patDisabled) {
      setError(
        'GitHub OAuth is not configured on this host, and Personal Access Tokens are disabled.'
      );
      return;
    }
    const trimmedId = clientId.trim();
    if (!trimmedId) {
      setError('Enter your GitHub App Client ID first (e.g. Iv23li...).');
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setError(null);
    setLoading(true);

    try {
      await updateSettings({ githubClientId: trimmedId });
      const codeRes = await requestDeviceCode(trimmedId);
      setDevice(codeRes);
      setLoading(false);

      // Copy code automatically for convenience if permitted
      void navigator.clipboard?.writeText(codeRes.user_code).catch(() => {});

      const tokenRes = await pollForDeviceToken(
        trimmedId,
        codeRes.device_code,
        codeRes.interval,
        codeRes.expires_in,
        controller.signal
      );

      const viewer = await githubApi.getViewer(tokenRes.access_token);
      await prepareForAccountSwitch(viewer.id);
      await clearOAuthSessionOnly();
      await updateSettings({ githubToken: tokenRes.access_token, viewer });
      const repos = await githubApi.listUserRepos(tokenRes.access_token);
      setDevice(null);
      onSignedIn(viewer, repos.slice(0, 25));
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      setDevice(null);
      const rawMsg = err instanceof Error ? err.message : 'GitHub device sign-in failed';
      if (rawMsg.includes('device_flow_disabled')) {
        setError(
          auth.patPolicyStatus !== 'allowed'
            ? '1-click GitHub OAuth requires Cloudflare Worker secrets on this host.'
            : '1-click OAuth requires Cloudflare Worker secrets (which are not active on localhost Vite dev). Paste a Personal Access Token in the section right below to sign in locally.'
        );
      } else {
        setError(rawMsg);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
    setDevice(null);
    setLoading(false);
  };

  const handleSignOut = async () => {
    await signOutAll();
  };

  const handleCopyCode = () => {
    if (!device) return;
    void navigator.clipboard?.writeText(device.user_code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="p-4 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/65 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Github className="w-4 h-4 text-[var(--text-primary)]" />
          <span className="text-[13px] font-semibold text-[var(--text-primary)]">Sign in with GitHub</span>
        </div>
        {hasStoredSession && (
          <div className="flex items-center gap-2">
            {settings.viewer && (
              <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--success)]">
                <UserAvatar user={settings.viewer} size={16} />@{settings.viewer.login}
              </span>
            )}
            <button
              type="button"
              onClick={() => void handleSignOut()}
              title="Sign out"
              className="h-[24px] px-2 rounded-[5px] text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1 cursor-pointer"
            >
              <LogOut className="w-3 h-3" />
              <span>Sign out</span>
            </button>
          </div>
        )}
      </div>

      {!device ? (
        <div className="space-y-2.5">
          {!DEFAULT_GITHUB_CLIENT_ID && (
            <div className="space-y-2">
              {createdAppSlug && (
                <div className="p-2.5 rounded-[7px] bg-[var(--accent-soft)] border border-[var(--accent)]/40 text-[12px] text-[var(--text-primary)] space-y-1.5">
                  <div className="font-medium">
                    GitHub App created and Client ID saved automatically!
                  </div>
                  <div className="text-[var(--text-secondary)]">
                    One final checkbox: open your app settings, check <strong>Enable Device Flow</strong>, click{' '}
                    <strong>Save changes</strong>, then click <strong>Sign in with GitHub</strong> below.
                  </div>
                  <a
                    href={`https://github.com/settings/apps/${createdAppSlug}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[var(--accent-fg)] font-medium hover:underline"
                  >
                    <span>Open {createdAppSlug} settings to enable Device Flow</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              )}

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11.5px] text-[var(--text-muted)]">
                  <label htmlFor="gh-device-client-id">GitHub App Client ID (Device Flow — no secret needed)</label>
                  <form action="https://github.com/settings/apps/new" method="post" className="inline">
                    <input type="hidden" name="manifest" value={manifestJson} />
                    <button
                      type="submit"
                      className="text-[var(--accent-fg)] hover:underline inline-flex items-center gap-1 cursor-pointer font-medium"
                    >
                      <Sparkles className="w-3 h-3" />
                      <span>1-Click Create GitHub App</span>
                    </button>
                  </form>
                </div>
                <input
                  id="gh-device-client-id"
                  type="text"
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                  placeholder="Iv23li... (or click 1-Click Create GitHub App above)"
                  className="w-full h-[31px] px-2.5 rounded-[6px] bg-[var(--bg-input)] border border-[var(--border-default)] font-mono-tabular text-[12px] text-[var(--text-primary)] outline-none"
                />
              </div>
            </div>
          )}

          <div className="flex items-center flex-wrap gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => {
                if (auth.oauthEnabled) {
                  startOAuthLogin();
                } else {
                  void handleStartDeviceLogin();
                }
              }}
              className="h-[33px] px-4 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white text-[12.5px] font-medium inline-flex items-center gap-2 transition-colors cursor-pointer"
            >
              {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Github className="w-3.5 h-3.5" />}
              <span>{effectiveToken ? 'Re-authenticate with GitHub' : 'Sign in with GitHub'}</span>
            </button>

            {effectiveToken && DEFAULT_GITHUB_APP_SLUG && (
              <a
                href={`https://github.com/apps/${DEFAULT_GITHUB_APP_SLUG}/installations/new`}
                target="_blank"
                rel="noopener noreferrer"
                className="h-[33px] px-3 rounded-[6px] bg-[var(--bg-elevated)] border border-[var(--border-default)] hover:bg-[var(--bg-active)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5"
              >
                <span>Manage repo access</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>
        </div>
      ) : (
        <div className="p-3.5 rounded-[8px] bg-[var(--bg-canvas)] border border-[var(--border-default)] space-y-3">
          <div className="text-[12px] text-[var(--text-secondary)]">
            Enter this one-time code on GitHub to connect your account:
          </div>

          <div className="flex items-center gap-2">
            <code className="px-3 py-1.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-default)] font-mono-tabular text-[18px] font-semibold tracking-[0.14em] text-[var(--text-primary)] select-all">
              {device.user_code}
            </code>
            <button
              type="button"
              onClick={handleCopyCode}
              className="h-[34px] px-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-default)] hover:bg-[var(--bg-elevated)] text-[12px] text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-[var(--success)]" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
            <a
              href={device.verification_uri}
              target="_blank"
              rel="noopener noreferrer"
              className="h-[34px] px-3 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium inline-flex items-center gap-1.5"
            >
              <span>Open GitHub</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>

          <div className="flex items-center justify-between text-[11.5px] text-[var(--text-muted)]">
            <span className="inline-flex items-center gap-1.5">
              <Loader2 className="w-3 h-3 animate-spin text-[var(--accent-fg)]" />
              Waiting for authorization on github.com/login/device…
            </span>
            <button
              type="button"
              onClick={handleCancel}
              className="hover:text-[var(--text-primary)] cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="p-2.5 rounded-[6px] bg-[var(--danger-soft)] text-[var(--danger)] text-[12px] break-words overflow-hidden">
          {error}
        </div>
      )}
    </div>
  );
};
