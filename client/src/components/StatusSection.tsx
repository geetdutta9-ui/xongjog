import React, { useEffect, useRef, useState, useMemo } from 'react';
import {
  Plus,
  Eye,
  Trash2,
  X,
  Image as ImageIcon,
  Camera,
  Video,
  Mic,
  Square,
  Type,
  Shield,
  Pin,
  Clock,
  Send,
  RefreshCw,
  Check,
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  Volume2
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

type ExtendedStatusItem = Omit<StatusItem, 'media_type' | 'viewers'> & {
  media_type?: string;
  viewers?: string[];
  viewed_by_me?: boolean;
};

interface GroupedUserStories {
  username: string;
  displayName: string;
  stories: ExtendedStatusItem[];
  hasUnseen: boolean;
  isPinned: boolean;
  latestTime: string;
}

type ComposerStep = 'closed' | 'picker' | 'camera' | 'voice' | 'text' | 'preview';

const BG_THEMES: Record<string, string> = {
  emerald: 'from-[#0B996E] to-[#065F46]',
  indigo: 'from-[#4F46E5] to-[#312E81]',
  amber: 'from-[#D97706] to-[#92400E]',
  rose: 'from-[#E11D48] to-[#881337]',
  ocean: 'from-[#0284C7] to-[#1E3A8A]',
  charcoal: 'from-[#27272A] to-[#09090B]'
};

const PHOTO_MIN_VIEW_SECONDS = 30;
const MAX_VIDEO_SECONDS = 300; // 5 minutes max video status
const MAX_MEDIA_BYTES = 45 * 1024 * 1024; // Up to 45 MB for videos up to 5 mins

function formatClock(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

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

function detectMediaKind(story: ExtendedStatusItem): 'image' | 'video' | 'audio' | 'text' {
  const mt = String(story.media_type || '');
  if (mt === 'video' || story.media_data?.startsWith('data:video/')) return 'video';
  if (mt === 'audio' || story.media_data?.startsWith('data:audio/')) return 'audio';
  if (mt === 'image' || story.media_data?.startsWith('data:image/')) return 'image';
  return 'text';
}

function getVideoFileDuration(file: File): Promise<number> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const vid = document.createElement('video');
    vid.preload = 'metadata';
    vid.onloadedmetadata = () => {
      const dur = Number.isFinite(vid.duration) ? vid.duration : 0;
      URL.revokeObjectURL(url);
      resolve(dur);
    };
    vid.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(0);
    };
    vid.src = url;
  });
}

