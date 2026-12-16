import React, { useEffect, useRef, useState } from 'react';
import {
  Plus,
  Eye,
  Trash2,
  X,
  Image as ImageIcon,
  Shield,
  Pin,
  Clock,
  Send
} from 'lucide-react';
import type { ContactUser, StatusItem } from '../types';

interface StatusSectionProps {
  statuses: StatusItem[];
  contacts: ContactUser[];
  currentUsername: string;
  authHeaders: () => Record<string, string>;
  onRefresh: () => Promise<void> | void;
  onScreenshotDetected?: (ownerUsername: string) => void;
}

const BG_THEMES: Record<string, string> = {
  emerald: 'from-[#0B996E] to-[#065F46]',
  indigo: 'from-[#4F46E5] to-[#312E81]',
  amber: 'from-[#D97706] to-[#92400E]',
  rose: 'from-[#E11D48] to-[#881337]',
  charcoal: 'from-[#27272A] to-[#09090B]'
};

function useSyncedDarkTheme() {
  const readDark = () => {
    const saved = localStorage.getItem('xongjog_theme') || 'light';
    if (saved === 'dark') return true;
    if (saved === 'light') return false;
    return typeof window !== 'undefined'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false;
  };

  const [isDark, setIsDark] = useState<boolean>(readDark);

  useEffect(() => {
    const id = window.setInterval(() => {
      const next = readDark();
      setIsDark((prev) => (prev === next ? prev : next));
    }, 250);
    return () => window.clearInterval(id);
  }, []);

  return isDark;
}

