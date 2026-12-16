import React, { useEffect, useRef, useState } from 'react';
import {
  Send,
  Smile,
  Mic,
  Square,
  Plus,
  X,
  BarChart2,
  Calendar,
  User,
  HardDriveUpload,
  Lock,
  FileText,
  Image as ImageIcon,
  Camera,
  Headphones,
  Sticker,
  RefreshCw,
  Upload,
  Reply,
  Clock
} from 'lucide-react';
import type { ContactUser } from '../types';

export interface ReplyTargetInfo {
  packetId: string;
  sender: string;
  preview: string;
}

export interface EphemeralMediaOptions {
  viewOnce: boolean;
  viewDurationSec: number;
  caption?: string;
  asDocument?: boolean;
}

interface ChatComposerProps {
  draft: string;
  onDraftChange: (val: string) => void;
  onSendText: (text: string) => void;
  onSendFile: (file: File, options?: EphemeralMediaOptions) => void;
  onSendLargeP2P: (file: File) => void;
  replyTo?: ReplyTargetInfo | null;
  onClearReply?: () => void;
  contacts: ContactUser[];
  sending: boolean;
  isDirectChat: boolean;
  lockedMessage?: string;
}

const MAX_INLINE_FILE_BYTES = 3.5 * 1024 * 1024;

const QUICK_EMOJIS = [
  '😀', '😂', '🥰', '😎', '🤩', '🥳', '😭', '😡', '🤔', '🙏',
  '👍', '👎', '👏', '🤝', '🔥', '❤️', '💯', '✨', '🎉', '🚀',
  '☕', '🍕', '🎵', '📌', '✅', '⚡', '💡', '🛡️', '🔒', '👀'
];

const QUICK_EMOTES = [
  { emoji: '🔥', label: 'On Fire!', bg: 'from-orange-500 to-rose-600' },
  { emoji: '🎉', label: 'Congrats!', bg: 'from-emerald-500 to-teal-600' },
  { emoji: '🤝', label: 'Deal!', bg: 'from-indigo-500 to-blue-600' },
  { emoji: '❤️', label: 'Love It!', bg: 'from-pink-500 to-rose-500' }
];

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