export default function StatusSection({
  statuses,
  currentUsername,
  authHeaders,
  onRefresh,
  onScreenshotDetected
}: StatusSectionProps) {
  const isDark = useSyncedDarkTheme();
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const cameraVideoRef = useRef<HTMLVideoElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<number | null>(null);
  const storyVideoRef = useRef<HTMLVideoElement | null>(null);

  const seenStorageKey = `xongjog_seen_statuses_${currentUsername}`;
  const [localSeenIds, setLocalSeenIds] = useState<number[]>(() => {
    try {
      const raw = localStorage.getItem(seenStorageKey);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.map(Number) : [];
    } catch {
      return [];
    }
  });

  // Optimistic local stories so posting immediately shows up even if DB/network is slow
  const [optimisticStories, setOptimisticStories] = useState<ExtendedStatusItem[]>([]);

  const [step, setStep] = useState<ComposerStep>('closed');
  const [content, setContent] = useState('');
  const [bgTheme, setBgTheme] = useState('emerald');
  const [mediaType, setMediaType] = useState<'text' | 'image' | 'video' | 'audio'>('text');
  const [mediaData, setMediaData] = useState<string | null>(null);
  const [durationHours, setDurationHours] = useState<number>(24);
  const [privacy, setPrivacy] = useState<'everyone' | 'contacts'>('everyone');
  const [isPinned, setIsPinned] = useState(false);
  const [blockScreenshots, setBlockScreenshots] = useState(false);
  const [busy, setBusy] = useState(false);
  const [composerError, setComposerError] = useState('');

  // Camera & Voice recording state
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('environment');
  const [isRecording, setIsRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);

  // Story Reel Viewer state (supports multiple stories per user + Pause/Resume + Skip)
  const [reelQueue, setReelQueue] = useState<ExtendedStatusItem[]>([]);
  const [reelIndex, setReelIndex] = useState<number>(0);
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [showViewers, setShowViewers] = useState(false);
  const [storyElapsedSec, setStoryElapsedSec] = useState(0);
  const [storyTotalSec, setStoryTotalSec] = useState(PHOTO_MIN_VIEW_SECONDS);

  const activeStory = reelQueue[reelIndex] || null;

  const markStorySeenLocally = (storyId: number) => {
    setLocalSeenIds((prev) => {
      if (prev.includes(storyId)) return prev;
      const next = [...prev, storyId];
      try {
        localStorage.setItem(seenStorageKey, JSON.stringify(next));
      } catch {
        // Ignore
      }
      return next;
    });
  };

  const isStorySeenByMe = (story: ExtendedStatusItem): boolean => {
    if (story.username === currentUsername) return true;
    return Boolean(story.viewed_by_me) || localSeenIds.includes(Number(story.id));
  };

  // Merge server statuses + optimistic stories without duplicates
  const combinedStatuses = useMemo(() => {
    const serverList = (statuses || []) as ExtendedStatusItem[];
    const seenIds = new Set(serverList.map((s) => Number(s.id)));
    const extras = optimisticStories.filter((s) => !seenIds.has(Number(s.id)));
    return [...extras, ...serverList];
  }, [statuses, optimisticStories]);

  // Clear optimistic items once server returns them
  useEffect(() => {
    const serverIds = new Set((statuses || []).map((s) => Number(s.id)));
    setOptimisticStories((prev) => prev.filter((s) => !serverIds.has(Number(s.id))));
  }, [statuses]);

  // Group all stories by user (like Instagram/WhatsApp single avatar per person)
  const groupedUsers = useMemo<GroupedUserStories[]>(() => {
    const map = new Map<string, GroupedUserStories>();

    for (const st of combinedStatuses) {
      const uname = String(st.username || '').toLowerCase();
      if (!map.has(uname)) {
        map.set(uname, {
          username: uname,
          displayName: st.display_name || st.username,
          stories: [],
          hasUnseen: false,
          isPinned: false,
          latestTime: st.created_at
        });
      }
      const group = map.get(uname)!;
      group.stories.push(st);
      if (st.is_pinned) group.isPinned = true;
      if (!isStorySeenByMe(st)) group.hasUnseen = true;
      if (new Date(st.created_at).getTime() > new Date(group.latestTime).getTime()) {
        group.latestTime = st.created_at;
      }
    }

    const list = Array.from(map.values());
    list.forEach((g) => {
      // Order stories chronologically from oldest to newest so tapping skips through them naturally
      g.stories.sort(
        (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
      );
    });

    // Keep current user's own stories pinned at the very top
    list.sort((a, b) => {
      if (a.username === currentUsername && b.username !== currentUsername) return -1;
      if (b.username === currentUsername && a.username !== currentUsername) return 1;
      if (a.isPinned && !b.isPinned) return -1;
      if (b.isPinned && !a.isPinned) return 1;
      return new Date(b.latestTime).getTime() - new Date(a.latestTime).getTime();
    });

    return list;
  }, [combinedStatuses, currentUsername, localSeenIds]);

  const myGroup = useMemo(
    () => groupedUsers.find((g) => g.username === currentUsername) || null,
    [groupedUsers, currentUsername]
  );

  const unseenPeerGroups = useMemo(
    () => groupedUsers.filter((g) => g.username !== currentUsername && g.hasUnseen),
    [groupedUsers, currentUsername]
  );

  const viewedPeerGroups = useMemo(
    () => groupedUsers.filter((g) => g.username !== currentUsername && !g.hasUnseen),
    [groupedUsers, currentUsername]
  );

  const stopAllMediaStreams = () => {
    if (recordTimerRef.current) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // Ignore
      }
    }
    mediaRecorderRef.current = null;
    if (cameraStreamRef.current) {
      cameraStreamRef.current.getTracks().forEach((t) => t.stop());
      cameraStreamRef.current = null;
    }
    setIsRecording(false);
    setRecordSeconds(0);
  };

  useEffect(() => {
    return () => stopAllMediaStreams();
  }, []);

  // Advance or close viewer
  const goNextStory = () => {
    if (reelIndex + 1 < reelQueue.length) {
      const nextIdx = reelIndex + 1;
      setReelIndex(nextIdx);
      setStoryElapsedSec(0);
      setIsPaused(false);
      const nextSt = reelQueue[nextIdx];
      if (nextSt && nextSt.username !== currentUsername) {
        markStorySeenLocally(Number(nextSt.id));
        fetch(`/api/social/statuses/${nextSt.id}/view`, {
          method: 'POST',
          headers: authHeaders()
        })
          .then(() => onRefresh())
          .catch(() => {});
      }
    } else {
      setReelQueue([]);
      setReelIndex(0);
      setIsPaused(false);
    }
  };

  const goPrevStory = () => {
    if (reelIndex > 0) {
      const prevIdx = reelIndex - 1;
      setReelIndex(prevIdx);
      setStoryElapsedSec(0);
      setIsPaused(false);
    }
  };

  // Sync video element pause/play state with isPaused
  useEffect(() => {
    const vid = storyVideoRef.current;
    if (!vid) return;
    if (isPaused) {
      vid.pause();
    } else {
      vid.play().catch(() => {});
    }
  }, [isPaused, activeStory]);

  // Progress timer: min 30s for photo/text/voice; full length up to 5m for video (pauses when isPaused is true)
  useEffect(() => {
    if (!activeStory) {
      setStoryElapsedSec(0);
      return;
    }

    const kind = detectMediaKind(activeStory);
    if (kind !== 'video') {
      setStoryTotalSec(PHOTO_MIN_VIEW_SECONDS);
    }

    const intervalId = window.setInterval(() => {
      if (isPaused) return;

      if (kind === 'video' && storyVideoRef.current) {
        const vid = storyVideoRef.current;
        const dur =
          Number.isFinite(vid.duration) && vid.duration > 0
            ? Math.min(vid.duration, MAX_VIDEO_SECONDS)
            : MAX_VIDEO_SECONDS;
        setStoryTotalSec(dur);
        const cur = Number.isFinite(vid.currentTime) ? vid.currentTime : 0;
        setStoryElapsedSec(Math.min(cur, dur));
        if (dur > 0 && cur >= dur - 0.15) {
          goNextStory();
        }
        return;
      }

      setStoryElapsedSec((prev) => {
        const next = prev + 0.2;
        if (next >= PHOTO_MIN_VIEW_SECONDS) {
          window.setTimeout(() => goNextStory(), 0);
          return PHOTO_MIN_VIEW_SECONDS;
        }
        return next;
      });
    }, 200);

    return () => window.clearInterval(intervalId);
  }, [activeStory, isPaused, reelIndex, reelQueue.length]);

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

  const resetComposer = () => {
    stopAllMediaStreams();
    setStep('closed');
    setContent('');
    setMediaData(null);
    setMediaType('text');
    setComposerError('');
  };

  // Start Live Camera for Photo or Up-to-5-Min Video Capture
  const startCamera = async (mode: 'user' | 'environment' = facingMode) => {
    stopAllMediaStreams();
    setComposerError('');
    setStep('camera');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: mode, width: { ideal: 720 }, height: { ideal: 1280 } },
        audio: true
      });
      cameraStreamRef.current = stream;
      if (cameraVideoRef.current) {
        cameraVideoRef.current.srcObject = stream;
        cameraVideoRef.current.play().catch(() => {});
      }
    } catch {
      try {
        const videoOnly = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        cameraStreamRef.current = videoOnly;
        if (cameraVideoRef.current) {
          cameraVideoRef.current.srcObject = videoOnly;
          cameraVideoRef.current.play().catch(() => {});
        }
      } catch (err: unknown) {
        setComposerError(
          err instanceof Error ? err.message : 'Camera permission denied. Use Gallery instead.'
        );
      }
    }
  };

  const snapPhotoFromCamera = () => {
    const video = cameraVideoRef.current;
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement('canvas');
    const maxDim = 1080;
    let w = video.videoWidth;
    let h = video.videoHeight;
    if (w > maxDim || h > maxDim) {
      const ratio = Math.min(maxDim / w, maxDim / h);
      w = Math.round(w * ratio);
      h = Math.round(h * ratio);
    }
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (facingMode === 'user') {
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0, w, h);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    stopAllMediaStreams();
    setMediaType('image');
    setMediaData(dataUrl);
    setStep('preview');
  };

  const startVideoRecording = () => {
    const stream = cameraStreamRef.current;
    if (!stream || isRecording) return;
    setComposerError('');
    chunksRef.current = [];
    try {
      const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
        ? 'video/webm;codecs=vp8,opus'
        : MediaRecorder.isTypeSupported('video/webm')
        ? 'video/webm'
        : '';
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 750_000 })
        : new MediaRecorder(stream);

      mediaRecorderRef.current = recorder;
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'video/webm' });
        if (blob.size > MAX_MEDIA_BYTES) {
          setComposerError('Recorded video exceeds 45 MB limit. Try a shorter video.');
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === 'string') {
            stopAllMediaStreams();
            setMediaType('video');
            setMediaData(reader.result);
            setStep('preview');
          }
        };
        reader.readAsDataURL(blob);
      };

      recorder.start();
      setIsRecording(true);
      setRecordSeconds(0);
      recordTimerRef.current = window.setInterval(() => {
        setRecordSeconds((prev) => {
          if (prev >= MAX_VIDEO_SECONDS - 1) {
            recorder.stop();
            return MAX_VIDEO_SECONDS;
          }
          return prev + 1;
        });
      }, 1000);
    } catch {
      setComposerError('Video recording is not supported on this browser. Try Gallery upload.');
    }
  };

  const stopRecordingNow = () => {
    if (recordTimerRef.current) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    setIsRecording(false);
  };

  const startVoiceRecording = async () => {
    stopAllMediaStreams();
    setComposerError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      cameraStreamRef.current = stream;
      chunksRef.current = [];
      const recorder = new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === 'string') {
            stopAllMediaStreams();
            setMediaType('audio');
            setMediaData(reader.result);
            setStep('preview');
          }
        };
        reader.readAsDataURL(blob);
      };

      recorder.start();
      setIsRecording(true);
      setRecordSeconds(0);
      recordTimerRef.current = window.setInterval(() => {
        setRecordSeconds((prev) => {
          if (prev >= 59) {
            recorder.stop();
            return 60;
          }
          return prev + 1;
        });
      }, 1000);
    } catch {
      setComposerError('Microphone access denied.');
    }
  };

  const handleGalleryPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setComposerError('');

    const isImg = file.type.startsWith('image/');
    const isVid = file.type.startsWith('video/');
    if (!isImg && !isVid) {
      setComposerError('Please choose a photo or video file.');
      return;
    }
    if (file.size > MAX_MEDIA_BYTES) {
      setComposerError('Selected file exceeds 45 MB limit for status updates.');
      return;
    }

    if (isVid) {
      const duration = await getVideoFileDuration(file);
      if (duration > MAX_VIDEO_SECONDS) {
        setComposerError('Video status can be up to 5 minutes (05:00) maximum.');
        return;
      }
    }

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setMediaType(isVid ? 'video' : 'image');
        setMediaData(reader.result);
        setStep('preview');
      }
    };
    reader.readAsDataURL(file);
  };

  const handlePostStatus = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!content.trim() && !mediaData) return;
    setBusy(true);
    setComposerError('');

    const finalType = mediaData ? mediaType : 'text';
    const finalContent = content.trim();
    const finalMedia = mediaData;

    try {
      const res = await fetch('/api/social/statuses', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          content: finalContent,
          bgTheme,
          mediaType: finalType,
          mediaData: finalMedia,
          durationHours,
          isPinned,
          privacy,
          blockScreenshots
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed to publish story.');
      }

      if (data?.status) {
        setOptimisticStories((prev) => [data.status as ExtendedStatusItem, ...prev]);
      }
      resetComposer();
      await onRefresh();
    } catch (err: unknown) {
      setComposerError(
        err instanceof Error ? err.message : 'Network error publishing story. Please try again.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleOpenUserReel = (group: GroupedUserStories) => {
    if (group.stories.length === 0) return;
    setShowViewers(false);
    setIsPaused(false);
    setReelQueue(group.stories);
    setStoryElapsedSec(0);

    // Start at first unseen story for peers; start at 0 for own stories
    let startIdx = 0;
    if (group.username !== currentUsername) {
      const firstUnseen = group.stories.findIndex((s) => !isStorySeenByMe(s));
      if (firstUnseen >= 0) startIdx = firstUnseen;
    }

    setReelIndex(startIdx);
    const firstSt = group.stories[startIdx];
    const kind = detectMediaKind(firstSt);
    setStoryTotalSec(kind === 'video' ? MAX_VIDEO_SECONDS : PHOTO_MIN_VIEW_SECONDS);

    if (firstSt.username !== currentUsername) {
      markStorySeenLocally(Number(firstSt.id));
      fetch(`/api/social/statuses/${firstSt.id}/view`, {
        method: 'POST',
        headers: authHeaders()
      })
        .then(() => onRefresh())
        .catch(() => {});
    }
  };

  const handleDeleteStory = async (storyId: number) => {
    setOptimisticStories((prev) => prev.filter((s) => Number(s.id) !== Number(storyId)));
    setReelQueue((prev) => prev.filter((s) => Number(s.id) !== Number(storyId)));
    await fetch(`/api/social/statuses/${storyId}`, {
      method: 'DELETE',
      headers: authHeaders()
    }).catch(() => {});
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
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/*,video/*"
        onChange={handleGalleryPick}
        className="hidden"
      />

      {/* Add Status Launch Button */}
      <button
        type="button"
        onClick={() => {
          setComposerError('');
          setStep('picker');
        }}
        className={`w-full h-10 px-3 rounded-full text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition ${primaryPill}`}
      >
        <Plus className="w-4 h-4" /> Add Status
      </button>

      {/* YOUR OWN STATUS (Pinned on Top, Multiple Stories Combined) */}
      {myGroup && myGroup.stories.length > 0 && (
        <div className="space-y-1.5">
          <div className={`px-2 text-[10px] uppercase tracking-wider font-semibold ${textMuted}`}>
            My Status
          </div>
          {(() => {
            const latest = myGroup.stories[myGroup.stories.length - 1];
            const kind = detectMediaKind(latest);
            const totalViews = myGroup.stories.reduce(
              (sum, s) => sum + Number(s.view_count || 0),
              0
            );
            return (
              <div
                onClick={() => handleOpenUserReel(myGroup)}
                className={`p-2.5 rounded-2xl border flex items-center justify-between gap-2.5 cursor-pointer transition hover:border-[#0B996E]/60 ${subSurface}`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="relative shrink-0">
                    <div
                      className={`w-12 h-12 rounded-full overflow-hidden bg-gradient-to-br ${
                        BG_THEMES[latest.bg_theme || 'emerald'] || BG_THEMES.emerald
                      } text-white font-bold text-sm flex items-center justify-center ring-2 ring-[#0B996E]`}
                    >
                      {kind === 'image' && latest.media_data ? (
                        <img
                          src={latest.media_data}
                          alt=""
                          className="w-full h-full object-cover"
                        />
                      ) : kind === 'video' ? (
                        <Video className="w-4 h-4" />
                      ) : kind === 'audio' ? (
                        <Mic className="w-4 h-4" />
                      ) : (
                        myGroup.displayName.charAt(0).toUpperCase()
                      )}
                    </div>
                    {myGroup.stories.length > 1 && (
                      <span className="absolute -bottom-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#0B996E] text-white text-[10px] font-bold flex items-center justify-center border-2 border-[#0E1111]">
                        {myGroup.stories.length}
                      </span>
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-semibold text-xs truncate">
                        {myGroup.displayName} (You)
                      </span>
                      {myGroup.isPinned && <Pin className="w-3 h-3 text-[#0B996E] shrink-0" />}
                    </div>
                    <div className={`text-[11px] truncate ${textMuted}`}>
                      {latest.content ||
                        `${myGroup.stories.length} ${
                          myGroup.stories.length === 1 ? 'story' : 'stories'
                        }`}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <span className={`text-[10px] font-mono flex items-center gap-1 ${textMuted}`}>
                    <Eye className="w-3 h-3" /> {totalViews}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteStory(latest.id);
                    }}
                    title="Delete latest story"
                    className="p-1.5 rounded-full hover:bg-red-500/15 text-red-500 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* RECENT UPDATES (Unseen Only) */}
      <div className="space-y-1.5">
        <div className={`px-2 text-[10px] uppercase tracking-wider font-semibold ${textMuted}`}>
          Recent Updates ({unseenPeerGroups.length})
        </div>
        {unseenPeerGroups.length === 0 ? (
          <p className={`p-4 text-center text-xs ${textMuted}`}>
            No new unseen updates.
          </p>
        ) : (
          unseenPeerGroups.map((grp) => {
            const latest = grp.stories[grp.stories.length - 1];
            const kind = detectMediaKind(latest);
            return (
              <div
                key={grp.username}
                onClick={() => handleOpenUserReel(grp)}
                className={`p-2.5 rounded-2xl border border-[#0B996E]/60 hover:border-[#0B996E] flex items-center justify-between gap-2.5 cursor-pointer transition ${subSurface}`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="relative shrink-0">
                    <div
                      className={`w-12 h-12 rounded-full overflow-hidden bg-gradient-to-br ${
                        BG_THEMES[latest.bg_theme || 'emerald'] || BG_THEMES.emerald
                      } text-white font-bold text-sm flex items-center justify-center ring-2 ring-[#0B996E]`}
                    >
                      {kind === 'image' && latest.media_data ? (
                        <img
                          src={latest.media_data}
                          alt=""
                          className="w-full h-full object-cover"
                        />
                      ) : kind === 'video' ? (
                        <Video className="w-4 h-4" />
                      ) : kind === 'audio' ? (
                        <Mic className="w-4 h-4" />
                      ) : (
                        grp.displayName.charAt(0).toUpperCase()
                      )}
                    </div>
                    {grp.stories.length > 1 && (
                      <span className="absolute -bottom-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#0B996E] text-white text-[10px] font-bold flex items-center justify-center border-2 border-[#0E1111]">
                        {grp.stories.length}
                      </span>
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-semibold text-xs truncate">{grp.displayName}</span>
                      <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-[#0B996E]/15 text-[#0B996E] font-bold">
                        New
                      </span>
                    </div>
                    <div className={`text-[11px] truncate ${textMuted}`}>
                      {latest.content ||
                        `${grp.stories.length} ${
                          grp.stories.length === 1 ? 'update' : 'updates'
                        }`}
                    </div>
                  </div>
                </div>
                <span className={`text-[10px] font-mono shrink-0 ${textMuted}`}>
                  {new Date(grp.latestTime).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit'
                  })}
                </span>
              </div>
            );
          })
        )}
      </div>

      {/* VIEWED UPDATES (Already Seen by You) */}
      {viewedPeerGroups.length > 0 && (
        <div className="space-y-1.5 pt-1">
          <div className={`px-2 text-[10px] uppercase tracking-wider font-semibold ${textMuted}`}>
            Viewed Updates ({viewedPeerGroups.length})
          </div>
          {viewedPeerGroups.map((grp) => {
            const latest = grp.stories[grp.stories.length - 1];
            const kind = detectMediaKind(latest);
            return (
              <div
                key={grp.username}
                onClick={() => handleOpenUserReel(grp)}
                className={`p-2.5 rounded-2xl border flex items-center justify-between gap-2.5 cursor-pointer opacity-75 hover:opacity-100 transition ${subSurface}`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="relative shrink-0">
                    <div
                      className={`w-12 h-12 rounded-full overflow-hidden bg-gradient-to-br ${
                        BG_THEMES[latest.bg_theme || 'emerald'] || BG_THEMES.emerald
                      } text-white font-bold text-sm flex items-center justify-center ring-2 ring-zinc-500/40`}
                    >
                      {kind === 'image' && latest.media_data ? (
                        <img
                          src={latest.media_data}
                          alt=""
                          className="w-full h-full object-cover"
                        />
                      ) : kind === 'video' ? (
                        <Video className="w-4 h-4" />
                      ) : kind === 'audio' ? (
                        <Mic className="w-4 h-4" />
                      ) : (
                        grp.displayName.charAt(0).toUpperCase()
                      )}
                    </div>
                    {grp.stories.length > 1 && (
                      <span className="absolute -bottom-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-zinc-600 text-white text-[10px] font-bold flex items-center justify-center border-2 border-[#0E1111]">
                        {grp.stories.length}
                      </span>
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="font-semibold text-xs truncate">{grp.displayName}</div>
                    <div className={`text-[11px] truncate ${textMuted}`}>
                      Viewed • {latest.content || `${grp.stories.length} stories`}
                    </div>
                  </div>
                </div>
                <span className={`text-[10px] font-mono shrink-0 ${textMuted}`}>
                  {new Date(grp.latestTime).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit'
                  })}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* WHATSAPP+ ADD STATUS PICKER SHEET */}
      {step === 'picker' && (
        <div
          onClick={resetComposer}
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl border p-5 space-y-5 shadow-2xl ${cardSurface}`}
          >
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={resetComposer}
                className={`p-1.5 rounded-full cursor-pointer ${textMuted}`}
              >
                <X className="w-5 h-5" />
              </button>
              <h3 className="font-bold text-base">Add status</h3>
              <div className="w-8" />
            </div>

            {composerError && (
              <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-500 text-xs">
                {composerError}
              </div>
            )}

            <div className="grid grid-cols-4 gap-3 text-center">
              <button
                type="button"
                onClick={() => startCamera(facingMode)}
                className="flex flex-col items-center gap-1.5 cursor-pointer group"
              >
                <div className="w-14 h-14 rounded-full bg-[#0B996E]/15 border border-[#0B996E]/35 text-[#0B996E] flex items-center justify-center group-hover:scale-105 transition">
                  <Camera className="w-6 h-6" />
                </div>
                <span className="text-[11px] font-semibold">Camera</span>
              </button>

              <button
                type="button"
                onClick={() => galleryInputRef.current?.click()}
                className="flex flex-col items-center gap-1.5 cursor-pointer group"
              >
                <div className="w-14 h-14 rounded-full bg-indigo-500/15 border border-indigo-500/35 text-indigo-500 flex items-center justify-center group-hover:scale-105 transition">
                  <ImageIcon className="w-6 h-6" />
                </div>
                <span className="text-[11px] font-semibold">Gallery</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMediaType('text');
                  setMediaData(null);
                  setStep('text');
                }}
                className="flex flex-col items-center gap-1.5 cursor-pointer group"
              >
                <div className="w-14 h-14 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-500 flex items-center justify-center group-hover:scale-105 transition">
                  <Type className="w-6 h-6" />
                </div>
                <span className="text-[11px] font-semibold">Text</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setComposerError('');
                  setStep('voice');
                }}
                className="flex flex-col items-center gap-1.5 cursor-pointer group"
              >
                <div className="w-14 h-14 rounded-full bg-rose-500/15 border border-rose-500/35 text-rose-500 flex items-center justify-center group-hover:scale-105 transition">
                  <Mic className="w-6 h-6" />
                </div>
                <span className="text-[11px] font-semibold">Voice</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* LIVE CAMERA CAPTURE MODAL */}
      {step === 'camera' && (
        <div className="fixed inset-0 z-50 bg-black text-white flex flex-col">
          <div className="p-4 flex items-center justify-between bg-black/50 z-10">
            <button
              type="button"
              onClick={() => {
                stopAllMediaStreams();
                setStep('picker');
              }}
              className="p-2 rounded-full bg-white/10 hover:bg-white/20 cursor-pointer"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
            <div className="text-xs font-semibold text-center">
              {isRecording ? (
                <span className="px-3 py-1 rounded-full bg-red-600 font-mono">
                  REC {formatClock(recordSeconds)} / 05:00
                </span>
              ) : (
                <div>
                  <div>Snap Photo or Record Video</div>
                  <div className="text-[10px] opacity-75">
                    Default clip 00:30 • Up to 05:00 max
                  </div>
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                const next = facingMode === 'user' ? 'environment' : 'user';
                setFacingMode(next);
                startCamera(next);
              }}
              title="Switch Camera"
              className="p-2 rounded-full bg-white/10 hover:bg-white/20 cursor-pointer"
            >
              <RefreshCw className="w-5 h-5" />
            </button>
          </div>

          <div className="relative flex-1 flex items-center justify-center overflow-hidden">
            {composerError ? (
              <div className="p-6 text-center space-y-3 max-w-xs">
                <p className="text-sm text-amber-300">{composerError}</p>
                <button
                  type="button"
                  onClick={() => galleryInputRef.current?.click()}
                  className="px-4 py-2 rounded-full bg-[#0B996E] text-white text-xs font-semibold cursor-pointer"
                >
                  Choose from Gallery Instead
                </button>
              </div>
            ) : (
              <video
                ref={cameraVideoRef}
                autoPlay
                muted
                playsInline
                className={`w-full h-full object-cover ${
                  facingMode === 'user' ? 'scale-x-[-1]' : ''
                }`}
              />
            )}
          </div>

          <div className="p-6 bg-black/75 flex items-center justify-center gap-8">
            <button
              type="button"
              onClick={() => galleryInputRef.current?.click()}
              className="p-3 rounded-full bg-white/15 hover:bg-white/25 cursor-pointer"
              title="Open Gallery"
            >
              <ImageIcon className="w-5 h-5" />
            </button>

            {!isRecording ? (
              <>
                <button
                  type="button"
                  onClick={snapPhotoFromCamera}
                  title="Take Photo"
                  className="w-16 h-16 rounded-full border-4 border-white bg-white/25 hover:bg-white/40 cursor-pointer transition"
                />
                <button
                  type="button"
                  onClick={startVideoRecording}
                  title="Record Video (up to 5 minutes)"
                  className="w-12 h-12 rounded-full bg-red-600 hover:bg-red-500 flex items-center justify-center cursor-pointer transition"
                >
                  <Video className="w-5 h-5 text-white" />
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={stopRecordingNow}
                title="Stop Video Recording"
                className="w-16 h-16 rounded-full border-4 border-red-500 bg-red-600 flex items-center justify-center cursor-pointer animate-pulse"
              >
                <Square className="w-6 h-6 text-white fill-white" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* VOICE STATUS RECORDER MODAL */}
      {step === 'voice' && (
        <div
          className={`fixed inset-0 z-50 bg-gradient-to-br ${BG_THEMES[bgTheme]} text-white flex flex-col`}
        >
          <div className="p-4 flex items-center justify-between">
            <button
              type="button"
              onClick={() => {
                stopAllMediaStreams();
                setStep('picker');
              }}
              className="p-2 rounded-full bg-black/25 cursor-pointer"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
            <span className="text-sm font-bold">Voice Status</span>
            <div className="flex items-center gap-1.5">
              {Object.keys(BG_THEMES).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setBgTheme(key)}
                  className={`w-5 h-5 rounded-full bg-gradient-to-br ${BG_THEMES[key]} border border-white/60 cursor-pointer ${
                    bgTheme === key ? 'ring-2 ring-white' : ''
                  }`}
                />
              ))}
            </div>
          </div>

          <div className="flex-1 flex flex-col items-center justify-center gap-5 p-6 text-center">
            {composerError && (
              <div className="px-4 py-2 rounded-xl bg-black/40 text-amber-200 text-xs">
                {composerError}
              </div>
            )}
            <div
              className={`w-28 h-28 rounded-full bg-white/15 flex items-center justify-center ${
                isRecording ? 'animate-pulse ring-4 ring-white/40' : ''
              }`}
            >
              <Mic className="w-12 h-12" />
            </div>
            <div className="text-2xl font-mono font-bold">
              {formatClock(recordSeconds)} / 01:00
            </div>
            <p className="text-xs opacity-85">
              {isRecording
                ? 'Recording... tap Stop when done.'
                : 'Tap the button below to record a voice status.'}
            </p>
            <button
              type="button"
              onClick={isRecording ? stopRecordingNow : startVoiceRecording}
              className={`px-7 py-3 rounded-full font-bold text-sm cursor-pointer shadow-xl ${
                isRecording ? 'bg-red-600 text-white' : 'bg-white text-[#1B1B1B]'
              }`}
            >
              {isRecording ? 'Stop & Preview' : 'Start Recording'}
            </button>
          </div>
        </div>
      )}

      {/* TEXT CARD STATUS COMPOSER */}
      {step === 'text' && (
        <div
          className={`fixed inset-0 z-50 bg-gradient-to-br ${BG_THEMES[bgTheme]} text-white flex flex-col`}
        >
          <div className="p-4 flex items-center justify-between bg-black/15">
            <button
              type="button"
              onClick={() => setStep('picker')}
              className="p-2 rounded-full bg-black/25 cursor-pointer"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2">
              {Object.keys(BG_THEMES).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setBgTheme(key)}
                  className={`w-6 h-6 rounded-full bg-gradient-to-br ${BG_THEMES[key]} border border-white/70 cursor-pointer ${
                    bgTheme === key ? 'ring-2 ring-white scale-110' : ''
                  }`}
                />
              ))}
            </div>
            <button
              type="button"
              onClick={resetComposer}
              className="p-2 rounded-full bg-black/25 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="flex-1 flex items-center justify-center p-6">
            <textarea
              rows={4}
              maxLength={280}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Type a status..."
              autoFocus
              className="w-full max-w-md bg-transparent text-center text-2xl font-bold placeholder-white/60 focus:outline-none resize-none"
            />
          </div>

          <div className="p-4 bg-black/30 space-y-3">
            {composerError && (
              <div className="text-xs text-amber-200 text-center">{composerError}</div>
            )}
            <div className="flex flex-wrap items-center justify-center gap-2 text-xs">
              <select
                value={durationHours}
                onChange={(e) => setDurationHours(Number(e.target.value))}
                className="px-3 py-1.5 rounded-full bg-black/40 border border-white/25 text-white"
              >
                <option value={6}>6h</option>
                <option value={12}>12h</option>
                <option value={24}>24h</option>
                <option value={48}>48h</option>
              </select>
              <select
                value={privacy}
                onChange={(e) => setPrivacy(e.target.value as 'everyone' | 'contacts')}
                className="px-3 py-1.5 rounded-full bg-black/40 border border-white/25 text-white"
              >
                <option value="everyone">Everyone</option>
                <option value="contacts">Contacts Only</option>
              </select>
              <button
                type="button"
                onClick={() => setIsPinned((v) => !v)}
                className={`px-3 py-1.5 rounded-full border text-xs font-semibold cursor-pointer ${
                  isPinned ? 'bg-white text-[#1B1B1B] border-white' : 'bg-black/40 border-white/25'
                }`}
              >
                {isPinned ? 'Pinned ✓' : 'Pin'}
              </button>
              <button
                type="button"
                onClick={() => setBlockScreenshots((v) => !v)}
                className={`px-3 py-1.5 rounded-full border text-xs font-semibold cursor-pointer ${
                  blockScreenshots
                    ? 'bg-white text-[#1B1B1B] border-white'
                    : 'bg-black/40 border-white/25'
                }`}
              >
                {blockScreenshots ? 'Alert ON ✓' : 'Screenshot Alert'}
              </button>
            </div>

            <div className="flex justify-center">
              <button
                type="button"
                disabled={busy || !content.trim()}
                onClick={() => handlePostStatus()}
                className="px-8 py-3 rounded-full bg-white text-[#065F46] font-bold text-sm flex items-center gap-2 cursor-pointer disabled:opacity-50 shadow-xl"
              >
                <Send className="w-4 h-4" /> {busy ? 'Posting...' : 'Publish Status'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* FULL-SCREEN MEDIA PREVIEW + CAPTION BAR */}
      {step === 'preview' && mediaData && (
        <form
          onSubmit={handlePostStatus}
          className="fixed inset-0 z-50 bg-black text-white flex flex-col"
        >
          <div className="p-4 flex items-center justify-between bg-black/60 z-10">
            <button
              type="button"
              onClick={() => {
                setMediaData(null);
                setStep('picker');
              }}
              className="p-2 rounded-full bg-white/15 hover:bg-white/25 cursor-pointer"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
            <span className="text-xs font-semibold uppercase tracking-wider opacity-85">
              Preview &amp; Add Caption
            </span>
            <button
              type="button"
              onClick={resetComposer}
              className="p-2 rounded-full bg-white/15 hover:bg-white/25 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="flex-1 flex items-center justify-center p-4 overflow-hidden">
            {mediaType === 'image' && (
              <img
                src={mediaData}
                alt="Preview"
                className="max-h-full max-w-full rounded-2xl object-contain"
              />
            )}
            {mediaType === 'video' && (
              <video
                src={mediaData}
                controls
                autoPlay
                playsInline
                className="max-h-full max-w-full rounded-2xl"
              />
            )}
            {mediaType === 'audio' && (
              <div
                className={`w-full max-w-sm p-8 rounded-3xl bg-gradient-to-br ${BG_THEMES[bgTheme]} flex flex-col items-center gap-4 shadow-2xl`}
              >
                <Volume2 className="w-14 h-14 text-white" />
                <span className="text-sm font-bold">Voice Status Ready</span>
                <audio src={mediaData} controls className="w-full" />
              </div>
            )}
          </div>

          <div className="p-4 bg-black/85 border-t border-white/10 space-y-3">
            {composerError && (
              <div className="text-xs text-amber-300 text-center">{composerError}</div>
            )}

            <div className="flex flex-wrap items-center justify-center gap-2 text-[11px]">
              <select
                value={durationHours}
                onChange={(e) => setDurationHours(Number(e.target.value))}
                className="px-2.5 py-1 rounded-full bg-white/10 border border-white/20 text-white"
              >
                <option value={6} className="text-black">6 hours</option>
                <option value={12} className="text-black">12 hours</option>
                <option value={24} className="text-black">24 hours</option>
                <option value={48} className="text-black">48 hours</option>
              </select>
              <select
                value={privacy}
                onChange={(e) => setPrivacy(e.target.value as 'everyone' | 'contacts')}
                className="px-2.5 py-1 rounded-full bg-white/10 border border-white/20 text-white"
              >
                <option value="everyone" className="text-black">Everyone</option>
                <option value="contacts" className="text-black">Contacts Only</option>
              </select>
              <button
                type="button"
                onClick={() => setIsPinned((v) => !v)}
                className={`px-2.5 py-1 rounded-full border cursor-pointer flex items-center gap-1 ${
                  isPinned ? 'bg-[#0B996E] border-[#0B996E]' : 'bg-white/10 border-white/20'
                }`}
              >
                {isPinned && <Check className="w-3 h-3" />} Pin
              </button>
              <button
                type="button"
                onClick={() => setBlockScreenshots((v) => !v)}
                className={`px-2.5 py-1 rounded-full border cursor-pointer flex items-center gap-1 ${
                  blockScreenshots ? 'bg-[#0B996E] border-[#0B996E]' : 'bg-white/10 border-white/20'
                }`}
              >
                {blockScreenshots && <Check className="w-3 h-3" />} Screenshot Alert
              </button>
            </div>

            <div className="flex items-center gap-2 max-w-xl mx-auto">
              <input
                type="text"
                maxLength={280}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder="Add a caption..."
                className="flex-1 min-w-0 h-11 px-4 rounded-full bg-white/15 border border-white/20 text-sm text-white placeholder-white/60 focus:outline-none focus:border-[#0B996E]"
              />
              <button
                type="submit"
                disabled={busy}
                className="h-11 px-5 rounded-full bg-[#0B996E] hover:bg-[#0EA97A] text-white font-semibold text-sm flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
              >
                <Send className="w-4 h-4" /> {busy ? '...' : 'Post'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* FULLSCREEN STORY REEL VIEWER (Segmented Bars + Pause/Resume + Skip + Min 30s Photo / Up to 5m Video) */}
      {activeStory && (
        <div
          onClick={() => {
            setReelQueue([]);
            setReelIndex(0);
          }}
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-md rounded-3xl overflow-hidden shadow-2xl bg-gradient-to-br ${
              BG_THEMES[activeStory.bg_theme || 'emerald'] || BG_THEMES.emerald
            } text-white flex flex-col max-h-[90dvh]`}
          >
            {/* Segmented Story Progress Bars */}
            <div className="px-3 pt-2.5 pb-1 bg-black/25 flex items-center gap-1">
              {reelQueue.map((st, idx) => {
                const pct =
                  idx < reelIndex
                    ? 100
                    : idx === reelIndex && storyTotalSec > 0
                    ? Math.min(100, Math.max(0, (storyElapsedSec / storyTotalSec) * 100))
                    : 0;
                return (
                  <div key={st.id} className="h-1 flex-1 rounded-full bg-white/25 overflow-hidden">
                    <div
                      className="h-full bg-white transition-all duration-200"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                );
              })}
            </div>

            {/* Header with Pause & Skip Controls */}
            <div className="px-4 py-3 flex items-center justify-between gap-2 bg-black/25">
              <div className="min-w-0">
                <div className="font-bold text-sm truncate">
                  {activeStory.display_name || activeStory.username}{' '}
                  <span className="text-[11px] font-mono opacity-75">
                    ({reelIndex + 1}/{reelQueue.length})
                  </span>
                </div>
                <div className="text-[11px] opacity-85 flex items-center gap-2">
                  <span>@{activeStory.username}</span>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3 h-3" />
                    {new Date(activeStory.created_at).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit'
                    })}
                  </span>
                  <span className="font-mono">
                    {formatClock(storyElapsedSec)} / {formatClock(storyTotalSec)}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={goPrevStory}
                  disabled={reelIndex === 0}
                  title="Previous story"
                  className="p-1.5 rounded-full bg-black/30 hover:bg-black/50 disabled:opacity-35 cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setIsPaused((p) => !p)}
                  title={isPaused ? 'Resume story' : 'Pause story'}
                  className="p-1.5 rounded-full bg-black/30 hover:bg-black/50 cursor-pointer"
                >
                  {isPaused ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
                </button>
                <button
                  type="button"
                  onClick={goNextStory}
                  title="Skip to next story"
                  className="p-1.5 rounded-full bg-black/30 hover:bg-black/50 cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setReelQueue([]);
                    setReelIndex(0);
                  }}
                  title="Close"
                  className="p-1.5 rounded-full bg-black/30 hover:bg-black/50 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Body */}
            <div className="p-5 min-h-[300px] flex-1 overflow-y-auto flex flex-col items-center justify-center text-center gap-4">
              {detectMediaKind(activeStory) === 'image' && activeStory.media_data && (
                <img
                  src={activeStory.media_data}
                  alt="Story"
                  className="max-h-80 rounded-2xl object-contain shadow-lg"
                />
              )}
              {detectMediaKind(activeStory) === 'video' && activeStory.media_data && (
                <video
                  ref={storyVideoRef}
                  src={activeStory.media_data}
                  controls
                  autoPlay
                  playsInline
                  onLoadedMetadata={() => {
                    const dur = storyVideoRef.current?.duration;
                    if (dur && Number.isFinite(dur) && dur > 0) {
                      setStoryTotalSec(Math.min(dur, MAX_VIDEO_SECONDS));
                    }
                  }}
                  onEnded={goNextStory}
                  className="max-h-80 w-full rounded-2xl bg-black shadow-lg"
                />
              )}
              {detectMediaKind(activeStory) === 'audio' && activeStory.media_data && (
                <div className="w-full p-5 rounded-2xl bg-black/25 space-y-3">
                  <Volume2 className="w-10 h-10 mx-auto" />
                  <audio src={activeStory.media_data} controls autoPlay className="w-full" />
                </div>
              )}
              {activeStory.content && (
                <p className="text-base font-semibold leading-relaxed whitespace-pre-wrap">
                  {activeStory.content}
                </p>
              )}
            </div>

            {/* Footer */}
            <div className="px-4 py-3 bg-black/30 space-y-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="flex items-center gap-1.5 opacity-85">
                  <Shield className="w-3.5 h-3.5" />
                  {activeStory.block_screenshots ? 'Screenshot Protected' : 'Xongjog Story'}
                  {isPaused && <span className="font-bold">• Paused</span>}
                </span>
                {activeStory.username === currentUsername && (
                  <button
                    type="button"
                    onClick={() => setShowViewers((v) => !v)}
                    className="flex items-center gap-1 font-semibold underline cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5" /> {activeStory.view_count || 0} views
                  </button>
                )}
              </div>

              {showViewers && activeStory.username === currentUsername && (
                <div className="pt-2 border-t border-white/15 text-xs space-y-1 max-h-28 overflow-y-auto">
                  {activeStory.viewers && activeStory.viewers.length > 0 ? (
                    activeStory.viewers.map((v) => (
                      <div key={v} className="font-mono opacity-90">
                        @{v}
                      </div>
                    ))
                  ) : (
                    <div className="opacity-70">No viewers yet.</div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}