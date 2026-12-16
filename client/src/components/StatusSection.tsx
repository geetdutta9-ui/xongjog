import React, { useEffect, useRef, useState } from 'react';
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
};

type ComposerStep = 'closed' | 'picker' | 'camera' | 'voice' | 'text' | 'preview';

const BG_THEMES: Record<string, string> = {
  emerald: 'from-[#0B996E] to-[#065F46]',
  indigo: 'from-[#4F46E5] to-[#312E81]',
  amber: 'from-[#D97706] to-[#92400E]',
  rose: 'from-[#E11D48] to-[#881337]',
  ocean: 'from-[#0284C7] to-[#1E3A8A]',
  charcoal: 'from-[#27272A] to-[#09090B]'
};

const MAX_MEDIA_BYTES = 6.5 * 1024 * 1024; // Fits safely inside Express 10MB JSON limit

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

  // Story Viewer state
  const [activeStory, setActiveStory] = useState<ExtendedStatusItem | null>(null);
  const [showViewers, setShowViewers] = useState(false);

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

  // Start Live Camera for Photo or Video Capture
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
        ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 900_000 })
        : new MediaRecorder(stream);

      mediaRecorderRef.current = recorder;
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'video/webm' });
        if (blob.size > MAX_MEDIA_BYTES) {
          setComposerError('Recorded video is too large (max ~6.5 MB). Try a shorter clip.');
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
          if (prev >= 19) {
            recorder.stop();
            return 20;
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

  // Voice Status Recorder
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
          if (prev >= 29) {
            recorder.stop();
            return 30;
          }
          return prev + 1;
        });
      }, 1000);
    } catch {
      setComposerError('Microphone access denied.');
    }
  };

  // Gallery Picker (Photo or Video)
  const handleGalleryPick = (e: React.ChangeEvent<HTMLInputElement>) => {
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
      setComposerError('Selected file is too large (max 6.5 MB for stories).');
      return;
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
    try {
      const res = await fetch('/api/social/statuses', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          content: content.trim(),
          bgTheme,
          mediaType: mediaData ? mediaType : 'text',
          mediaData,
          durationHours,
          isPinned,
          privacy,
          blockScreenshots
        })
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Failed to publish story.');
      }
      resetComposer();
      await onRefresh();
    } catch (err: unknown) {
      setComposerError(err instanceof Error ? err.message : 'Failed to post story.');
    } finally {
      setBusy(false);
    }
  };

  const handleOpenStory = async (story: ExtendedStatusItem) => {
    setShowViewers(false);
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

  const allStatuses = statuses as ExtendedStatusItem[];
  const myStatuses = allStatuses.filter((s) => s.username === currentUsername);
  const peerStatuses = allStatuses.filter((s) => s.username !== currentUsername);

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

      {/* My Status Section */}
      {myStatuses.length > 0 && (
        <div className="space-y-1.5">
          <div className={`px-2 text-[10px] uppercase tracking-wider font-semibold ${textMuted}`}>
            My Status ({myStatuses.length})
          </div>
          {myStatuses.map((st) => {
            const kind = detectMediaKind(st);
            return (
              <div
                key={st.id}
                onClick={() => handleOpenStory(st)}
                className={`p-2.5 rounded-2xl border flex items-center justify-between gap-2.5 cursor-pointer transition hover:border-[#0B996E]/50 ${subSurface}`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className={`w-11 h-11 rounded-full overflow-hidden bg-gradient-to-br ${
                      BG_THEMES[st.bg_theme || 'emerald'] || BG_THEMES.emerald
                    } text-white font-bold text-sm flex items-center justify-center shrink-0 ring-2 ring-[#0B996E]`}
                  >
                    {kind === 'image' && st.media_data ? (
                      <img src={st.media_data} alt="" className="w-full h-full object-cover" />
                    ) : kind === 'video' ? (
                      <Video className="w-4 h-4" />
                    ) : kind === 'audio' ? (
                      <Mic className="w-4 h-4" />
                    ) : (
                      (st.display_name || st.username).charAt(0).toUpperCase()
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-semibold text-xs truncate">
                        {st.display_name || st.username} (You)
                      </span>
                      {st.is_pinned && <Pin className="w-3 h-3 text-[#0B996E] shrink-0" />}
                    </div>
                    <div className={`text-[11px] truncate ${textMuted}`}>
                      {st.content ||
                        (kind === 'video'
                          ? 'Video status'
                          : kind === 'audio'
                          ? 'Voice status'
                          : 'Photo status')}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <span className={`text-[10px] font-mono flex items-center gap-1 ${textMuted}`}>
                    <Eye className="w-3 h-3" /> {st.view_count || 0}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteStory(st.id);
                    }}
                    title="Delete status"
                    className="p-1.5 rounded-full hover:bg-red-500/15 text-red-500 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Recent Updates from Contacts / Peers */}
      <div className="space-y-1.5">
        <div className={`px-2 text-[10px] uppercase tracking-wider font-semibold ${textMuted}`}>
          Recent Updates ({peerStatuses.length})
        </div>
        {peerStatuses.length === 0 ? (
          <p className={`p-5 text-center text-xs ${textMuted}`}>
            No updates from others yet. New stories will appear here in real time.
          </p>
        ) : (
          peerStatuses.map((st) => {
            const kind = detectMediaKind(st);
            return (
              <div
                key={st.id}
                onClick={() => handleOpenStory(st)}
                className={`p-2.5 rounded-2xl border flex items-center justify-between gap-2.5 cursor-pointer transition hover:border-[#0B996E]/50 ${subSurface}`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className={`w-11 h-11 rounded-full overflow-hidden bg-gradient-to-br ${
                      BG_THEMES[st.bg_theme || 'emerald'] || BG_THEMES.emerald
                    } text-white font-bold text-sm flex items-center justify-center shrink-0 ring-2 ring-[#0B996E]`}
                  >
                    {kind === 'image' && st.media_data ? (
                      <img src={st.media_data} alt="" className="w-full h-full object-cover" />
                    ) : kind === 'video' ? (
                      <Video className="w-4 h-4" />
                    ) : kind === 'audio' ? (
                      <Mic className="w-4 h-4" />
                    ) : (
                      (st.display_name || st.username).charAt(0).toUpperCase()
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-semibold text-xs truncate">
                        {st.display_name || st.username}
                      </span>
                      {st.is_pinned && <Pin className="w-3 h-3 text-[#0B996E] shrink-0" />}
                    </div>
                    <div className={`text-[11px] truncate ${textMuted}`}>
                      {st.content ||
                        (kind === 'video'
                          ? 'Video status'
                          : kind === 'audio'
                          ? 'Voice status'
                          : 'Photo status')}
                    </div>
                  </div>
                </div>
                <span className={`text-[10px] font-mono shrink-0 ${textMuted}`}>
                  {new Date(st.created_at).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit'
                  })}
                </span>
              </div>
            );
          })
        )}
      </div>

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

            {/* 4 Quick Mode Circles (WhatsApp+ Style) */}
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

            {/* Big Visual Action Tiles */}
            <div className="grid grid-cols-2 gap-3 pt-1">
              <button
                type="button"
                onClick={() => startCamera(facingMode)}
                className={`p-5 rounded-2xl border flex flex-col items-center justify-center gap-2 cursor-pointer transition hover:border-[#0B996E] ${subSurface}`}
              >
                <Camera className="w-7 h-7 text-[#0B996E]" />
                <span className="text-xs font-bold">Take Photo / Video</span>
                <span className={`text-[10px] ${textMuted}`}>Live camera capture</span>
              </button>

              <button
                type="button"
                onClick={() => galleryInputRef.current?.click()}
                className={`p-5 rounded-2xl border flex flex-col items-center justify-center gap-2 cursor-pointer transition hover:border-[#0B996E] ${subSurface}`}
              >
                <ImageIcon className="w-7 h-7 text-indigo-500" />
                <span className="text-xs font-bold">Choose from Device</span>
                <span className={`text-[10px] ${textMuted}`}>Photos &amp; short videos</span>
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
            <div className="text-xs font-semibold">
              {isRecording ? (
                <span className="px-3 py-1 rounded-full bg-red-600 font-mono">
                  REC 00:{String(recordSeconds).padStart(2, '0')} / 00:20
                </span>
              ) : (
                'Snap Photo or Record Video'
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
                  title="Record Video"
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
              00:{String(recordSeconds).padStart(2, '0')} / 00:30
            </div>
            <p className="text-xs opacity-85">
              {isRecording ? 'Recording... tap Stop when done.' : 'Tap the button below to record a voice status.'}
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

      {/* FULL-SCREEN MEDIA PREVIEW + CAPTION BAR (STEP 2 OF WHATSAPP+ FLOW) */}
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
              <div className="text-xs text-red-400 text-center">{composerError}</div>
            )}

            {/* Quick Options Row */}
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

            {/* WhatsApp-Style Caption Input + Send FAB */}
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

      {/* FULLSCREEN STORY VIEWER MODAL */}
      {activeStory && (
        <div
          onClick={() => setActiveStory(null)}
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-md rounded-3xl overflow-hidden shadow-2xl bg-gradient-to-br ${
              BG_THEMES[activeStory.bg_theme || 'emerald'] || BG_THEMES.emerald
            } text-white flex flex-col max-h-[90dvh]`}
          >
            {/* Header */}
            <div className="p-4 flex items-center justify-between bg-black/25">
              <div>
                <div className="font-bold text-sm">
                  {activeStory.display_name || activeStory.username}
                </div>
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
                className="p-1.5 rounded-full bg-black/30 hover:bg-black/50 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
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
                  src={activeStory.media_data}
                  controls
                  autoPlay
                  playsInline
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