export default function ChatComposer({
  draft,
  onDraftChange,
  onSendText,
  onSendFile,
  onSendLargeP2P,
  replyTo,
  onClearReply,
  contacts,
  sending,
  isDirectChat,
  lockedMessage
}: ChatComposerProps) {
  const isDark = useSyncedDarkTheme();

  const docInputRef = useRef<HTMLInputElement | null>(null);
  const mediaInputRef = useRef<HTMLInputElement | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const stickerInputRef = useRef<HTMLInputElement | null>(null);
  const p2pInputRef = useRef<HTMLInputElement | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  // Live camera refs & state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const [capturedPhotoUrl, setCapturedPhotoUrl] = useState<string | null>(null);
  const [cameraError, setCameraError] = useState('');

  // Staged Media Preview Modal (for Pasted Screenshots, Photos, Videos & Audio + View-Once 1x Toggle)
  const [stagedMedia, setStagedMedia] = useState<{
    file: File;
    previewUrl: string;
    kind: 'image' | 'video' | 'audio';
  } | null>(null);
  const [stagedCaption, setStagedCaption] = useState('');
  const [viewOnceEnabled, setViewOnceEnabled] = useState(false);
  const [viewDurationSec, setViewDurationSec] = useState<number>(10);

  // Custom Sticker preview state
  const [stickerPreviewUrl, setStickerPreviewUrl] = useState<string | null>(null);

  // Popovers & Modals
  const [showEmoji, setShowEmoji] = useState(false);
  const [emojiTab, setEmojiTab] = useState<'emojis' | 'emotes'>('emojis');
  const [showRichMenu, setShowRichMenu] = useState(false);
  const [richModal, setRichModal] = useState<
    'camera' | 'sticker' | 'poll' | 'event' | 'contact' | null
  >(null);
  const [recording, setRecording] = useState(false);

  // Poll modal state
  const [pollQuestion, setPollQuestion] = useState('');
  const [pollOptions, setPollOptions] = useState(['Yes', 'No']);

  // Event modal state
  const [eventTitle, setEventTitle] = useState('');
  const [eventDate, setEventDate] = useState('');
  const [eventLocation, setEventLocation] = useState('');

  const stopCameraStream = () => {
    if (cameraStreamRef.current) {
      cameraStreamRef.current.getTracks().forEach((track) => track.stop());
      cameraStreamRef.current = null;
    }
  };

  useEffect(() => {
    if (richModal !== 'camera') {
      stopCameraStream();
      setCapturedPhotoUrl(null);
      setCameraError('');
      return;
    }

    let cancelled = false;
    setCameraError('');
    setCapturedPhotoUrl(null);

    navigator.mediaDevices
      ?.getUserMedia({ video: { facingMode: 'user' }, audio: false })
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        cameraStreamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCameraError('Camera access was blocked or no webcam was detected.');
        }
      });

    return () => {
      cancelled = true;
      stopCameraStream();
    };
  }, [richModal]);

  const borderClass = isDark ? 'border-[#242B2B]' : 'border-[#EAEAE4]';
  const surfaceClass = isDark ? 'bg-[#151919]' : 'bg-white';
  const subSurface = isDark
    ? 'bg-[#0E1111] border-[#252C2C] text-zinc-100 placeholder-zinc-500'
    : 'bg-[#FAF9F5] border-[#E5E5DF] text-[#1B1B1B] placeholder-[#8A8D93]';
  const iconBtn = isDark
    ? 'bg-[#1B2121] border-[#2A3232] text-zinc-300 hover:text-white hover:border-[#0B996E]/60'
    : 'bg-[#F5F5F0] border-[#E5E5DF] text-[#3F434A] hover:text-[#1B1B1B] hover:bg-[#ECECE5]';
  const primaryPill = isDark
    ? 'bg-[#0B996E] hover:bg-[#0EA97A] text-white'
    : 'bg-[#1B1B1B] hover:bg-[#313131] text-white';
  const menuRowHover = isDark
    ? 'hover:bg-white/5 text-zinc-100'
    : 'hover:bg-[#F5F5F0] text-[#1B1B1B]';

  if (lockedMessage) {
    return (
      <div
        className={`px-4 py-3.5 border-t flex items-center justify-center gap-2 text-xs font-medium ${surfaceClass} ${borderClass} ${
          isDark ? 'text-zinc-400' : 'text-[#64686E]'
        }`}
      >
        <Lock className="w-3.5 h-3.5 text-[#0B996E]" />
        <span>{lockedMessage}</span>
      </div>
    );
  }

  const stageMediaFile = (file: File, defaultViewOnce = false) => {
    if (file.size > MAX_INLINE_FILE_BYTES) {
      onSendLargeP2P(file);
      return;
    }
    const kind: 'image' | 'video' | 'audio' = file.type.startsWith('video/')
      ? 'video'
      : file.type.startsWith('audio/')
      ? 'audio'
      : 'image';

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setStagedMedia({ file, previewUrl: reader.result, kind });
        setStagedCaption('');
        setViewOnceEnabled(defaultViewOnce);
        setViewDurationSec(kind === 'image' ? 10 : 0);
      }
    };
    reader.readAsDataURL(file);
  };

  // Clipboard Screenshot / Image Paste Handler (Ctrl+V)
  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        e.preventDefault();
        const blob = item.getAsFile();
        if (!blob) return;
        const ext = item.type.split('/')[1] || 'png';
        const screenshotFile = new File([blob], `screenshot-${Date.now()}.${ext}`, {
          type: item.type
        });
        stageMediaFile(screenshotFile, false);
        return;
      }
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || sending) return;
    onSendText(trimmed);
    setShowEmoji(false);
    setShowRichMenu(false);
  };

  const handleDocPicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_INLINE_FILE_BYTES) {
      onSendLargeP2P(file);
    } else {
      onSendFile(file, {
        viewOnce: false,
        viewDurationSec: 0,
        asDocument: true
      });
    }
  };

  const handleMediaOrAudioPicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    stageMediaFile(file, false);
  };

  const handleP2PPicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    onSendLargeP2P(file);
  };

  const captureFromWebcam = () => {
    const video = videoRef.current;
    if (!video) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
    setCapturedPhotoUrl(dataUrl);
  };

  const sendCapturedPhoto = async (asViewOnce = false) => {
    if (!capturedPhotoUrl) return;
    const res = await fetch(capturedPhotoUrl);
    const blob = await res.blob();
    const photoFile = new File([blob], `camera-${Date.now()}.jpg`, { type: 'image/jpeg' });
    onSendFile(photoFile, {
      viewOnce: asViewOnce,
      viewDurationSec: asViewOnce ? 10 : 0
    });
    setRichModal(null);
  };

  const handleStickerImagePicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !file.type.startsWith('image/')) return;

    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const size = 256;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const scale = Math.min(size / img.width, size / img.height);
        const w = img.width * scale;
        const h = img.height * scale;
        ctx.clearRect(0, 0, size, size);
        ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
        setStickerPreviewUrl(canvas.toDataURL('image/png'));
      };
      if (typeof reader.result === 'string') img.src = reader.result;
    };
    reader.readAsDataURL(file);
  };

  const sendCustomSticker = () => {
    if (!stickerPreviewUrl) return;
    onSendText(`CW_RICH::${JSON.stringify({ type: 'sticker', dataUrl: stickerPreviewUrl })}`);
    setStickerPreviewUrl(null);
    setRichModal(null);
  };

  const toggleVoiceRecording = async () => {
    if (recording) {
      mediaRecorderRef.current?.stop();
      setRecording(false);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      audioChunksRef.current = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
        const voiceFile = new File([blob], `voice-${Date.now()}.webm`, { type: 'audio/webm' });
        stageMediaFile(voiceFile, false);
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch {
      setRecording(false);
    }
  };

  const submitPoll = (e: React.FormEvent) => {
    e.preventDefault();
    const q = pollQuestion.trim();
    const opts = pollOptions.map((o) => o.trim()).filter(Boolean);
    if (!q || opts.length < 2) return;
    onSendText(`CW_RICH::${JSON.stringify({ type: 'poll', question: q, options: opts })}`);
    setPollQuestion('');
    setPollOptions(['Yes', 'No']);
    setRichModal(null);
  };

  const submitEvent = (e: React.FormEvent) => {
    e.preventDefault();
    if (!eventTitle.trim()) return;
    onSendText(
      `CW_RICH::${JSON.stringify({
        type: 'event',
        title: eventTitle.trim(),
        date: eventDate || null,
        location: eventLocation.trim() || null
      })}`
    );
    setEventTitle('');
    setEventDate('');
    setEventLocation('');
    setRichModal(null);
  };

  return (
    <div className={`relative border-t px-3 sm:px-4 py-3 shrink-0 ${surfaceClass} ${borderClass}`}>
      {/* Hidden Specialized File Inputs */}
      <input
        ref={docInputRef}
        type="file"
        onChange={handleDocPicked}
        className="hidden"
      />
      <input
        ref={mediaInputRef}
        type="file"
        accept="image/*,video/*"
        onChange={handleMediaOrAudioPicked}
        className="hidden"
      />
      <input
        ref={audioInputRef}
        type="file"
        accept="audio/*"
        onChange={handleMediaOrAudioPicked}
        className="hidden"
      />
      <input
        ref={stickerInputRef}
        type="file"
        accept="image/*"
        onChange={handleStickerImagePicked}
        className="hidden"
      />
      <input ref={p2pInputRef} type="file" onChange={handleP2PPicked} className="hidden" />

      {/* Quoted Reply Banner */}
      {replyTo && (
        <div
          className={`mb-2.5 px-3 py-2 rounded-2xl border-l-4 border-[#0B996E] flex items-center justify-between gap-2 text-xs ${subSurface}`}
        >
          <div className="min-w-0">
            <div className="font-semibold text-[#0B996E] flex items-center gap-1">
              <Reply className="w-3 h-3" /> Replying to @{replyTo.sender}
            </div>
            <div className="truncate opacity-80 mt-0.5">{replyTo.preview}</div>
          </div>
          <button
            type="button"
            onClick={onClearReply}
            className="p-1 rounded-full opacity-70 hover:opacity-100 cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Emoji & Quick Emote Popover */}
      {showEmoji && (
        <div
          className={`absolute bottom-full left-3 mb-2 w-72 p-2.5 rounded-2xl border shadow-xl z-20 space-y-2 ${surfaceClass} ${borderClass}`}
        >
          <div className="flex items-center gap-1 border-b pb-1.5 border-inherit">
            <button
              type="button"
              onClick={() => setEmojiTab('emojis')}
              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer ${
                emojiTab === 'emojis'
                  ? isDark
                    ? 'bg-[#0B996E] text-white'
                    : 'bg-[#DCFCE7] text-[#065F46]'
                  : 'opacity-70'
              }`}
            >
              Emojis
            </button>
            <button
              type="button"
              onClick={() => setEmojiTab('emotes')}
              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer ${
                emojiTab === 'emotes'
                  ? isDark
                    ? 'bg-[#0B996E] text-white'
                    : 'bg-[#DCFCE7] text-[#065F46]'
                  : 'opacity-70'
              }`}
            >
              Emote Cards
            </button>
          </div>

          {emojiTab === 'emojis' ? (
            <div className="grid grid-cols-10 gap-0.5">
              {QUICK_EMOJIS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => onDraftChange(`${draft}${emoji}`)}
                  className="w-7 h-7 rounded-lg hover:bg-[#DCFCE7]/70 flex items-center justify-center text-base cursor-pointer transition"
                >
                  {emoji}
                </button>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-1.5">
              {QUICK_EMOTES.map((em) => (
                <button
                  key={em.label}
                  type="button"
                  onClick={() => {
                    onSendText(
                      `CW_RICH::${JSON.stringify({
                        type: 'emote',
                        emoji: em.emoji,
                        label: em.label,
                        bg: em.bg
                      })}`
                    );
                    setShowEmoji(false);
                  }}
                  className={`px-2.5 py-2 rounded-xl bg-gradient-to-r ${em.bg} text-white font-bold text-xs flex items-center gap-1.5 cursor-pointer shadow-xs`}
                >
                  <span className="text-base">{em.emoji}</span>
                  <span>{em.label}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Full 8-Option Attachment Menu + 100GB P2P */}
      {showRichMenu && (
        <div
          className={`absolute bottom-full left-3 mb-2 w-56 p-1.5 rounded-2xl border shadow-2xl space-y-0.5 z-20 ${surfaceClass} ${borderClass}`}
        >
          <button
            type="button"
            onClick={() => {
              setShowRichMenu(false);
              docInputRef.current?.click();
            }}
            className={`w-full px-3 py-2 rounded-xl text-xs font-medium flex items-center gap-3 cursor-pointer ${menuRowHover}`}
          >
            <FileText className="w-4 h-4 text-indigo-500 shrink-0" />
            <span>Document</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setShowRichMenu(false);
              mediaInputRef.current?.click();
            }}
            className={`w-full px-3 py-2 rounded-xl text-xs font-medium flex items-center gap-3 cursor-pointer ${menuRowHover}`}
          >
            <ImageIcon className="w-4 h-4 text-sky-500 shrink-0" />
            <span>Photos &amp; videos (1×)</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setShowRichMenu(false);
              setRichModal('camera');
            }}
            className={`w-full px-3 py-2 rounded-xl text-xs font-medium flex items-center gap-3 cursor-pointer ${menuRowHover}`}
          >
            <Camera className="w-4 h-4 text-pink-500 shrink-0" />
            <span>Camera</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setShowRichMenu(false);
              audioInputRef.current?.click();
            }}
            className={`w-full px-3 py-2 rounded-xl text-xs font-medium flex items-center gap-3 cursor-pointer ${menuRowHover}`}
          >
            <Headphones className="w-4 h-4 text-orange-500 shrink-0" />
            <span>Audio (1×)</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setShowRichMenu(false);
              setRichModal('contact');
            }}
            className={`w-full px-3 py-2 rounded-xl text-xs font-medium flex items-center gap-3 cursor-pointer ${menuRowHover}`}
          >
            <User className="w-4 h-4 text-cyan-500 shrink-0" />
            <span>Contact</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setShowRichMenu(false);
              setRichModal('poll');
            }}
            className={`w-full px-3 py-2 rounded-xl text-xs font-medium flex items-center gap-3 cursor-pointer ${menuRowHover}`}
          >
            <BarChart2 className="w-4 h-4 text-amber-500 shrink-0" />
            <span>Poll</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setShowRichMenu(false);
              setRichModal('event');
            }}
            className={`w-full px-3 py-2 rounded-xl text-xs font-medium flex items-center gap-3 cursor-pointer ${menuRowHover}`}
          >
            <Calendar className="w-4 h-4 text-rose-500 shrink-0" />
            <span>Event</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setShowRichMenu(false);
              setStickerPreviewUrl(null);
              setRichModal('sticker');
            }}
            className={`w-full px-3 py-2 rounded-xl text-xs font-medium flex items-center gap-3 cursor-pointer ${menuRowHover}`}
          >
            <Sticker className="w-4 h-4 text-[#0B996E] shrink-0" />
            <span>New sticker</span>
          </button>

          {isDirectChat && (
            <div className={`pt-1 mt-1 border-t ${borderClass}`}>
              <button
                type="button"
                onClick={() => {
                  setShowRichMenu(false);
                  p2pInputRef.current?.click();
                }}
                className={`w-full px-3 py-2 rounded-xl text-xs font-semibold flex items-center gap-3 cursor-pointer ${menuRowHover}`}
              >
                <HardDriveUpload className="w-4 h-4 text-[#5B5CE6] shrink-0" />
                <span>100 GB WebRTC P2P</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Main Composer Bar */}
      <form onSubmit={handleSubmit} className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => {
            setShowRichMenu((v) => !v);
            setShowEmoji(false);
          }}
          title="Attachments & View-Once Media"
          className={`w-10 h-10 rounded-full border flex items-center justify-center shrink-0 transition cursor-pointer ${iconBtn}`}
        >
          <Plus className={`w-4 h-4 transition-transform ${showRichMenu ? 'rotate-45' : ''}`} />
        </button>

        <button
          type="button"
          onClick={() => {
            setShowEmoji((v) => !v);
            setShowRichMenu(false);
          }}
          title="Emojis & Emote Cards"
          className={`w-10 h-10 rounded-full border flex items-center justify-center shrink-0 transition cursor-pointer ${iconBtn}`}
        >
          <Smile className="w-4 h-4" />
        </button>

        <input
          type="text"
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          onPaste={handlePaste}
          placeholder="Message or paste screenshot (Ctrl+V)..."
          className={`flex-1 h-10 px-4 rounded-full border text-sm focus:outline-none focus:border-[#0B996E] transition ${subSurface}`}
        />

        {draft.trim() ? (
          <button
            type="submit"
            disabled={sending}
            className={`h-10 px-4 sm:px-5 rounded-full text-xs sm:text-sm font-semibold flex items-center gap-1.5 shrink-0 transition cursor-pointer disabled:opacity-50 ${primaryPill}`}
          >
            <Send className="w-4 h-4" />
            <span className="hidden sm:inline">Send</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={toggleVoiceRecording}
            title={recording ? 'Stop and preview voice note' : 'Record voice note (supports 1× View-Once)'}
            className={`w-10 h-10 rounded-full border flex items-center justify-center shrink-0 transition cursor-pointer ${
              recording
                ? 'bg-red-600 border-red-600 text-white animate-pulse'
                : iconBtn
            }`}
          >
            {recording ? <Square className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
          </button>
        )}
      </form>

      {/* STAGED MEDIA PREVIEW MODAL (Screenshot Paste + View-Once 1x & Duration Controls) */}
      {stagedMedia && (
        <div
          onClick={() => setStagedMedia(null)}
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              onSendFile(stagedMedia.file, {
                viewOnce: viewOnceEnabled,
                viewDurationSec: viewOnceEnabled ? viewDurationSec : 0,
                caption: stagedCaption.trim() || undefined
              });
              setStagedMedia(null);
            }}
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-md rounded-3xl border p-5 space-y-4 shadow-2xl ${surfaceClass} ${borderClass}`}
          >
            <div className="flex items-center justify-between">
              <h3 className={`font-bold text-sm ${isDark ? 'text-white' : 'text-[#1B1B1B]'}`}>
                Send Encrypted{' '}
                {stagedMedia.kind === 'video'
                  ? 'Video'
                  : stagedMedia.kind === 'audio'
                  ? 'Voice / Audio'
                  : 'Photo / Screenshot'}
              </h3>
              <button
                type="button"
                onClick={() => setStagedMedia(null)}
                className="p-1.5 rounded-full opacity-70 hover:opacity-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-2xl overflow-hidden bg-black/90 flex items-center justify-center max-h-64 p-2">
              {stagedMedia.kind === 'image' && (
                <img
                  src={stagedMedia.previewUrl}
                  alt="Preview"
                  className="max-h-60 rounded-xl object-contain"
                />
              )}
              {stagedMedia.kind === 'video' && (
                <video
                  src={stagedMedia.previewUrl}
                  controls
                  className="max-h-60 rounded-xl"
                />
              )}
              {stagedMedia.kind === 'audio' && (
                <div className="w-full p-5 text-center space-y-2 text-white">
                  <Headphones className="w-10 h-10 mx-auto text-[#0B996E]" />
                  <div className="text-xs font-mono truncate">{stagedMedia.file.name}</div>
                  <audio src={stagedMedia.previewUrl} controls className="w-full" />
                </div>
              )}
            </div>

            {/* View-Once (1x) + Auto-Delete Timer Bar */}
            <div
              className={`p-3 rounded-2xl border space-y-2.5 ${subSurface} ${
                viewOnceEnabled ? 'border-[#0B996E]' : ''
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setViewOnceEnabled((v) => !v)}
                  className={`px-3.5 py-1.5 rounded-full text-xs font-bold flex items-center gap-1.5 cursor-pointer transition ${
                    viewOnceEnabled
                      ? 'bg-[#0B996E] text-white shadow-xs'
                      : iconBtn
                  }`}
                >
                  <span className="w-5 h-5 rounded-full border border-current flex items-center justify-center text-[10px]">
                    1×
                  </span>
                  <span>{viewOnceEnabled ? 'View Once: ON' : 'Set View Once (1×)'}</span>
                </button>

                {viewOnceEnabled && (
                  <div className="flex items-center gap-1.5 text-xs">
                    <Clock className="w-3.5 h-3.5 text-[#0B996E]" />
                    <select
                      value={viewDurationSec}
                      onChange={(e) => setViewDurationSec(Number(e.target.value))}
                      className={`h-8 px-2.5 rounded-xl border text-xs font-semibold ${surfaceClass}`}
                    >
                      {stagedMedia.kind !== 'image' && (
                        <option value={0}>Full playback</option>
                      )}
                      <option value={5}>5 sec timer</option>
                      <option value={10}>10 sec timer</option>
                      <option value={30}>30 sec timer</option>
                      <option value={60}>60 sec timer</option>
                    </select>
                  </div>
                )}
              </div>

              {viewOnceEnabled && (
                <p className="text-[11px] text-[#0B996E] leading-snug">
                  Self-destructs permanently from database &amp; chat history after recipient opens
                  it. Downloads disabled &amp; screenshot alerts enforced.
                </p>
              )}
            </div>

            {!viewOnceEnabled && (
              <input
                type="text"
                value={stagedCaption}
                onChange={(e) => setStagedCaption(e.target.value)}
                placeholder="Add a caption (optional)..."
                className={`w-full h-10 px-4 rounded-full border text-xs focus:outline-none focus:border-[#0B996E] ${subSurface}`}
              />
            )}

            <button
              type="submit"
              disabled={sending}
              className={`w-full h-11 rounded-full text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 ${primaryPill}`}
            >
              <Send className="w-4 h-4" />
              {viewOnceEnabled ? 'Send 1× View-Once Media' : 'Send Encrypted'}
            </button>
          </form>
        </div>
      )}

      {/* Modals: Camera / New Sticker / Poll / Event / Contact */}
      {richModal && (
        <div
          onClick={() => setRichModal(null)}
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-sm rounded-3xl border p-5 space-y-4 shadow-2xl ${surfaceClass} ${borderClass}`}
          >
            <div className="flex items-center justify-between">
              <h3 className={`font-bold text-sm ${isDark ? 'text-white' : 'text-[#1B1B1B]'}`}>
                {richModal === 'camera'
                  ? 'Encrypted Camera Capture'
                  : richModal === 'sticker'
                  ? 'Create Custom Sticker'
                  : richModal === 'poll'
                  ? 'Create Encrypted Poll'
                  : richModal === 'event'
                  ? 'Share Event'
                  : 'Share Contact'}
              </h3>
              <button
                type="button"
                onClick={() => setRichModal(null)}
                className="p-1 rounded-full opacity-70 hover:opacity-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {richModal === 'camera' && (
              <div className="space-y-3">
                {cameraError ? (
                  <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-xs text-center">
                    {cameraError}
                  </div>
                ) : capturedPhotoUrl ? (
                  <img
                    src={capturedPhotoUrl}
                    alt="Captured"
                    className="w-full h-60 rounded-2xl object-cover bg-black"
                  />
                ) : (
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    className="w-full h-60 rounded-2xl object-cover bg-black -scale-x-100"
                  />
                )}

                {!cameraError && (
                  <div className="flex items-center gap-2">
                    {capturedPhotoUrl ? (
                      <>
                        <button
                          type="button"
                          onClick={() => setCapturedPhotoUrl(null)}
                          className={`px-3 h-10 rounded-full border text-xs font-semibold flex items-center justify-center gap-1 cursor-pointer ${iconBtn}`}
                        >
                          <RefreshCw className="w-3.5 h-3.5" /> Retake
                        </button>
                        <button
                          type="button"
                          onClick={() => sendCapturedPhoto(true)}
                          className="px-3.5 h-10 rounded-full bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
                        >
                          1× Once
                        </button>
                        <button
                          type="button"
                          onClick={() => sendCapturedPhoto(false)}
                          className={`flex-1 h-10 rounded-full text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${primaryPill}`}
                        >
                          <Send className="w-3.5 h-3.5" /> Send
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={captureFromWebcam}
                        className={`w-full h-10 rounded-full text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${primaryPill}`}
                      >
                        <Camera className="w-4 h-4" /> Capture Photo
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {richModal === 'sticker' && (
              <div className="space-y-3">
                <div
                  onClick={() => stickerInputRef.current?.click()}
                  className={`h-44 rounded-2xl border-2 border-dashed flex flex-col items-center justify-center p-4 text-center cursor-pointer transition hover:border-[#0B996E] ${subSurface}`}
                >
                  {stickerPreviewUrl ? (
                    <img
                      src={stickerPreviewUrl}
                      alt="Sticker preview"
                      className="w-32 h-32 object-contain"
                    />
                  ) : (
                    <>
                      <Upload className="w-6 h-6 text-[#0B996E] mb-2" />
                      <div className="text-xs font-semibold">Click to choose any image</div>
                      <div className="text-[11px] opacity-70 mt-0.5">
                        Auto-converted to a 256×256 E2EE sticker
                      </div>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => stickerInputRef.current?.click()}
                    className={`flex-1 h-10 rounded-full border text-xs font-semibold cursor-pointer ${iconBtn}`}
                  >
                    {stickerPreviewUrl ? 'Change Image' : 'Select Image'}
                  </button>
                  <button
                    type="button"
                    disabled={!stickerPreviewUrl}
                    onClick={sendCustomSticker}
                    className={`flex-1 h-10 rounded-full text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 ${primaryPill}`}
                  >
                    <Send className="w-3.5 h-3.5" /> Send Sticker
                  </button>
                </div>
              </div>
            )}

            {richModal === 'poll' && (
              <form onSubmit={submitPoll} className="space-y-3">
                <input
                  type="text"
                  required
                  value={pollQuestion}
                  onChange={(e) => setPollQuestion(e.target.value)}
                  placeholder="Ask a question..."
                  className={`w-full h-10 px-3.5 rounded-xl border text-xs focus:outline-none focus:border-[#0B996E] ${subSurface}`}
                />
                <div className="space-y-2">
                  {pollOptions.map((opt, idx) => (
                    <input
                      key={idx}
                      type="text"
                      value={opt}
                      onChange={(e) =>
                        setPollOptions((prev) =>
                          prev.map((v, i) => (i === idx ? e.target.value : v))
                        )
                      }
                      placeholder={`Option ${idx + 1}`}
                      className={`w-full h-9 px-3 rounded-xl border text-xs focus:outline-none focus:border-[#0B996E] ${subSurface}`}
                    />
                  ))}
                  {pollOptions.length < 4 && (
                    <button
                      type="button"
                      onClick={() => setPollOptions((prev) => [...prev, ''])}
                      className="text-xs font-semibold text-[#0B996E] hover:underline cursor-pointer"
                    >
                      + Add option
                    </button>
                  )}
                </div>
                <button
                  type="submit"
                  className={`w-full h-10 rounded-full text-xs font-semibold cursor-pointer ${primaryPill}`}
                >
                  Send Poll
                </button>
              </form>
            )}

            {richModal === 'event' && (
              <form onSubmit={submitEvent} className="space-y-3">
                <input
                  type="text"
                  required
                  value={eventTitle}
                  onChange={(e) => setEventTitle(e.target.value)}
                  placeholder="Event title"
                  className={`w-full h-10 px-3.5 rounded-xl border text-xs focus:outline-none focus:border-[#0B996E] ${subSurface}`}
                />
                <input
                  type="datetime-local"
                  value={eventDate}
                  onChange={(e) => setEventDate(e.target.value)}
                  className={`w-full h-10 px-3.5 rounded-xl border text-xs focus:outline-none focus:border-[#0B996E] ${subSurface}`}
                />
                <input
                  type="text"
                  value={eventLocation}
                  onChange={(e) => setEventLocation(e.target.value)}
                  placeholder="Location (optional)"
                  className={`w-full h-10 px-3.5 rounded-xl border text-xs focus:outline-none focus:border-[#0B996E] ${subSurface}`}
                />
                <button
                  type="submit"
                  className={`w-full h-10 rounded-full text-xs font-semibold cursor-pointer ${primaryPill}`}
                >
                  Send Event
                </button>
              </form>
            )}

            {richModal === 'contact' && (
              <div className="max-h-60 overflow-y-auto space-y-1.5">
                {contacts.length === 0 ? (
                  <p className="text-xs text-center opacity-70 py-4">No saved contacts yet.</p>
                ) : (
                  contacts.map((c) => (
                    <button
                      key={c.username}
                      type="button"
                      onClick={() => {
                        onSendText(
                          `CW_RICH::${JSON.stringify({
                            type: 'contact',
                            username: c.username,
                            displayName: c.displayName || c.username
                          })}`
                        );
                        setRichModal(null);
                      }}
                      className={`w-full px-3 py-2.5 rounded-xl border flex items-center justify-between text-xs cursor-pointer transition ${subSurface} hover:border-[#0B996E]`}
                    >
                      <span className="font-semibold">{c.displayName || c.username}</span>
                      <span className="font-mono opacity-70">@{c.username}</span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}