export default function StatusSection({
  statuses,
  currentUsername,
  authHeaders,
  onRefresh,
  onScreenshotDetected
}: StatusSectionProps) {
  const isDark = useSyncedDarkTheme();
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [showComposer, setShowComposer] = useState(false);
  const [content, setContent] = useState('');
  const [bgTheme, setBgTheme] = useState('emerald');
  const [mediaData, setMediaData] = useState<string | null>(null);
  const [durationHours, setDurationHours] = useState<number>(24);
  const [privacy, setPrivacy] = useState<'everyone' | 'contacts'>('everyone');
  const [isPinned, setIsPinned] = useState(false);
  const [blockScreenshots, setBlockScreenshots] = useState(false);
  const [busy, setBusy] = useState(false);
  const [activeStory, setActiveStory] = useState<StatusItem | null>(null);

  // Notify story owner if viewer triggers a screenshot shortcut on a protected story
  useEffect(() => {
    if (!activeStory || !activeStory.block_screenshots) return;
    if (activeStory.username === currentUsername) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const isCapture =
        e.key === 'PrintScreen' ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && ['s', 'S', '3', '4'].includes(e.key));
      if (isCapture) onScreenshotDetected?.(activeStory.username);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeStory, currentUsername, onScreenshotDetected]);

  const handleImagePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setMediaData(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const handlePostStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim() && !mediaData) return;
    setBusy(true);
    try {
      const res = await fetch('/api/social/statuses', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          content: content.trim(),
          bgTheme,
          mediaType: mediaData ? 'image' : 'text',
          mediaData,
          durationHours,
          isPinned,
          privacy,
          blockScreenshots
        })
      });
      if (res.ok) {
        setContent('');
        setMediaData(null);
        setShowComposer(false);
        await onRefresh();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleOpenStory = async (story: StatusItem) => {
    setActiveStory(story);
    if (story.username !== currentUsername) {
      fetch(`/api/social/statuses/${story.id}/view`, {
        method: 'POST',
        headers: authHeaders()
      })
        .then(() => onRefresh())
        .catch(() => {});
    }
  };

  const handleDeleteStory = async (storyId: number) => {
    await fetch(`/api/social/statuses/${storyId}`, {
      method: 'DELETE',
      headers: authHeaders()
    });
    if (activeStory?.id === storyId) setActiveStory(null);
    await onRefresh();
  };

  const cardSurface = isDark
    ? 'bg-[#151919] border-[#242B2B] text-zinc-100'
    : 'bg-white border-[#E7E7E1] text-[#1B1B1B]';
  const subSurface = isDark
    ? 'bg-[#0E1111] border-[#252C2C] text-zinc-100'
    : 'bg-[#FAF9F5] border-[#E7E7E1] text-[#1B1B1B]';
  const textMuted = isDark ? 'text-zinc-400' : 'text-[#64686E]';
  const primaryPill = isDark
    ? 'bg-[#0B996E] hover:bg-[#0EA97A] text-white'
    : 'bg-[#1B1B1B] hover:bg-[#313131] text-white';

  return (
    <div className="p-1.5 space-y-3">
      <button
        type="button"
        onClick={() => setShowComposer((v) => !v)}
        className={`w-full h-9 px-3 rounded-full text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition ${primaryPill}`}
      >
        <Plus className="w-4 h-4" /> {showComposer ? 'Close Story Composer' : 'Post New Story'}
      </button>

      {/* Story Composer */}
      {showComposer && (
        <form
          onSubmit={handlePostStatus}
          className={`p-3.5 rounded-2xl border space-y-3 ${subSurface}`}
        >
          <input ref={fileRef} type="file" accept="image/*" onChange={handleImagePick} className="hidden" />

          <textarea
            rows={3}
            maxLength={280}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Share a quick update..."
            className={`w-full p-2.5 rounded-xl border text-xs resize-none focus:outline-none focus:border-[#0B996E] ${cardSurface}`}
          />

          {mediaData && (
            <div className="relative rounded-xl overflow-hidden border border-[#0B996E]/40">
              <img src={mediaData} alt="Preview" className="w-full h-28 object-cover" />
              <button
                type="button"
                onClick={() => setMediaData(null)}
                className="absolute top-1.5 right-1.5 p-1 rounded-full bg-black/65 text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Theme Color Swatches + Photo Picker */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {Object.keys(BG_THEMES).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setBgTheme(key)}
                  className={`w-5 h-5 rounded-full bg-gradient-to-br ${BG_THEMES[key]} cursor-pointer ${
                    bgTheme === key ? 'ring-2 ring-offset-1 ring-[#0B996E]' : ''
                  }`}
                />
              ))}
            </div>
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="px-2.5 py-1 rounded-full bg-[#EEF2FF] text-[#3730A3] text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
            >
              <ImageIcon className="w-3.5 h-3.5" /> Photo
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <select
              value={durationHours}
              onChange={(e) => setDurationHours(Number(e.target.value))}
              className={`px-2 py-1.5 rounded-lg border ${cardSurface}`}
            >
              <option value={6}>6 hours</option>
              <option value={12}>12 hours</option>
              <option value={24}>24 hours</option>
              <option value={48}>48 hours</option>
            </select>
            <select
              value={privacy}
              onChange={(e) => setPrivacy(e.target.value as 'everyone' | 'contacts')}
              className={`px-2 py-1.5 rounded-lg border ${cardSurface}`}
            >
              <option value="everyone">Everyone</option>
              <option value="contacts">Contacts Only</option>
            </select>
          </div>

          <div className="flex items-center justify-between gap-2 text-[11px]">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={isPinned}
                onChange={(e) => setIsPinned(e.target.checked)}
                className="accent-[#0B996E]"
              />
              <span>Pin to profile</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={blockScreenshots}
                onChange={(e) => setBlockScreenshots(e.target.checked)}
                className="accent-[#0B996E]"
              />
              <span>Screenshot alert</span>
            </label>
          </div>

          <button
            type="submit"
            disabled={busy || (!content.trim() && !mediaData)}
            className={`w-full h-9 rounded-full text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 ${primaryPill}`}
          >
            <Send className="w-3.5 h-3.5" /> {busy ? 'Posting...' : 'Publish Story'}
          </button>
        </form>
      )}

      {/* Stories Feed */}
      {statuses.length === 0 ? (
        <p className={`p-6 text-center text-xs ${textMuted}`}>
          No active stories right now. Post an update above.
        </p>
      ) : (
        <div className="space-y-2">
          {statuses.map((st) => {
            const isMine = st.username === currentUsername;
            return (
              <div
                key={st.id}
                onClick={() => handleOpenStory(st)}
                className={`p-2.5 rounded-2xl border flex items-center justify-between gap-2.5 cursor-pointer transition hover:border-[#0B996E]/50 ${subSurface}`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className={`w-10 h-10 rounded-full bg-gradient-to-br ${
                      BG_THEMES[st.bg_theme || 'emerald'] || BG_THEMES.emerald
                    } text-white font-bold text-sm flex items-center justify-center shrink-0 ring-2 ring-[#0B996E]/35`}
                  >
                    {(st.display_name || st.username).charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-semibold text-xs truncate">
                        {st.display_name || st.username} {isMine && '(You)'}
                      </span>
                      {st.is_pinned && <Pin className="w-3 h-3 text-[#0B996E] shrink-0" />}
                    </div>
                    <div className={`text-[11px] truncate ${textMuted}`}>
                      {st.content || 'Photo story'}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {isMine && (
                    <span className={`text-[10px] font-mono flex items-center gap-1 ${textMuted}`}>
                      <Eye className="w-3 h-3" /> {st.view_count || 0}
                    </span>
                  )}
                  {isMine && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteStory(st.id);
                      }}
                      title="Delete story"
                      className="p-1.5 rounded-full hover:bg-red-500/15 text-red-500 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Fullscreen Story Viewer Modal */}
      {activeStory && (
        <div
          onClick={() => setActiveStory(null)}
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-sm rounded-3xl overflow-hidden shadow-2xl bg-gradient-to-br ${
              BG_THEMES[activeStory.bg_theme || 'emerald'] || BG_THEMES.emerald
            } text-white`}
          >
            <div className="p-4 flex items-center justify-between bg-black/20">
              <div>
                <div className="font-bold text-sm">{activeStory.display_name || activeStory.username}</div>
                <div className="text-[11px] opacity-80 flex items-center gap-2">
                  <span>@{activeStory.username}</span>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3 h-3" />
                    {new Date(activeStory.created_at).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit'
                    })}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActiveStory(null)}
                className="p-1.5 rounded-full bg-black/25 hover:bg-black/45 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 min-h-[260px] flex flex-col items-center justify-center text-center gap-4">
              {activeStory.media_data && (
                <img
                  src={activeStory.media_data}
                  alt="Story"
                  className="max-h-72 rounded-2xl object-contain shadow-lg"
                />
              )}
              {activeStory.content && (
                <p className="text-base font-semibold leading-relaxed whitespace-pre-wrap">
                  {activeStory.content}
                </p>
              )}
            </div>

            <div className="px-4 py-3 bg-black/25 flex items-center justify-between text-[11px]">
              <span className="flex items-center gap-1.5 opacity-85">
                <Shield className="w-3.5 h-3.5" />
                {activeStory.block_screenshots ? 'Screenshot Protected' : 'Xongjog Story'}
              </span>
              {activeStory.username === currentUsername && (
                <span className="flex items-center gap-1 font-semibold">
                  <Eye className="w-3.5 h-3.5" /> {activeStory.view_count || 0} views
                </span>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}