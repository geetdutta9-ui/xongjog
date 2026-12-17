import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { io, type Socket } from 'socket.io-client';
import {
  Lock,
  Unlock,
  KeyRound,
  Eye,
  EyeOff,
  AudioLines,
  Search,
  Send,
  Video,
  Phone,
  PhoneCall,
  Users,
  Hash,
  Sparkles,
  CircleDot,
  LogOut,
  Plus,
  CheckCheck,
  AlertTriangle,
  Fingerprint,
  Loader2,
  X,
  FileText,
  MessageSquare,
  ArrowLeft,
  Camera,
  Pencil,
  Check,
  Trash2,
  Info,
  ShieldCheck,
  UserPlus,
  UserMinus,
  Crown,
  ShieldAlert,
  Globe,
  Image as ImageIcon,
  Settings as SettingsIcon,
  Sun,
  Moon,
  Monitor,
  Languages,
  Copy,
  CheckSquare,
  Square,
  MoreVertical,
  Flag,
  Reply,
  Forward,
  Pin,
  Star,
  Flame,
  Clock,
  Download,
  Bell,
  PhoneIncoming,
  PhoneOutgoing,
  PhoneMissed
} from 'lucide-react';

import {
  encryptDirectPayload,
  decryptDirectPayload,
  encryptGroupPayload,
  decryptGroupPayload,
  generateAesKey,
  wrapAesKeyWithRsa,
  unwrapAesKeyWithRsa,
  computeFingerprint
} from '../crypto/engine';
import CallModal, { type CallPeer } from '../components/CallModal';
import ConferenceModal from '../components/ConferenceModal';
import ChatComposer, {
  type ReplyTargetInfo,
  type EphemeralMediaOptions
} from '../components/ChatComposer';
import P2PFileTransfer from '../components/P2PFileTransfer';
import StatusSection from '../components/StatusSection';
import XongjogLogo from '../components/XongjogLogo';
import type {
  AuthUser,
  IdentityKeys,
  ContactUser,
  GroupInfo,
  GroupJoinRequest,
  SearchGroupResult,
  StatusItem,
  WireMessage,
  DecryptedMessage
} from '../types';

type RichContact = ContactUser & {
  bio?: string;
  avatarData?: string | null;
};

interface MessengerPageProps {
  session: {
    token: string;
    user: AuthUser;
    keys: IdentityKeys;
  };
  onLogout: () => void;
}

type SidebarTab =
  | 'chats'
  | 'groups'
  | 'rooms'
  | 'calls'
  | 'statuses'
  | 'ai'
  | 'profile'
  | 'notifications';
type ChatFilter = 'all' | 'unread' | 'online';
type GroupInfoTab = 'members' | 'media' | 'settings';
type ThemeMode = 'light' | 'dark' | 'system';

interface AiTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  time: string;
}

interface ActiveCallState {
  peer: CallPeer;
  callType: 'audio' | 'video';
  direction: 'outgoing' | 'incoming';
  incomingOffer?: RTCSessionDescriptionInit | null;
}

interface LiveRoomSummary {
  id: string;
  name: string;
  topic: string;
  isPrivate: boolean;
  locked: boolean;
  createdBy: string;
  isAdmin: boolean;
  hasAccess: boolean;
  memberCount: number;
  members: string[];
  messageCount?: number;
  callCount: number;
  callType: 'audio' | 'video' | null;
}

interface LiveRoomMessage {
  id: string;
  roomId: string;
  sender: string;
  displayName: string;
  text: string;
  createdAt: string;
}

interface ActiveConferenceState {
  confId: string;
  title: string;
  callType: 'audio' | 'video';
  unlimited?: boolean;
}

interface LiveConferenceSummary {
  confId: string;
  title: string;
  callType: 'audio' | 'video';
  count: number;
  max: number;
  participants: string[];
}

interface GroupVoiceSessionState {
  groupId: number;
  callType?: 'audio' | 'video';
  count: number;
  participants: { username: string; displayName: string }[];
}

interface LocalProfile {
  displayName: string;
  about: string;
  avatarDataUrl: string | null;
}

interface TranslationState {
  text: string;
  targetLang: string;
  detectedLang?: string;
  loading?: boolean;
}

interface ContextMenuState {
  msg: DecryptedMessage;
  x: number;
  y: number;
}

interface ReportModalState {
  targetType: 'user' | 'group' | 'room';
  targetId: string;
  targetLabel: string;
  packetId?: string;
}

interface ViewOnceMeta {
  viewOnce: boolean;
  viewDurationSec: number;
  mediaKind: 'image' | 'video' | 'audio';
  fileName: string;
  dataUrl: string;
}

interface ActiveViewOnceSession {
  msg: DecryptedMessage;
  meta: ViewOnceMeta;
  remainingSec: number;
  blurred: boolean;
}

interface NotificationItem {
  id: number;
  type: string;
  sender: string;
  sender_display: string;
  title: string;
  body: string;
  call_type?: 'audio' | 'video' | null;
  is_read: boolean;
  created_at: string;
}

interface CallLogItem {
  id: string;
  username: string;
  displayName: string;
  callType: 'audio' | 'video';
  direction: 'incoming' | 'outgoing' | 'missed';
  timestamp: string;
}

const THEME_STORAGE_KEY = 'xongjog_theme';
const TRANSLATE_LANGS = ['English', 'Assamese', 'Hindi', 'Bengali'] as const;
const REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏'] as const;

const REPORT_CATEGORIES = [
  { id: 'spam', label: 'Spam or Unwanted Messages', critical: false },
  { id: 'harassment', label: 'Harassment, Bullying or Hate', critical: false },
  { id: 'fake_account', label: 'Impersonation / Fake Account', critical: false },
  { id: 'inappropriate', label: 'Inappropriate Content', critical: false },
  { id: 'csam', label: 'CSAM / Child Exploitation (Critical)', critical: true },
  { id: 'severe_threat', label: 'Severe Violence / Credible Threat (Critical)', critical: true }
] as const;

const BREVO_LIGHT_CANVAS: React.CSSProperties = {
  backgroundColor: '#FAF9F5',
  backgroundImage: 'radial-gradient(rgba(11, 153, 110, 0.08) 1px, transparent 1px)',
  backgroundSize: '24px 24px'
};

const BREVO_DARK_CANVAS: React.CSSProperties = {
  backgroundColor: '#101414',
  backgroundImage: 'radial-gradient(rgba(16, 185, 129, 0.09) 1px, transparent 1px)',
  backgroundSize: '24px 24px'
};

function generateConferenceCode(): string {
  const digits = Math.floor(1000 + Math.random() * 9000);
  return `XJG-${digits}`;
}

function showBrowserNotification(title: string, body: string, requireInteraction = false) {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  try {
    const n = new Notification(title, {
      body,
      requireInteraction
    });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch {
    // Ignore
  }
}

function triggerFileDownload(dataUrl: string, fileName?: string | null) {
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = fileName || 'xongjog-download';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

function parseQuotedEnvelope(rawText: string): {
  replyTo?: ReplyTargetInfo;
  forwarded?: boolean;
  body: string;
} {
  if (rawText.startsWith('CW_MSG::')) {
    try {
      const parsed = JSON.parse(rawText.slice(8));
      return {
        replyTo: parsed.replyTo,
        forwarded: Boolean(parsed.forwarded),
        body: String(parsed.body ?? '')
      };
    } catch {
      return { body: rawText };
    }
  }
  return { body: rawText };
}

function parseViewOnceMetadata(msg: DecryptedMessage): ViewOnceMeta | null {
  if (msg.kind !== 'file' || !msg.fileDataUrl) return null;
  if (msg.text.startsWith('CW_VIEWONCE::')) {
    try {
      const meta = JSON.parse(msg.text.slice(13));
      return {
        viewOnce: true,
        viewDurationSec: Number(meta.viewDurationSec) || 0,
        mediaKind: meta.mediaKind || 'image',
        fileName: msg.fileName || 'view-once-media',
        dataUrl: msg.fileDataUrl
      };
    } catch {
      return null;
    }
  }
  return null;
}

function formatMessagePreview(
  msg: Pick<DecryptedMessage, 'kind' | 'text' | 'fileName' | 'fileDataUrl'>
): string {
  if (msg.kind === 'file') {
    if (msg.text.startsWith('CW_VIEWONCE::')) return '1× View-Once media';
    if (msg.text.startsWith('CW_DOC::')) return msg.fileName || msg.text.slice(8) || 'Document';
    return msg.fileName || 'Attachment';
  }
  const parsed = parseQuotedEnvelope(msg.text);
  if (parsed.body.startsWith('CW_RICH::')) {
    try {
      const rich = JSON.parse(parsed.body.slice(9));
      if (rich.type === 'poll') return `Poll: ${rich.question}`;
      if (rich.type === 'event') return `Event: ${rich.title}`;
      if (rich.type === 'contact') return `Contact: @${rich.username}`;
      if (rich.type === 'sticker') return 'Sticker';
      if (rich.type === 'emote') return `${rich.emoji || ''} ${rich.label || 'Emote'}`.trim();
    } catch {
      // Ignore
    }
    return 'Rich message';
  }
  return parsed.body || 'Encrypted message';
}

export default function MessengerPage({ session, onLogout }: MessengerPageProps) {
  const { token, user, keys } = session;
  const socketRef = useRef<Socket | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const cameraAvatarInputRef = useRef<HTMLInputElement | null>(null);
  const cropVideoRef = useRef<HTMLVideoElement | null>(null);
  const cropStreamRef = useRef<MediaStream | null>(null);
  const seqCountersRef = useRef<Record<string, number>>({});
  const groupAesCacheRef = useRef<Record<number, CryptoKey>>({});

  const typingIdleTimerRef = useRef<number | null>(null);
  const typingTargetRef = useRef<string | null>(null);
  const peerTypingTimerRef = useRef<number | null>(null);

  const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
    return 'light';
  });

  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false
  );

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    localStorage.setItem(THEME_STORAGE_KEY, themeMode);
  }, [themeMode]);

  const isDark = themeMode === 'dark' || (themeMode === 'system' && systemDark);
  const canvasStyle = isDark ? BREVO_DARK_CANVAS : BREVO_LIGHT_CANVAS;

  const cycleTheme = () => {
    setThemeMode((prev) => (prev === 'light' ? 'dark' : prev === 'dark' ? 'system' : 'light'));
  };

  useEffect(() => {
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
  }, []);

  const profileStorageKey = `cw_profile_${user.username}`;
  const [profile, setProfile] = useState<LocalProfile>(() => {
    try {
      const saved = localStorage.getItem(profileStorageKey);
      if (saved) return JSON.parse(saved);
    } catch {
      // Ignore
    }
    return {
      displayName: user.displayName || user.username,
      about: 'Available on Xongjog E2EE',
      avatarDataUrl: null
    };
  });
  const [editingName, setEditingName] = useState(false);
  const [editingAbout, setEditingAbout] = useState(false);
  const [nameDraft, setNameDraft] = useState(profile.displayName);
  const [aboutDraft, setAboutDraft] = useState(profile.about);

  const [showPhotoSourceModal, setShowPhotoSourceModal] = useState(false);
  const [liveWebcamOpen, setLiveWebcamOpen] = useState(false);
  const [webcamError, setWebcamError] = useState('');

  const [cropSourceUrl, setCropSourceUrl] = useState<string | null>(null);
  const [cropNaturalSize, setCropNaturalSize] = useState<{ w: number; h: number }>({
    w: 1,
    h: 1
  });
  const [cropZoom, setCropZoom] = useState(1);
  const [cropOffset, setCropOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [cropRotation, setCropRotation] = useState<0 | 90 | 180 | 270>(0);
  const cropDraggingRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const [tab, setTab] = useState<SidebarTab>('chats');
  const [chatFilter, setChatFilter] = useState<ChatFilter>('all');
  const [contacts, setContacts] = useState<RichContact[]>([]);
  const contactsRef = useRef<RichContact[]>([]);
  contactsRef.current = contacts;
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<RichContact[]>([]);
  const [groups, setGroups] = useState<GroupInfo[]>([]);
  const [groupSearchQuery, setGroupSearchQuery] = useState('');
  const [discoverGroups, setDiscoverGroups] = useState<SearchGroupResult[]>([]);
  const [statuses, setStatuses] = useState<StatusItem[]>([]);

  const [selectedContact, setSelectedContact] = useState<RichContact | null>(null);
  const [selectedGroup, setSelectedGroup] = useState<GroupInfo | null>(null);
  const [groupVoiceById, setGroupVoiceById] = useState<Record<number, GroupVoiceSessionState>>({});
  const groupVoiceState = selectedGroup ? groupVoiceById[selectedGroup.id] || null : null;
  const [showContactInfo, setShowContactInfo] = useState(false);
  const [showGroupInfo, setShowGroupInfo] = useState(false);
  const [groupInfoTab, setGroupInfoTab] = useState<GroupInfoTab>('members');
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [chatSearchTerm, setChatSearchTerm] = useState('');
  const [peerFingerprint, setPeerFingerprint] = useState<string>('');
  const [messages, setMessages] = useState<DecryptedMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [typingPeer, setTypingPeer] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const [reactionsByPacket, setReactionsByPacket] = useState<
    Record<string, Record<string, string>>
  >({});
  const [replyTo, setReplyTo] = useState<ReplyTargetInfo | null>(null);
  const [forwardMsg, setForwardMsg] = useState<DecryptedMessage | null>(null);
  const [pinnedPacketIds, setPinnedPacketIds] = useState<string[]>(() => {
  try {
    const raw = localStorage.getItem(`cw_pinned_${user.username}`);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
});
  const [activePinIndex, setActivePinIndex] = useState<number>(0);
  const [highlightedPacketId, setHighlightedPacketId] = useState<string | null>(null);
  const scrollToMessage = useCallback((packetId: string) => {
  const el = document.getElementById(`msg-${packetId}`);
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightedPacketId(packetId);
    window.setTimeout(() => {
      setHighlightedPacketId((curr) => (curr === packetId ? null : curr));
    }, 1800);
  } else {
    setInfoToast('Pinned message is outside the current loaded view.');
  }
}, []);

  const [starredPacketIds, setStarredPacketIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(`cw_starred_${user.username}`);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  const [viewOnceSession, setViewOnceSession] = useState<ActiveViewOnceSession | null>(null);

  const [mediaPreview, setMediaPreview] = useState<{
    url: string;
    fileName: string;
    mimeType: 'image' | 'video' | 'pdf' | 'other';
  } | null>(null);

  const openMediaPreview = (url?: string | null, fileName?: string | null) => {
  if (!url) return;
  const mimeType = url.startsWith('data:image/')
    ? 'image'
    : url.startsWith('data:video/')
    ? 'video'
    : url.startsWith('data:application/pdf') ||
      (fileName || '').toLowerCase().endsWith('.pdf')
    ? 'pdf'
    : 'other';

  let previewUrl = url;
  if (mimeType === 'pdf' && url.startsWith('data:')) {
    const [header, b64] = url.split(',');
    const mime = header.match(/data:(.*?);/)?.[1] || 'application/pdf';
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    previewUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
  }

  setMediaPreview({ url: previewUrl, fileName: fileName || 'attachment', mimeType });
};

  const [reportModal, setReportModal] = useState<ReportModalState | null>(null);
  const [reportCategory, setReportCategory] = useState<string>('spam');
  const [reportDetails, setReportDetails] = useState<string>('');
  const [reportBusy, setReportBusy] = useState<boolean>(false);

  const [liveRooms, setLiveRooms] = useState<LiveRoomSummary[]>([]);
  const [roomSearchQuery, setRoomSearchQuery] = useState('');
  const [roomSearchResults, setRoomSearchResults] = useState<LiveRoomSummary[]>([]);
  const [showCreateRoom, setShowCreateRoom] = useState(false);
  const [newRoomName, setNewRoomName] = useState('');
  const [newRoomTopic, setNewRoomTopic] = useState('');
  const [newRoomPrivate, setNewRoomPrivate] = useState(false);
  const [newRoomPasskey, setNewRoomPasskey] = useState('');
  const [showNewRoomKey, setShowNewRoomKey] = useState(false);
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);
  const [activeRoomMeta, setActiveRoomMeta] = useState<LiveRoomSummary | null>(null);
  const [showRoomAdmin, setShowRoomAdmin] = useState(false);
  const [roomPasskeyPrompt, setRoomPasskeyPrompt] = useState<LiveRoomSummary | null>(null);
  const [roomPasskeyInput, setRoomPasskeyInput] = useState('');
  const [showUnlockPasskey, setShowUnlockPasskey] = useState(false);
  const [roomPasskeyError, setRoomPasskeyError] = useState('');
  const [adminNewPasskey, setAdminNewPasskey] = useState('');
  const [showAdminPasskey, setShowAdminPasskey] = useState(false);
  const [roomMessages, setRoomMessages] = useState<LiveRoomMessage[]>([]);
  const [roomDraft, setRoomDraft] = useState('');

  const [activeConference, setActiveConference] = useState<ActiveConferenceState | null>(null);
  const [confMinimized, setConfMinimized] = useState(false);
  const [liveConferences, setLiveConferences] = useState<LiveConferenceSummary[]>([]);
  const [joinConfCode, setJoinConfCode] = useState('');

  const [editingGroupMeta, setEditingGroupMeta] = useState(false);
  const [groupNameDraft, setGroupNameDraft] = useState('');
  const [groupDescDraft, setGroupDescDraft] = useState('');

  const [unreadByUser, setUnreadByUser] = useState<Record<string, number>>({});
  const [lastMessageByPeer, setLastMessageByPeer] = useState<Record<string, string>>({});
  const [incomingNotice, setIncomingNotice] = useState<{ sender: string; text: string } | null>(
    null
  );
  const [infoToast, setInfoToast] = useState('');
  const [bannerError, setBannerError] = useState('');
  const hiddenStorageKey = `cw_hidden_msgs_${user.username}`;
  const [hiddenPacketIds, setHiddenPacketIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(hiddenStorageKey);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedPacketIds, setSelectedPacketIds] = useState<string[]>([]);
  const [deleteModalPackets, setDeleteModalPackets] = useState<string[] | null>(null);
  const [translations, setTranslations] = useState<Record<string, TranslationState>>({});
  const [customTranslateLang, setCustomTranslateLang] = useState('');

  const [aiMessages, setAiMessages] = useState<AiTurn[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: 'Hello! I am @XongjogAI. Ask me for coding help, multilingual translation, or security explanations.',
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    }
  ]);
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiLoading, setAiLoading] = useState(false);

  const [showGroupModal, setShowGroupModal] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupDesc, setNewGroupDesc] = useState('');
  const [newGroupApproval, setNewGroupApproval] = useState(false);
  const [newGroupAdminOnly, setNewGroupAdminOnly] = useState(false);
  const [newGroupSearchable, setNewGroupSearchable] = useState(true);
  const [createMemberQuery, setCreateMemberQuery] = useState('');
  const [createMemberResults, setCreateMemberResults] = useState<RichContact[]>([]);
  const [pickedMembers, setPickedMembers] = useState<RichContact[]>([]);

  const [addMemberQuery, setAddMemberQuery] = useState('');
  const [addMemberResults, setAddMemberResults] = useState<RichContact[]>([]);
  const [groupActionBusy, setGroupActionBusy] = useState(false);

  const [activeCall, setActiveCall] = useState<ActiveCallState | null>(null);
  const [callMinimized, setCallMinimized] = useState(false);
  const [outgoingP2P, setOutgoingP2P] = useState<{ file: File; to: string } | null>(null);

  const authHeaders = useCallback(
    () => ({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    }),
    [token]
  );

  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const callLogsStorageKey = `xongjog_call_logs_${user.username}`;
  const [callLogs, setCallLogs] = useState<CallLogItem[]>(() => {
    try {
      const raw = localStorage.getItem(callLogsStorageKey);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  const addCallLog = useCallback(
    (entry: Omit<CallLogItem, 'id' | 'timestamp'>) => {
      setCallLogs((prev) => {
        const next: CallLogItem[] = [
          {
            ...entry,
            id: `cl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            timestamp: new Date().toISOString()
          },
          ...prev
        ].slice(0, 60);
        try {
          localStorage.setItem(callLogsStorageKey, JSON.stringify(next));
        } catch {
          // Ignore
        }
        return next;
      });
    },
    [callLogsStorageKey]
  );

  const deleteCallLog = (id: string) => {
    setCallLogs((prev) => {
      const next = prev.filter((item) => item.id !== id);
      try {
        localStorage.setItem(callLogsStorageKey, JSON.stringify(next));
      } catch {
        // Ignore
      }
      return next;
    });
  };

  const clearAllCallLogs = () => {
    setCallLogs([]);
    try {
      localStorage.removeItem(callLogsStorageKey);
    } catch {
      // Ignore
    }
  };

  const unreadNotifCount = useMemo(
    () => notifications.filter((n) => !n.is_read).length,
    [notifications]
  );

  const loadNotifications = useCallback(async () => {
    try {
      const res = await fetch('/api/notifications', {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        const data = await res.json();
        setNotifications(Array.isArray(data.notifications) ? data.notifications : []);
      }
    } catch {
      // Ignore
    }
  }, [token]);

  useEffect(() => {
    loadNotifications();
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;

    const setupPush = async () => {
      try {
        const reg = await navigator.serviceWorker.register('/sw.js');
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') return;

        const keyRes = await fetch('/api/notifications/vapid-public-key');
        const { publicKey } = await keyRes.json();
        if (!publicKey) return;

        const padding = '='.repeat((4 - (publicKey.length % 4)) % 4);
        const base64 = (publicKey + padding).replace(/-/g, '+').replace(/_/g, '/');
        const raw = window.atob(base64);
        const applicationServerKey = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) applicationServerKey[i] = raw.charCodeAt(i);

        let sub = await reg.pushManager.getSubscription();
        if (!sub) {
          sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey
          });
        }

        await fetch('/api/notifications/subscribe', {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ subscription: sub })
        });
      } catch {
        // Ignore if push is unsupported
      }
    };
    setupPush();
  }, [authHeaders, loadNotifications]);

  const stopTypingNow = useCallback(() => {
    if (typingIdleTimerRef.current) {
      window.clearTimeout(typingIdleTimerRef.current);
      typingIdleTimerRef.current = null;
    }
    if (typingTargetRef.current) {
      socketRef.current?.emit('typing', {
        to: typingTargetRef.current,
        isTyping: false
      });
      typingTargetRef.current = null;
    }
  }, []);

  const destroyViewOnceMessage = useCallback(
    async (targetMsg: DecryptedMessage) => {
      setViewOnceSession(null);
      try {
        await fetch(`/api/social/messages/${encodeURIComponent(targetMsg.packetId)}`, {
          method: 'DELETE',
          headers: authHeaders()
        });
      } catch {
        // Ignore network error; still remove locally
      }
      setMessages((prev) => prev.filter((m) => m.packetId !== targetMsg.packetId));
      setHiddenPacketIds((prev) => {
        const merged = Array.from(new Set([...prev, targetMsg.packetId]));
        try {
          localStorage.setItem(hiddenStorageKey, JSON.stringify(merged));
        } catch {
          // Ignore
        }
        return merged;
      });
      setInfoToast('1× View-Once media permanently deleted.');
    },
    [authHeaders, hiddenStorageKey]
  );

  useEffect(() => {
    if (!viewOnceSession) return;
    const currentMsg = viewOnceSession.msg;

    const onBlur = () =>
      setViewOnceSession((s) => (s ? { ...s, blurred: true } : null));
    const onFocus = () =>
      setViewOnceSession((s) => (s ? { ...s, blurred: false } : null));
    const onKeyDown = (e: KeyboardEvent) => {
      const isCapture =
        e.key === 'PrintScreen' ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && ['s', 'S', '3', '4'].includes(e.key));
      if (isCapture) {
        setViewOnceSession((s) => (s ? { ...s, blurred: true } : null));
        socketRef.current?.emit('screenshot_alert', {
          chatType: selectedGroup ? 'group' : 'direct',
          target: selectedGroup ? String(selectedGroup.id) : currentMsg.sender.toLowerCase(),
          action: 'attempted to screenshot your 1× View-Once media'
        });
        destroyViewOnceMessage(currentMsg);
      }
    };

    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    window.addEventListener('keydown', onKeyDown);

    let timerId: number | null = null;
    if (viewOnceSession.meta.viewDurationSec > 0) {
      timerId = window.setInterval(() => {
        setViewOnceSession((prev) => {
          if (!prev) return null;
          if (prev.remainingSec <= 1) {
            if (timerId) window.clearInterval(timerId);
            window.setTimeout(() => destroyViewOnceMessage(prev.msg), 0);
            return null;
          }
          return { ...prev, remainingSec: prev.remainingSec - 1 };
        });
      }, 1000);
    }

    return () => {
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('keydown', onKeyDown);
      if (timerId) window.clearInterval(timerId);
    };
  }, [Boolean(viewOnceSession), destroyViewOnceMessage, selectedGroup]);

  const sendReaction = (packetId: string, emoji: string) => {
    const existing = reactionsByPacket[packetId]?.[user.username];
    const nextEmoji = existing === emoji ? null : emoji;

    setReactionsByPacket((prev) => {
      const copy = { ...(prev[packetId] || {}) };
      if (nextEmoji) copy[user.username] = nextEmoji;
      else delete copy[user.username];
      return { ...prev, [packetId]: copy };
    });

    socketRef.current?.emit('message_reaction', {
      packetId,
      chatType: selectedGroup ? 'group' : 'direct',
      target: selectedGroup ? String(selectedGroup.id) : selectedContact?.username,
      emoji: nextEmoji
    });
    setContextMenu(null);
  };

  const toggleStarMessage = (packetId: string) => {
    setStarredPacketIds((prev) => {
      const next = prev.includes(packetId)
        ? prev.filter((id) => id !== packetId)
        : [...prev, packetId];
      try {
        localStorage.setItem(`cw_starred_${user.username}`, JSON.stringify(next));
      } catch {
        // Ignore
      }
      return next;
    });
    setContextMenu(null);
  };

 const togglePinMessage = (packetId: string) => {
  setPinnedPacketIds((prev) => {
    const next = prev.includes(packetId)
      ? prev.filter((id) => id !== packetId)
      : [packetId, ...prev];
    try {
      localStorage.setItem(`cw_pinned_${user.username}`, JSON.stringify(next));
    } catch {
      // Ignore
    }
    return next;
  });
  setActivePinIndex(0);
  setContextMenu(null);
};

  const askAiAboutMessage = (msg: DecryptedMessage) => {
    const parsed = parseQuotedEnvelope(msg.text);
    setContextMenu(null);
    setSelectedContact(null);
    setSelectedGroup(null);
    setTab('ai');
    setAiPrompt(`Explain or help me respond to this message:\n"${parsed.body}"`);
  };

  const openReportModal = (target: ReportModalState) => {
    setReportCategory('spam');
    setReportDetails('');
    setReportModal(target);
  };

  async function handleSubmitReport(e: React.FormEvent) {
    e.preventDefault();
    if (!reportModal || reportBusy) return;
    setReportBusy(true);
    setBannerError('');
    try {
      const res = await fetch('/api/social/reports', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          targetType: reportModal.targetType,
          targetId: reportModal.targetId,
          targetLabel: reportModal.targetLabel,
          category: reportCategory,
          details: reportDetails.trim(),
          packetId: reportModal.packetId || null
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not submit report.');

      if (
        reportModal.targetType === 'room' &&
        data.autoAction === 'AUTO_LOCKED_ROOM_5_REPORTS'
      ) {
        socketRef.current?.emit('room:toggle_lock', {
          roomId: reportModal.targetId,
          locked: true
        });
      }

      setReportModal(null);
      setReportDetails('');
      setInfoToast(data.message || 'Report submitted to Xongjog Automated Safety.');
    } catch (err: unknown) {
      setBannerError(err instanceof Error ? err.message : 'Failed to submit report.');
    } finally {
      setReportBusy(false);
    }
  }

  const navStateRef = useRef({
    activeCall: null as ActiveCallState | null,
    callMinimized: false,
    activeConference: null as ActiveConferenceState | null,
    confMinimized: false,
    viewOnceSession: null as ActiveViewOnceSession | null,
    mediaPreview: null as {
      url: string;
      fileName: string;
      mimeType: 'image' | 'video' | 'pdf' | 'other';
    } | null,
    forwardMsg: null as DecryptedMessage | null,
    reportModal: null as ReportModalState | null,
    showGroupModal: false,
    showGroupInfo: false,
    showContactInfo: false,
    showRoomAdmin: false,
    roomPasskeyPrompt: null as LiveRoomSummary | null,
    selectedContact: null as RichContact | null,
    selectedGroup: null as GroupInfo | null,
    selectedRoomId: null as string | null,
    tab: 'chats' as SidebarTab
  });

  useEffect(() => {
    navStateRef.current = {
      activeCall,
      callMinimized,
      activeConference,
      confMinimized,
      viewOnceSession,
      mediaPreview,
      forwardMsg,
      reportModal,
      showGroupModal,
      showGroupInfo,
      showContactInfo,
      showRoomAdmin,
      roomPasskeyPrompt,
      selectedContact,
      selectedGroup,
      selectedRoomId,
      tab
    };
  }, [
    activeCall,
    callMinimized,
    activeConference,
    confMinimized,
    viewOnceSession,
    mediaPreview,
    forwardMsg,
    reportModal,
    showGroupModal,
    showGroupInfo,
    showContactInfo,
    showRoomAdmin,
    roomPasskeyPrompt,
    selectedContact,
    selectedGroup,
    selectedRoomId,
    tab
  ]);

  useEffect(() => {
    window.history.pushState({ xongjogGuard: true }, '');

    const onPopState = () => {
      const s = navStateRef.current;

      if (s.mediaPreview) {
        setMediaPreview(null);
        window.history.pushState({ xongjogGuard: true }, '');
        return;
      }

      if (s.viewOnceSession) {
        destroyViewOnceMessage(s.viewOnceSession.msg);
        window.history.pushState({ xongjogGuard: true }, '');
        return;
      }

      if (s.activeCall && !s.callMinimized) {
        setCallMinimized(true);
        window.history.pushState({ xongjogGuard: true }, '');
        return;
      }

      if (s.activeConference && !s.confMinimized) {
        setConfMinimized(true);
        window.history.pushState({ xongjogGuard: true }, '');
        return;
      }

      if (s.forwardMsg || s.reportModal || s.roomPasskeyPrompt || s.showGroupModal) {
        setForwardMsg(null);
        setReportModal(null);
        setRoomPasskeyPrompt(null);
        setShowGroupModal(false);
        window.history.pushState({ xongjogGuard: true }, '');
        return;
      }

      if (s.showGroupInfo || s.showContactInfo || s.showRoomAdmin) {
        setShowGroupInfo(false);
        setShowContactInfo(false);
        setShowRoomAdmin(false);
        window.history.pushState({ xongjogGuard: true }, '');
        return;
      }

      if (
        s.selectedContact ||
        s.selectedGroup ||
        s.selectedRoomId ||
        s.tab === 'ai' ||
        s.tab === 'profile'
      ) {
        stopTypingNow();
        setSelectedContact(null);
        setSelectedGroup(null);
        setSelectedRoomId(null);
        setActiveRoomMeta(null);
        if (s.tab === 'ai' || s.tab === 'profile') setTab('chats');
        window.history.pushState({ xongjogGuard: true }, '');
        return;
      }

      if (s.activeCall || s.activeConference) {
        setInfoToast('Call is still active. Tap End or Leave to hang up.');
        window.history.pushState({ xongjogGuard: true }, '');
        return;
      }

      window.history.pushState({ xongjogGuard: true }, '');
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [stopTypingNow, destroyViewOnceMessage]);

  useEffect(() => {
    if (!activeCall && !activeConference) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [activeCall, activeConference]);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onEsc);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onEsc);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (!infoToast) return;
    const t = window.setTimeout(() => setInfoToast(''), 3500);
    return () => window.clearTimeout(t);
  }, [infoToast]);

  useEffect(() => {
    if (!bannerError) return;
    const t = window.setTimeout(() => setBannerError(''), 5000);
    return () => window.clearTimeout(t);
  }, [bannerError]);

  useEffect(() => {
    if (!incomingNotice) return;
    const t = window.setTimeout(() => setIncomingNotice(null), 4500);
    return () => window.clearTimeout(t);
  }, [incomingNotice]);

  const updateProfile = useCallback(
    async (patch: Partial<LocalProfile>) => {
      setProfile((prev) => {
        const next = { ...prev, ...patch };
        try {
          localStorage.setItem(profileStorageKey, JSON.stringify(next));
        } catch {
          // Ignore
        }
        return next;
      });

      try {
        const body: Record<string, unknown> = {};
        if (patch.displayName !== undefined) body.displayName = patch.displayName;
        if (patch.about !== undefined) body.bio = patch.about;
        if (patch.avatarDataUrl !== undefined) body.avatarData = patch.avatarDataUrl;

        const res = await fetch('/api/social/profile', {
          method: 'PATCH',
          headers: authHeaders(),
          body: JSON.stringify(body)
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          setBannerError(data.error || 'Could not sync profile to server.');
        }
      } catch {
        setBannerError('Network error syncing profile.');
      }
    },
    [authHeaders, profileStorageKey]
  );

  const openCropperWithDataUrl = (dataUrl: string) => {
    const img = new Image();
    img.onload = () => {
      setCropNaturalSize({ w: img.naturalWidth || 400, h: img.naturalHeight || 400 });
      setCropZoom(1);
      setCropOffset({ x: 0, y: 0 });
      setCropRotation(0);
      setCropSourceUrl(dataUrl);
    };
    img.src = dataUrl;
  };

  const handleAvatarUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setBannerError('Please select a valid image file (PNG, JPG, WEBP).');
      return;
    }
    if (file.size > 6 * 1024 * 1024) {
      setBannerError('Image must be under 6 MB before cropping.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setShowPhotoSourceModal(false);
        openCropperWithDataUrl(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  useEffect(() => {
    if (!liveWebcamOpen) {
      if (cropStreamRef.current) {
        cropStreamRef.current.getTracks().forEach((t) => t.stop());
        cropStreamRef.current = null;
      }
      return;
    }

    let cancelled = false;
    setWebcamError('');

    navigator.mediaDevices
      ?.getUserMedia({ video: { facingMode: 'user' }, audio: false })
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        cropStreamRef.current = stream;
        if (cropVideoRef.current) {
          cropVideoRef.current.srcObject = stream;
        }
      })
      .catch(() => {
        if (!cancelled) {
          setWebcamError('Could not access camera. Use Gallery / Device instead.');
        }
      });

    return () => {
      cancelled = true;
      if (cropStreamRef.current) {
        cropStreamRef.current.getTracks().forEach((t) => t.stop());
        cropStreamRef.current = null;
      }
    };
  }, [liveWebcamOpen]);

  const snapWebcamForCrop = () => {
    const vid = cropVideoRef.current;
    if (!vid) return;
    const canvas = document.createElement('canvas');
    canvas.width = vid.videoWidth || 640;
    canvas.height = vid.videoHeight || 640;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
    const snapUrl = canvas.toDataURL('image/jpeg', 0.92);
    setLiveWebcamOpen(false);
    setShowPhotoSourceModal(false);
    openCropperWithDataUrl(snapUrl);
  };

  const handleConfirmCroppedAvatar = () => {
    if (!cropSourceUrl) return;
    const img = new Image();
    img.onload = () => {
      const outSize = 512;
      const canvas = document.createElement('canvas');
      canvas.width = outSize;
      canvas.height = outSize;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.save();
      ctx.translate(outSize / 2, outSize / 2);
      ctx.rotate((cropRotation * Math.PI) / 180);

      const rotatedSwap = cropRotation === 90 || cropRotation === 270;
      const srcW = rotatedSwap ? img.naturalHeight : img.naturalWidth;
      const srcH = rotatedSwap ? img.naturalWidth : img.naturalHeight;

      const baseScale = Math.max(outSize / srcW, outSize / srcH) * cropZoom;
      const drawW = img.naturalWidth * baseScale;
      const drawH = img.naturalHeight * baseScale;

      const panScale = outSize / 260;
      ctx.drawImage(
        img,
        -drawW / 2 + cropOffset.x * panScale,
        -drawH / 2 + cropOffset.y * panScale,
        drawW,
        drawH
      );
      ctx.restore();

      const croppedDataUrl = canvas.toDataURL('image/jpeg', 0.9);
      updateProfile({ avatarDataUrl: croppedDataUrl });
      setCropSourceUrl(null);
      setInfoToast('Profile photo updated.');
    };
    img.src = cropSourceUrl;
  };

  const totalUnread = useMemo(
    () => Object.values(unreadByUser).reduce((sum, n) => sum + n, 0),
    [unreadByUser]
  );

  const filteredContacts = useMemo(() => {
    return contacts.filter((c) => {
      if (chatFilter === 'unread') return (unreadByUser[c.username] || 0) > 0;
      if (chatFilter === 'online') return Boolean(c.online);
      return true;
    });
  }, [contacts, chatFilter, unreadByUser]);

  const filteredMyGroups = useMemo(() => {
    const q = groupSearchQuery.trim().toLowerCase();
    if (!q) return groups;
    return groups.filter(
      (g) =>
        g.name.toLowerCase().includes(q) || (g.description || '').toLowerCase().includes(q)
    );
  }, [groups, groupSearchQuery]);

  const displayedMessages = useMemo(() => {
    const hiddenSet = new Set(hiddenPacketIds);
    const visible = messages.filter((m) => !hiddenSet.has(m.packetId));
    const q = chatSearchTerm.trim().toLowerCase();
    if (!q) return visible;
    return visible.filter(
      (m) =>
        m.text.toLowerCase().includes(q) ||
        (m.fileName || '').toLowerCase().includes(q) ||
        m.sender.toLowerCase().includes(q)
    );
  }, [messages, chatSearchTerm, hiddenPacketIds]);

  const groupMediaItems = useMemo(
    () =>
      messages.filter(
        (m) => m.kind === 'file' && Boolean(m.fileDataUrl) && !parseViewOnceMetadata(m)
      ),
    [messages]
  );

  const mediaByMonth = useMemo(() => {
    const groupsMap = new Map<string, { label: string; items: DecryptedMessage[] }>();
    const sorted = [...groupMediaItems].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
    for (const item of sorted) {
      const d = new Date(item.createdAt);
      const validDate = !Number.isNaN(d.getTime());
      const key = validDate
        ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
        : 'unknown';
      const label = validDate
        ? d.toLocaleString(undefined, { month: 'long', year: 'numeric' })
        : 'Earlier';
      if (!groupsMap.has(key)) groupsMap.set(key, { label, items: [] });
      groupsMap.get(key)!.items.push(item);
    }
    return Array.from(groupsMap.entries()).map(([key, val]) => ({
      key,
      label: val.label,
      items: val.items
    }));
  }, [groupMediaItems]);

  const starredItems = useMemo(
    () => messages.filter((m) => starredPacketIds.includes(m.packetId)),
    [messages, starredPacketIds]
  );

  const getGroupAesKey = useCallback(
    async (group: GroupInfo): Promise<CryptoKey | null> => {
      if (groupAesCacheRef.current[group.id]) {
        return groupAesCacheRef.current[group.id];
      }
      if (!group.wrappedGroupKey) return null;
      try {
        const aesKey = await unwrapAesKeyWithRsa(
          group.wrappedGroupKey,
          keys.encKeyPair.privateKey
        );
        groupAesCacheRef.current[group.id] = aesKey;
        return aesKey;
      } catch {
        return null;
      }
    },
    [keys.encKeyPair.privateKey]
  );

  const decryptWireMessage = useCallback(
    async (
      wire: WireMessage,
      peerPubSignKey?: string,
      groupKey?: CryptoKey | null
    ): Promise<DecryptedMessage> => {
      let result: { ok: true; plaintext: string } | { ok: false; detail: string };

      if (wire.chat_type === 'group' && groupKey) {
        result = await decryptGroupPayload(wire, groupKey);
      } else {
        result = await decryptDirectPayload(wire, user.username, keys, peerPubSignKey);
      }

      if (!result.ok) {
        socketRef.current?.emit('security_alert_report', {
          packetId: wire.packet_id,
          reason: result.detail,
          sender: wire.sender
        });
        return {
          id: wire.id || Date.now(),
          packetId: wire.packet_id,
          sender: wire.sender,
          receiver: wire.receiver,
          seqNum: wire.seq_num,
          kind: 'alert',
          text: `Integrity Check Failed (${result.detail})`,
          fileName: wire.file_name,
          iv: wire.iv,
          ciphertext: wire.ciphertext,
          isRead: wire.is_read,
          createdAt: wire.created_at || new Date().toISOString(),
          verified: false
        };
      }

      let text = result.plaintext;
      let fileName = wire.file_name;
      let fileDataUrl: string | undefined;
      let kind: DecryptedMessage['kind'] = wire.msg_kind === 'file' ? 'file' : 'text';

      if (wire.msg_kind === 'file') {
        try {
          const parsed = JSON.parse(result.plaintext);
          fileName = parsed.fileName || wire.file_name || 'attachment';
          fileDataUrl = parsed.dataUrl;
          if (parsed.viewOnce) {
            text = `CW_VIEWONCE::${JSON.stringify({
              viewOnce: true,
              viewDurationSec: Number(parsed.viewDurationSec) || 0,
              mediaKind: parsed.mediaKind || 'image'
            })}`;
          } else if (parsed.asDocument) {
            text = `CW_DOC::${fileName}`;
          } else {
            text = parsed.caption || `Encrypted file: ${fileName}`;
          }
        } catch {
          kind = 'text';
        }
      }

      return {
        id: wire.id || Date.now(),
        packetId: wire.packet_id,
        sender: wire.sender,
        receiver: wire.receiver,
        seqNum: wire.seq_num,
        kind,
        text,
        fileName,
        fileDataUrl,
        iv: wire.iv,
        ciphertext: wire.ciphertext,
        isRead: wire.is_read,
        createdAt: wire.created_at || new Date().toISOString(),
        verified: !wire.was_tampered && !wire.isReplay
      };
    },
    [keys, user.username]
  );

  const loadDirectory = useCallback(async () => {
    const headers = { Authorization: `Bearer ${token}` };
    const [cRes, gRes, stRes, pRes] = await Promise.allSettled([
      fetch('/api/social/contacts', { headers }),
      fetch('/api/social/groups', { headers }),
      fetch('/api/social/statuses', { headers }),
      fetch('/api/social/profile', { headers })
    ]);

    if (cRes.status === 'fulfilled' && cRes.value.ok) {
      const data = await cRes.value.json();
      const list: RichContact[] = Array.isArray(data) ? data : data.contacts ?? [];
      setContacts(list);
      setSelectedContact((prev) => {
        if (!prev) return null;
        const fresh = list.find((c) => c.username === prev.username);
        return fresh ? { ...prev, ...fresh } : prev;
      });
    }
    if (gRes.status === 'fulfilled' && gRes.value.ok) {
      const data = await gRes.value.json();
      const list: GroupInfo[] = Array.isArray(data) ? data : data.groups ?? [];
      setGroups(list);
      setSelectedGroup((prev) => {
        if (!prev) return null;
        return list.find((g) => g.id === prev.id) || null;
      });
    }
    if (stRes.status === 'fulfilled' && stRes.value.ok) {
      const data = await stRes.value.json();
      setStatuses(Array.isArray(data) ? data : data.statuses ?? []);
    }
    if (pRes.status === 'fulfilled' && pRes.value.ok) {
      const data = await pRes.value.json();
      if (data?.profile) {
        const synced: LocalProfile = {
          displayName: data.profile.displayName || user.username,
          about: data.profile.bio || 'Available on Xongjog E2EE',
          avatarDataUrl: data.profile.avatarData || null
        };
        setProfile(synced);
        try {
          localStorage.setItem(profileStorageKey, JSON.stringify(synced));
        } catch {
          // Ignore
        }
      }
    }
  }, [profileStorageKey, token, user.username]);

  const loadStatusesOnly = useCallback(async () => {
    try {
      const res = await fetch('/api/social/statuses', {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        const data = await res.json();
        setStatuses(Array.isArray(data) ? data : data.statuses ?? []);
      }
    } catch {
      // Ignore
    }
  }, [token]);

  useEffect(() => {
    loadDirectory();
  }, [loadDirectory]);

  useEffect(() => {
    const socket = io({
      auth: { token },
      transports: ['websocket']
    });
    socketRef.current = socket;

    socket.on('connect', () => {
      socket.emit('user:register', user.username);
      socket.emit('room:list');
      socket.emit('conf:list');
    });

    socket.on('groups_updated', () => {
      loadDirectory();
    });

    socket.on('contacts_updated', () => {
      loadDirectory();
    });

    socket.on('messages_read', ({ by }: { by: string }) => {
      if (!by) return;
      setMessages((prev) =>
        prev.map((m) =>
          m.sender === user.username && m.receiver === by ? { ...m, isRead: true } : m
        )
      );
    });

    socket.on('group:voice_state', (state: GroupVoiceSessionState) => {
  setGroupVoiceById((prev) => ({ ...prev, [state.groupId]: state }));
});

    socket.on('statuses_updated', () => {
      loadStatusesOnly();
    });
    socket.on('status_added', () => {
      loadStatusesOnly();
    });

    socket.on(
      'message_reaction',
      ({
        packetId,
        by,
        emoji
      }: {
        packetId: string;
        by: string;
        emoji: string | null;
      }) => {
        if (!packetId || !by) return;
        setReactionsByPacket((prev) => {
          const copy = { ...(prev[packetId] || {}) };
          if (emoji) copy[by] = emoji;
          else delete copy[by];
          return { ...prev, [packetId]: copy };
        });
      }
    );

    socket.on(
      'profile_updated',
      (payload: {
        username: string;
        displayName?: string;
        bio?: string;
        avatarData?: string | null;
      }) => {
        if (!payload?.username) return;
        const uname = payload.username.toLowerCase();

        if (uname === user.username.toLowerCase()) {
          setProfile((prev) => {
            const next: LocalProfile = {
              displayName: payload.displayName ?? prev.displayName,
              about: payload.bio ?? prev.about,
              avatarDataUrl:
                payload.avatarData !== undefined ? payload.avatarData : prev.avatarDataUrl
            };
            try {
              localStorage.setItem(profileStorageKey, JSON.stringify(next));
            } catch {
              // Ignore
            }
            return next;
          });
        }

        setContacts((prev) =>
          prev.map((c) =>
            c.username === uname
              ? {
                  ...c,
                  displayName: payload.displayName ?? c.displayName,
                  bio: payload.bio ?? c.bio,
                  avatarData:
                    payload.avatarData !== undefined ? payload.avatarData : c.avatarData
                }
              : c
          )
        );
        setSelectedContact((prev) =>
          prev && prev.username === uname
            ? {
                ...prev,
                displayName: payload.displayName ?? prev.displayName,
                bio: payload.bio ?? prev.bio,
                avatarData:
                  payload.avatarData !== undefined ? payload.avatarData : prev.avatarData
              }
            : prev
        );
      }
    );

    socket.on('message_deleted', ({ packetId }: { packetId: string }) => {
      setMessages((prev) => prev.filter((m) => m.packetId !== packetId));
      setSelectedPacketIds((prev) => prev.filter((id) => id !== packetId));
    });

    socket.on('notification:new', (notif: NotificationItem) => {
      setNotifications((prev) =>
        prev.some((n) => n.id === notif.id) ? prev : [notif, ...prev]
      );
      if (document.hidden) {
        showBrowserNotification(notif.title, notif.body, true);
      }
    });

    socket.on(
      'presence_update',
      ({ username: peerUser, online }: { username: string; online: boolean }) => {
        setContacts((prev) =>
          prev.map((c) => (c.username === peerUser ? { ...c, online } : c))
        );
        setSelectedContact((prev) =>
          prev && prev.username === peerUser ? { ...prev, online } : prev
        );
      }
    );

    socket.on('peer_typing', ({ from, isTyping }: { from: string; isTyping: boolean }) => {
      if (peerTypingTimerRef.current) {
        window.clearTimeout(peerTypingTimerRef.current);
        peerTypingTimerRef.current = null;
      }
      if (isTyping) {
        setTypingPeer(from);
        peerTypingTimerRef.current = window.setTimeout(() => {
          setTypingPeer((curr) => (curr === from ? null : curr));
        }, 3000);
      } else {
        setTypingPeer((curr) => (curr === from ? null : curr));
      }
    });

    socket.on('session_revoked', () => {
      setBannerError('Your session was suspended or placed under review by Xongjog Safety.');
      onLogout();
    });

    socket.on(
      'call:offer',
      (callPayload: {
        from: CallPeer;
        callType?: 'audio' | 'video';
        offer: RTCSessionDescriptionInit;
      }) => {
        const mode = callPayload.callType === 'video' ? 'video' : 'audio';
        const knownPeer = contactsRef.current.find(
          (c) => c.username === callPayload.from.username.toLowerCase()
        );
        addCallLog({
          username: callPayload.from.username,
          displayName: callPayload.from.displayName || callPayload.from.username,
          callType: mode,
          direction: 'incoming'
        });
        setCallMinimized(false);
        setActiveCall({
          peer: {
            ...callPayload.from,
            avatarData: callPayload.from.avatarData ?? knownPeer?.avatarData ?? null
          },
          callType: mode,
          direction: 'incoming',
          incomingOffer: callPayload.offer
        });
        showBrowserNotification(
          `Incoming Xongjog ${mode === 'video' ? 'Video' : 'Voice'} Call`,
          `${callPayload.from.displayName || callPayload.from.username} is calling you. Click to answer.`,
          true
        );
      }
    );

    socket.on('call:peer_offline', ({ to }: { to: string }) => {
      setInfoToast(`@${to} is currently offline — a missed call notification was sent.`);
    });

    socket.on('room:list', (list: LiveRoomSummary[]) => {
      const arr = Array.isArray(list) ? list : [];
      setLiveRooms(arr);
      setActiveRoomMeta((prev) => {
        if (!prev) return null;
        return arr.find((r) => r.id === prev.id) || prev;
      });
    });

    socket.on('room:search_results', (list: LiveRoomSummary[]) => {
      setRoomSearchResults(Array.isArray(list) ? list : []);
    });

    socket.on('room:created', (room: LiveRoomSummary) => {
      setShowCreateRoom(false);
      setNewRoomName('');
      setNewRoomTopic('');
      setNewRoomPrivate(false);
      setNewRoomPasskey('');
      setShowNewRoomKey(false);
      setInfoToast(
        room.isPrivate
          ? `Private room #${room.name} created! Share the name & passkey to invite others.`
          : `Public room #${room.name} is now live for everyone.`
      );
      socket.emit('room:join', { roomId: room.id });
    });

    socket.on(
      'room:joined',
      ({ room, messages: hist }: { room: LiveRoomSummary; messages: LiveRoomMessage[] }) => {
        setRoomPasskeyPrompt(null);
        setRoomPasskeyInput('');
        setShowUnlockPasskey(false);
        setRoomPasskeyError('');
        setSelectedContact(null);
        setSelectedGroup(null);
        setShowContactInfo(false);
        setShowGroupInfo(false);
        setSelectedRoomId(room.id);
        setActiveRoomMeta(room);
        setRoomMessages(Array.isArray(hist) ? hist : []);
        setTab('rooms');
      }
    );

    socket.on('room:meta', (room: LiveRoomSummary) => {
      setActiveRoomMeta((prev) => (prev && prev.id === room.id ? room : prev));
    });

    socket.on('room:history', ({ messages: hist }: { messages: LiveRoomMessage[] }) => {
      setRoomMessages(Array.isArray(hist) ? hist : []);
    });

    socket.on('room:message', (msg: LiveRoomMessage) => {
      setRoomMessages((prev) => [...prev, msg]);
    });

    socket.on('room:passkey_error', ({ error }: { roomId: string; error: string }) => {
      setRoomPasskeyError(error || 'Incorrect passkey.');
    });

    socket.on('room:error', ({ error }: { error: string }) => {
      setBannerError(error || 'Room action failed.');
    });

    socket.on('room:notice', ({ message }: { message: string }) => {
      setInfoToast(message);
    });

    socket.on('room:kicked', ({ roomId, message }: { roomId: string; message: string }) => {
      setSelectedRoomId((curr) => (curr === roomId ? null : curr));
      setActiveRoomMeta((curr) => (curr?.id === roomId ? null : curr));
      setShowRoomAdmin(false);
      setBannerError(message || 'You were removed from the room.');
    });

    socket.on('room:deleted', ({ roomId, message }: { roomId: string; message: string }) => {
      setSelectedRoomId((curr) => (curr === roomId ? null : curr));
      setActiveRoomMeta((curr) => (curr?.id === roomId ? null : curr));
      setShowRoomAdmin(false);
      setInfoToast(message || 'Room was deleted.');
    });

    socket.on('conf:active_list', (list: LiveConferenceSummary[]) => {
      setLiveConferences(Array.isArray(list) ? list : []);
    });

    return () => {
      if (typingIdleTimerRef.current) window.clearTimeout(typingIdleTimerRef.current);
      if (peerTypingTimerRef.current) window.clearTimeout(peerTypingTimerRef.current);
      socket.disconnect();
    };
  }, [
    addCallLog,
    token,
    user.username,
    onLogout,
    loadDirectory,
    loadStatusesOnly,
    profileStorageKey
  ]);

  useEffect(() => {
    const q = roomSearchQuery.trim();
    if (!q) {
      setRoomSearchResults([]);
      return;
    }
    const timer = window.setTimeout(() => {
      socketRef.current?.emit('room:search', { query: q });
    }, 200);
    return () => window.clearTimeout(timer);
  }, [roomSearchQuery]);

  useEffect(() => {
    if (!selectedContact && !selectedGroup) return;
    let lastAlertAt = 0;

    const notifyCapture = (reason: string) => {
      const now = Date.now();
      if (now - lastAlertAt < 2500) return;
      lastAlertAt = now;

      const target = selectedGroup
        ? String(selectedGroup.id)
        : selectedContact?.username?.trim().toLowerCase();
      if (!target) return;

      socketRef.current?.emit('screenshot_alert', {
        chatType: selectedGroup ? 'group' : 'direct',
        target,
        action: reason
      });
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const isPrintScreen = e.key === 'PrintScreen' || e.code === 'PrintScreen';
      const isCaptureCombo =
        (e.ctrlKey || e.metaKey) && e.shiftKey && ['s', 'S', '3', '4'].includes(e.key);
      if (isPrintScreen || isCaptureCombo) {
        notifyCapture('took a screenshot of the chat');
      }
    };

    const onMetaOrWinKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Meta' || e.key === 'OS') {
        window.setTimeout(() => {
          if (document.hasFocus() === false) {
            notifyCapture('may have captured a screenshot using screen snipping');
          }
        }, 350);
      }
    };

    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('keydown', onMetaOrWinKeyDown);
    return () => {
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('keydown', onMetaOrWinKeyDown);
    };
  }, [selectedContact, selectedGroup]);

  async function handleTranslateMessage(msg: DecryptedMessage, targetLang: string) {
    setContextMenu(null);
    const parsed = parseQuotedEnvelope(msg.text);
    if (!parsed.body || msg.kind !== 'text' || parsed.body.startsWith('CW_RICH::')) return;

    setTranslations((prev) => ({
      ...prev,
      [msg.packetId]: { text: '', targetLang, loading: true }
    }));

    try {
      const res = await fetch('/api/ai/translate', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ text: parsed.body, targetLang })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Translation failed');

      setTranslations((prev) => ({
        ...prev,
        [msg.packetId]: {
          text: data.translated || parsed.body,
          targetLang,
          detectedLang: data.detectedLang,
          loading: false
        }
      }));
    } catch (err: unknown) {
      setTranslations((prev) => {
        const next = { ...prev };
        delete next[msg.packetId];
        return next;
      });
      setBannerError(err instanceof Error ? err.message : 'Unable to translate message');
    }
  }

  function togglePacketSelection(packetId: string) {
    setSelectedPacketIds((prev) =>
      prev.includes(packetId) ? prev.filter((id) => id !== packetId) : [...prev, packetId]
    );
  }

  function exitSelectionMode() {
    setSelectionMode(false);
    setSelectedPacketIds([]);
  }

  function handleDeletePacketsForMe(packetIds: string[]) {
    setHiddenPacketIds((prev) => {
      const merged = Array.from(new Set([...prev, ...packetIds]));
      try {
        localStorage.setItem(hiddenStorageKey, JSON.stringify(merged));
      } catch {
        // Ignore
      }
      return merged;
    });
    setDeleteModalPackets(null);
    exitSelectionMode();
  }

  async function handleDeletePacketsForEveryone(packetIds: string[]) {
    setDeleteModalPackets(null);
    setBannerError('');
    try {
      for (const packetId of packetIds) {
        const res = await fetch(`/api/social/messages/${encodeURIComponent(packetId)}`, {
          method: 'DELETE',
          headers: authHeaders()
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || 'Could not delete one or more messages');
        }
      }
      const deletedSet = new Set(packetIds);
      setMessages((prev) => prev.filter((m) => !deletedSet.has(m.packetId)));
      exitSelectionMode();
    } catch (err: unknown) {
      setBannerError(err instanceof Error ? err.message : 'Delete failed');
    }
  }

  async function handleRemoveContact(targetUsername: string) {
    await fetch(`/api/social/contacts/${encodeURIComponent(targetUsername)}`, {
      method: 'DELETE',
      headers: authHeaders()
    });
    setContacts((prev) => prev.filter((c) => c.username !== targetUsername));
    setInfoToast(`Removed @${targetUsername} from saved contacts.`);
  }

  async function handleSaveContact(targetUsername: string) {
    const res = await fetch('/api/social/contacts', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ username: targetUsername })
    });
    if (res.ok) {
      await loadDirectory();
      setInfoToast(`Saved @${targetUsername} to your contacts.`);
    }
  }

  useEffect(() => {
    const socket = socketRef.current;
    if (!socket) return;

    const handleReceive = async (wire: WireMessage) => {
      const isDirect = wire.chat_type === 'direct';
      const isGroup = wire.chat_type === 'group';

      if (isDirect && wire.sender && wire.sender !== user.username) {
        setTypingPeer((curr) => (curr === wire.sender ? null : curr));

        const isViewingSender = selectedContact?.username === wire.sender;

        if (document.hidden) {
          showBrowserNotification('Xongjog', `New encrypted message from @${wire.sender}`);
        }

        setContacts((prev) => {
          const existing = prev.find((c) => c.username === wire.sender);
          if (existing) {
            return [existing, ...prev.filter((c) => c.username !== wire.sender)];
          }
          return [
            {
              username: wire.sender,
              displayName: wire.sender,
              online: true,
              rsaEncPub: '',
              rsaSignPub: ''
            } as RichContact,
            ...prev
          ];
        });

        setLastMessageByPeer((prev) => ({
          ...prev,
          [wire.sender]:
            prev[wire.sender] ||
            (wire.msg_kind === 'file' ? wire.file_name || 'Attachment' : 'Encrypted message')
        }));

        fetch(`/api/social/users/search?q=${encodeURIComponent(wire.sender)}`, {
          headers: { Authorization: `Bearer ${token}` }
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((data) => {
            const list: RichContact[] = Array.isArray(data) ? data : data?.users ?? [];
            const match = list.find((u) => u.username === wire.sender);
            if (match) {
              setContacts((prev) =>
                prev.map((c) =>
                  c.username === match.username ? { ...c, ...match, online: true } : c
                )
              );
              setSelectedContact((prev) =>
                prev && prev.username === match.username
                  ? { ...prev, ...match, online: true }
                  : prev
              );
            }
          })
          .catch(() => {});

        if (!isViewingSender) {
          setUnreadByUser((prev) => ({
            ...prev,
            [wire.sender]: (prev[wire.sender] || 0) + 1
          }));
          setIncomingNotice({
            sender: wire.sender,
            text: `New encrypted message from @${wire.sender}`
          });
        }
      }

      const isActiveDirect =
        isDirect &&
        selectedContact &&
        (wire.sender === selectedContact.username || wire.receiver === selectedContact.username);

      const isActiveGroup =
        isGroup && selectedGroup && String(wire.receiver) === String(selectedGroup.id);

      if (!isActiveDirect && !isActiveGroup) {
        return;
      }

      const groupKey =
        isActiveGroup && selectedGroup ? await getGroupAesKey(selectedGroup) : null;
      const senderPub =
        wire.sender === user.username
          ? user.rsaSignPub
          : contacts.find((c) => c.username === wire.sender)?.rsaSignPub ??
            selectedContact?.rsaSignPub;

      const dec = await decryptWireMessage(wire, senderPub, groupKey);
      if (isDirect) {
        const peerKey = wire.sender === user.username ? wire.receiver : wire.sender;
        setLastMessageByPeer((prev) => ({ ...prev, [peerKey]: formatMessagePreview(dec) }));
      }

      setMessages((prev) => {
        const exists = prev.some(
          (m) =>
            (m.packetId && dec.packetId && m.packetId === dec.packetId) ||
            (m.sender === dec.sender && m.receiver === dec.receiver && m.seqNum === dec.seqNum)
        );
        if (exists) {
          return prev.map((m) =>
            (m.packetId && dec.packetId && m.packetId === dec.packetId) ||
            (m.sender === dec.sender && m.receiver === dec.receiver && m.seqNum === dec.seqNum)
              ? { ...dec, id: m.id }
              : m
          );
        }
        return [...prev, dec];
      });

      if (isActiveDirect && wire.sender !== user.username) {
        socket.emit('messages_read', { peer: wire.sender });
      }
    };

    socket.on('encrypted_message', handleReceive);
    socket.on('message_persisted', handleReceive);
    return () => {
      socket.off('encrypted_message', handleReceive);
      socket.off('message_persisted', handleReceive);
    };
  }, [
    contacts,
    decryptWireMessage,
    getGroupAesKey,
    selectedContact,
    selectedGroup,
    token,
    user.rsaSignPub,
    user.username
  ]);

  useEffect(() => {
    if (!selectedContact) return;
    let cancelled = false;

    const loadDirect = async () => {
      if (selectedContact.rsaEncPub) {
        const fp = await computeFingerprint(selectedContact.rsaEncPub);
        if (!cancelled) setPeerFingerprint(fp);
      }

      const res = await fetch(
        `/api/social/messages/direct/${encodeURIComponent(selectedContact.username)}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!res.ok) return;

      const payload = await res.json();
      const rawList: WireMessage[] = Array.isArray(payload) ? payload : payload.messages ?? [];
      const decrypted: DecryptedMessage[] = [];
      let maxSeq = 0;

      for (const wire of rawList) {
        if (wire.seq_num > maxSeq) maxSeq = wire.seq_num;
        const senderSignPub =
          wire.sender === user.username ? user.rsaSignPub : selectedContact.rsaSignPub;
        decrypted.push(await decryptWireMessage(wire, senderSignPub));
      }

      seqCountersRef.current[`direct:${selectedContact.username}`] = maxSeq;
      if (!cancelled) {
        setMessages(decrypted);
        if (decrypted.length > 0) {
          const last = decrypted[decrypted.length - 1];
          setLastMessageByPeer((prev) => ({
            ...prev,
            [selectedContact.username]: formatMessagePreview(last)
          }));
        }
        socketRef.current?.emit('messages_read', { peer: selectedContact.username });
      }
    };

    loadDirect();
    return () => {
      cancelled = true;
    };
  }, [decryptWireMessage, selectedContact?.username, token, user.rsaSignPub, user.username]);

  useEffect(() => {
    if (!selectedGroup) {
      return;
    }
    let cancelled = false;
    socketRef.current?.emit('group:voice_query', { groupId: selectedGroup.id });

    const loadGroup = async () => {
      const aesKey = await getGroupAesKey(selectedGroup);
      const res = await fetch(`/api/social/messages/group/${selectedGroup.id}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok) return;

      const payload = await res.json();
      const rawList: WireMessage[] = Array.isArray(payload) ? payload : payload.messages ?? [];
      const decrypted: DecryptedMessage[] = [];
      let maxSeq = 0;

      for (const wire of rawList) {
        if (wire.seq_num > maxSeq) maxSeq = wire.seq_num;
        decrypted.push(await decryptWireMessage(wire, undefined, aesKey));
      }

      seqCountersRef.current[`group:${selectedGroup.id}`] = maxSeq;
      if (!cancelled) setMessages(decrypted);
    };

    loadGroup();
    return () => {
      cancelled = true;
    };
  }, [
    decryptWireMessage,
    getGroupAesKey,
    selectedGroup?.id,
    selectedGroup?.wrappedGroupKey,
    token
  ]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, aiMessages, roomMessages]);

  useEffect(() => {
    const q = searchQuery.trim().replace(/^@/, '');
    if (q.length < 2) {
      setSearchResults([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/social/users/search?q=${encodeURIComponent(q)}`, {
          headers: { Authorization: `Bearer ${token}` }
        });
        if (res.ok) {
          const data = await res.json();
          const list: RichContact[] = Array.isArray(data) ? data : data.users ?? [];
          setSearchResults(list.filter((u) => u.username !== user.username));
        }
      } catch {
        // Ignore
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchQuery, token, user.username]);

  useEffect(() => {
    if (tab !== 'groups') return;
    const q = groupSearchQuery.trim();
    if (q.length < 1) {
      setDiscoverGroups([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/social/groups/search?q=${encodeURIComponent(q)}`, {
          headers: { Authorization: `Bearer ${token}` }
        });
        if (res.ok) {
          const data = await res.json();
          const list: SearchGroupResult[] = Array.isArray(data) ? data : data.groups ?? [];
          setDiscoverGroups(list.filter((g) => !g.isMember));
        }
      } catch {
        // Ignore
      }
    }, 220);
    return () => window.clearTimeout(timer);
  }, [groupSearchQuery, tab, token]);

  useEffect(() => {
    if (!showGroupModal) return;
    const q = createMemberQuery.trim().replace(/^@/, '');
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/social/users/search?q=${encodeURIComponent(q)}`, {
          headers: { Authorization: `Bearer ${token}` }
        });
        if (res.ok) {
          const data = await res.json();
          const list: RichContact[] = Array.isArray(data) ? data : data.users ?? [];
          setCreateMemberResults(
            list.filter(
              (u) =>
                u.username !== user.username &&
                !pickedMembers.some((p) => p.username === u.username)
            )
          );
        }
      } catch {
        // Ignore
      }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [createMemberQuery, pickedMembers, showGroupModal, token, user.username]);

  useEffect(() => {
    if (!showGroupInfo || !selectedGroup) return;
    const q = addMemberQuery.trim().replace(/^@/, '');
    if (q.length < 1) {
      setAddMemberResults([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/social/users/search?q=${encodeURIComponent(q)}`, {
          headers: { Authorization: `Bearer ${token}` }
        });
        if (res.ok) {
          const data = await res.json();
          const list: RichContact[] = Array.isArray(data) ? data : data.users ?? [];
          const existingSet = new Set(selectedGroup.members || []);
          setAddMemberResults(
            list.filter((u) => u.username !== user.username && !existingSet.has(u.username))
          );
        }
      } catch {
        // Ignore
      }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [addMemberQuery, selectedGroup, showGroupInfo, token, user.username]);

  async function sendEncryptedContent(
    plaintext: string,
    msgKind: 'text' | 'file' = 'text',
    fileName?: string,
    overrideTarget?: { contact?: RichContact; group?: GroupInfo }
  ) {
    if (!plaintext.trim()) return;
    const targetContact = overrideTarget?.contact ?? (overrideTarget ? null : selectedContact);
    const targetGroup = overrideTarget?.group ?? (overrideTarget ? null : selectedGroup);

    if (
      targetGroup &&
      targetGroup.adminOnlyMessaging &&
      targetGroup.myRole === 'member'
    ) {
      setBannerError('Only group admins can send messages right now.');
      return;
    }

    stopTypingNow();
    setSending(true);
    setBannerError('');

    let wirePlaintext = plaintext;
    if (msgKind === 'text' && replyTo && !overrideTarget) {
      wirePlaintext = `CW_MSG::${JSON.stringify({
        replyTo,
        body: plaintext
      })}`;
    }

    try {
      const packetId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `pkt-${Date.now()}-${Math.random().toString(36).slice(2)}`;

      let displayText = wirePlaintext;
      let fileDataUrl: string | undefined;
      if (msgKind === 'file') {
        try {
          const parsed = JSON.parse(wirePlaintext);
          fileDataUrl = parsed.dataUrl;
          if (parsed.viewOnce) {
            displayText = `CW_VIEWONCE::${JSON.stringify({
              viewOnce: true,
              viewDurationSec: Number(parsed.viewDurationSec) || 0,
              mediaKind: parsed.mediaKind || 'image'
            })}`;
          } else if (parsed.asDocument) {
            displayText = `CW_DOC::${fileName || parsed.fileName || 'Document'}`;
          } else {
            displayText =
              parsed.caption || `Encrypted file: ${fileName || parsed.fileName || 'attachment'}`;
          }
        } catch {
          displayText = wirePlaintext;
        }
      }

      if (targetContact) {
        const roomKey = `direct:${targetContact.username}`;
        const seqNum = (seqCountersRef.current[roomKey] || 0) + 1;
        seqCountersRef.current[roomKey] = seqNum;

        const enc = await encryptDirectPayload(
          wirePlaintext,
          keys,
          targetContact.rsaEncPub,
          seqNum
        );

        socketRef.current?.emit('send_encrypted', {
          packetId,
          chatType: 'direct',
          receiver: targetContact.username,
          seqNum,
          msgKind,
          fileName: fileName || null,
          iv: enc.iv,
          ciphertext: enc.ciphertext,
          wrappedKeyForReceiver: enc.wrappedKeyForReceiver,
          wrappedKeyForSender: enc.wrappedKeyForSender,
          signature: enc.signature
        });

        const builtMsg: DecryptedMessage = {
          id: Date.now(),
          packetId,
          sender: user.username,
          receiver: targetContact.username,
          seqNum,
          kind: msgKind,
          text: displayText,
          fileName,
          fileDataUrl,
          iv: enc.iv,
          ciphertext: enc.ciphertext,
          isRead: false,
          createdAt: new Date().toISOString(),
          verified: true
        };

        setLastMessageByPeer((prev) => ({
          ...prev,
          [targetContact.username]: formatMessagePreview(builtMsg)
        }));

        if (!overrideTarget || selectedContact?.username === targetContact.username) {
          setMessages((prev) => [...prev, builtMsg]);
        }
      } else if (targetGroup) {
        const aesKey = await getGroupAesKey(targetGroup);
        if (!aesKey) {
          throw new Error('Missing unwrapped AES key for this group.');
        }

        const roomKey = `group:${targetGroup.id}`;
        const seqNum = (seqCountersRef.current[roomKey] || 0) + 1;
        seqCountersRef.current[roomKey] = seqNum;

        const enc = await encryptGroupPayload(wirePlaintext, aesKey, keys, seqNum);

        socketRef.current?.emit('send_encrypted', {
          packetId,
          chatType: 'group',
          receiver: String(targetGroup.id),
          seqNum,
          msgKind,
          fileName: fileName || null,
          iv: enc.iv,
          ciphertext: enc.ciphertext,
          signature: enc.signature
        });

        if (!overrideTarget || selectedGroup?.id === targetGroup.id) {
          setMessages((prev) => [
            ...prev,
            {
              id: Date.now(),
              packetId,
              sender: user.username,
              receiver: String(targetGroup.id),
              seqNum,
              kind: msgKind,
              text: displayText,
              fileName,
              fileDataUrl,
              iv: enc.iv,
              ciphertext: enc.ciphertext,
              isRead: false,
              createdAt: new Date().toISOString(),
              verified: true
            }
          ]);
        }
      }

      if (msgKind === 'text' && !overrideTarget) {
        setDraft('');
        setReplyTo(null);
      }
    } catch (err: unknown) {
      setBannerError(err instanceof Error ? err.message : 'Encryption failed');
    } finally {
      setSending(false);
    }
  }

  async function handleForwardToTarget(target: { contact?: RichContact; group?: GroupInfo }) {
    if (!forwardMsg) return;
    const msgToForward = forwardMsg;
    setForwardMsg(null);

    if (msgToForward.kind === 'file' && msgToForward.fileDataUrl) {
      const envelope = JSON.stringify({
        fileName: msgToForward.fileName || 'forwarded-file',
        dataUrl: msgToForward.fileDataUrl,
        caption: `↪ Forwarded: ${msgToForward.fileName || 'Attachment'}`
      });
      await sendEncryptedContent(
        envelope,
        'file',
        msgToForward.fileName ?? undefined,
        target
      );
    } else {
      const parsed = parseQuotedEnvelope(msgToForward.text);
      const fwdPayload = `CW_MSG::${JSON.stringify({
        forwarded: true,
        body: parsed.body
      })}`;
      await sendEncryptedContent(fwdPayload, 'text', undefined, target);
    }
    setInfoToast(
      `Forwarded to ${
        target.contact
          ? target.contact.displayName || target.contact.username
          : target.group?.name
      }.`
    );
  }

  async function handleCreateGroup(e: React.FormEvent) {
    e.preventDefault();
    if (!newGroupName.trim()) return;
    setGroupActionBusy(true);
    setBannerError('');
    try {
      const groupAesKey = await generateAesKey();
      const memberPayloads: { username: string; wrappedGroupKey: string }[] = [
        {
          username: user.username,
          wrappedGroupKey: await wrapAesKeyWithRsa(groupAesKey, keys.rsaEncPub)
        }
      ];
      for (const picked of pickedMembers) {
        if (picked.rsaEncPub) {
          memberPayloads.push({
            username: picked.username,
            wrappedGroupKey: await wrapAesKeyWithRsa(groupAesKey, picked.rsaEncPub)
          });
        }
      }
      const res = await fetch('/api/social/groups', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          name: newGroupName.trim(),
          description: newGroupDesc.trim(),
          members: memberPayloads,
          requireAdminApproval: newGroupApproval,
          adminOnlyMessaging: newGroupAdminOnly,
          isSearchable: newGroupSearchable
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to create encrypted group');
      setShowGroupModal(false);
      setNewGroupName('');
      setNewGroupDesc('');
      setNewGroupApproval(false);
      setNewGroupAdminOnly(false);
      setNewGroupSearchable(true);
      setPickedMembers([]);
      setCreateMemberQuery('');
      await loadDirectory();
      setInfoToast(
        `Group "${data.group?.name || newGroupName}" created (Capacity: 3,000 members).`
      );
    } catch (err: unknown) {
      setBannerError(err instanceof Error ? err.message : 'Could not create group');
    } finally {
      setGroupActionBusy(false);
    }
  }

  async function handleRequestJoinGroup(groupItem: SearchGroupResult) {
    setGroupActionBusy(true);
    setBannerError('');
    try {
      const res = await fetch(`/api/social/groups/${groupItem.id}/join-request`, {
        method: 'POST',
        headers: authHeaders()
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not send join request');
      setDiscoverGroups((prev) =>
        prev.map((g) => (g.id === groupItem.id ? { ...g, hasRequested: true } : g))
      );
      setInfoToast(data.message || `Join request sent to ${groupItem.name}.`);
    } catch (err: unknown) {
      setBannerError(err instanceof Error ? err.message : 'Join request failed');
    } finally {
      setGroupActionBusy(false);
    }
  }

  async function handleAddMemberToGroup(candidate: RichContact) {
    if (!selectedGroup) return;
    setGroupActionBusy(true);
    setBannerError('');
    try {
      const isAdminOrOwner =
        selectedGroup.myRole === 'owner' || selectedGroup.myRole === 'admin';
      const needsApproval = Boolean(selectedGroup.requireAdminApproval) && !isAdminOrOwner;

      let wrappedGroupKey: string | undefined;
      if (!needsApproval) {
        const aesKey = await getGroupAesKey(selectedGroup);
        if (!aesKey) throw new Error('Unable to unwrap group AES key.');
        if (!candidate.rsaEncPub) throw new Error(`@${candidate.username} has no public key.`);
        wrappedGroupKey = await wrapAesKeyWithRsa(aesKey, candidate.rsaEncPub);
      }

      const res = await fetch(`/api/social/groups/${selectedGroup.id}/members`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          username: candidate.username,
          wrappedGroupKey
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not add member');
      setAddMemberQuery('');
      setAddMemberResults([]);
      setInfoToast(data.message || `Updated @${candidate.username}`);
      await loadDirectory();
    } catch (err: unknown) {
      setBannerError(err instanceof Error ? err.message : 'Add member failed');
    } finally {
      setGroupActionBusy(false);
    }
  }

  async function handleApproveRequest(reqItem: GroupJoinRequest) {
    if (!selectedGroup) return;
    setGroupActionBusy(true);
    setBannerError('');
    try {
      const aesKey = await getGroupAesKey(selectedGroup);
      if (!aesKey) throw new Error('Unable to unwrap group AES key.');
      if (!reqItem.rsaEncPub) throw new Error(`@${reqItem.username} is missing a public key.`);
      const wrappedGroupKey = await wrapAesKeyWithRsa(aesKey, reqItem.rsaEncPub);

      const res = await fetch(
        `/api/social/groups/${selectedGroup.id}/requests/${encodeURIComponent(reqItem.username)}/approve`,
        {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ wrappedGroupKey })
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Approval failed');
      setInfoToast(`Approved @${reqItem.username} and shared E2EE key.`);
      await loadDirectory();
    } catch (err: unknown) {
      setBannerError(err instanceof Error ? err.message : 'Approval failed');
    } finally {
      setGroupActionBusy(false);
    }
  }

  async function handleRejectRequest(targetUsername: string) {
    if (!selectedGroup) return;
    setGroupActionBusy(true);
    try {
      await fetch(
        `/api/social/groups/${selectedGroup.id}/requests/${encodeURIComponent(targetUsername)}`,
        { method: 'DELETE', headers: authHeaders() }
      );
      await loadDirectory();
    } finally {
      setGroupActionBusy(false);
    }
  }

  async function handleToggleRole(targetUsername: string, nextRole: 'admin' | 'member') {
    if (!selectedGroup) return;
    setGroupActionBusy(true);
    setBannerError('');
    try {
      const res = await fetch(
        `/api/social/groups/${selectedGroup.id}/members/${encodeURIComponent(targetUsername)}/role`,
        {
          method: 'PATCH',
          headers: authHeaders(),
          body: JSON.stringify({ role: nextRole })
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Role update failed');
      setInfoToast(
        nextRole === 'admin'
          ? `@${targetUsername} is now a Group Admin.`
          : `@${targetUsername} was changed to Member.`
      );
      await loadDirectory();
    } catch (err: unknown) {
      setBannerError(err instanceof Error ? err.message : 'Role update failed');
    } finally {
      setGroupActionBusy(false);
    }
  }

  async function handleRemoveOrLeave(targetUsername: string) {
    if (!selectedGroup) return;
    setGroupActionBusy(true);
    setBannerError('');
    try {
      const res = await fetch(
        `/api/social/groups/${selectedGroup.id}/members/${encodeURIComponent(targetUsername)}`,
        { method: 'DELETE', headers: authHeaders() }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Action failed');
      if (targetUsername === user.username) {
        setSelectedGroup(null);
        setShowGroupInfo(false);
        setInfoToast('You left the group.');
      }
      await loadDirectory();
    } catch (err: unknown) {
      setBannerError(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setGroupActionBusy(false);
    }
  }

  async function handleDestroyGroup() {
    if (!selectedGroup) return;
    const confirmed = window.confirm(
      `Permanently destroy "${selectedGroup.name}"? This deletes the group, all members, and all encrypted messages for everyone and cannot be undone.`
    );
    if (!confirmed) return;
    setGroupActionBusy(true);
    setBannerError('');
    try {
      const res = await fetch(`/api/social/groups/${selectedGroup.id}`, {
        method: 'DELETE',
        headers: authHeaders()
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not destroy group');
      const oldName = selectedGroup.name;
      setSelectedGroup(null);
      setShowGroupInfo(false);
      setInfoToast(`Group "${oldName}" was permanently destroyed.`);
      await loadDirectory();
    } catch (err: unknown) {
      setBannerError(err instanceof Error ? err.message : 'Destroy group failed');
    } finally {
      setGroupActionBusy(false);
    }
  }

  async function handleUpdateGroupSetting(patch: {
    name?: string;
    description?: string;
    requireAdminApproval?: boolean;
    adminOnlyMessaging?: boolean;
    allowMembersToAdd?: boolean;
    allowMembersToEdit?: boolean;
    isSearchable?: boolean;
  }) {
    if (!selectedGroup) return;
    setGroupActionBusy(true);
    setBannerError('');
    try {
      const res = await fetch(`/api/social/groups/${selectedGroup.id}/settings`, {
        method: 'PATCH',
        headers: authHeaders(),
        body: JSON.stringify(patch)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Settings update failed');
      setEditingGroupMeta(false);
      await loadDirectory();
    } catch (err: unknown) {
      setBannerError(err instanceof Error ? err.message : 'Settings update failed');
    } finally {
      setGroupActionBusy(false);
    }
  }

  async function handleAskAi(e: React.FormEvent) {
    e.preventDefault();
    const prompt = aiPrompt.trim();
    if (!prompt || aiLoading) return;
    const userTurn: AiTurn = {
      id: `u-${Date.now()}`,
      role: 'user',
      text: prompt,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };
    setAiMessages((prev) => [...prev, userTurn]);
    setAiPrompt('');
    setAiLoading(true);
    try {
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ prompt })
      });
      const data = await res.json();
      setAiMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: data.reply || data.response || data.error || 'No response from XongjogAI.',
          time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        }
      ]);
    } catch {
      setAiMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: 'assistant',
          text: 'Unable to reach AI assistant right now.',
          time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        }
      ]);
    } finally {
      setAiLoading(false);
    }
  }

  const startCallWithPeer = (contact: RichContact, callType: 'audio' | 'video') => {
    addCallLog({
      username: contact.username,
      displayName: contact.displayName || contact.username,
      callType,
      direction: 'outgoing'
    });
    setCallMinimized(false);
    setActiveCall({
      peer: {
        id: contact.username,
        username: contact.username,
        displayName: contact.displayName || contact.username,
        avatarData: contact.avatarData
      },
      callType,
      direction: 'outgoing'
    });
  };

  const openConference = (conf: ActiveConferenceState) => {
    setConfMinimized(false);
    setActiveConference(conf);
  };

  const startInstantConference = (callType: 'audio' | 'video') => {
    const code = generateConferenceCode();
    navigator.clipboard?.writeText(code).catch(() => {});
    setInfoToast(`Conference code ${code} copied! Share it so others can enter ${code} and join.`);
    openConference({
      confId: `meet:${code.toLowerCase()}`,
      title: `Conference ${code}`,
      callType
    });
  };

  const joinConferenceByCode = (callType: 'audio' | 'video') => {
    const clean = joinConfCode.trim().toUpperCase();
    const isValidFormat = /^XJG-\d{4}$/.test(clean);

    if (!isValidFormat) {
      setBannerError('Invalid code. Enter a valid 4-digit code like XJG-4821.');
      return;
    }

    const normalizedId = `meet:${clean.toLowerCase()}`;
    const matchedLive = liveConferences.find(
      (conf) =>
        conf.confId.toLowerCase() === normalizedId ||
        conf.title.toUpperCase().includes(clean)
    );

    if (!matchedLive) {
      setBannerError('Invalid code — no active conference found for that code.');
      return;
    }

    openConference({
      confId: matchedLive.confId,
      title: matchedLive.title,
      callType
    });
    setJoinConfCode('');
  };

  const openDirectChat = (contact: RichContact) => {
    stopTypingNow();
    setSelectedRoomId(null);
    setActiveRoomMeta(null);
    setShowRoomAdmin(false);
    setSelectedGroup(null);
    setShowGroupInfo(false);
    setSelectedContact(contact);
    setShowContactInfo(false);
    setChatSearchOpen(false);
    setChatSearchTerm('');
    setContextMenu(null);
    setReplyTo(null);
    setActivePinIndex(0);
    exitSelectionMode();
    setTab('chats');
    setSearchQuery('');
    setSearchResults([]);
    setUnreadByUser((prev) => ({ ...prev, [contact.username]: 0 }));
    if (incomingNotice?.sender === contact.username) {
      setIncomingNotice(null);
    }
    if (!contacts.some((c) => c.username === contact.username)) {
      setContacts((prev) => [contact, ...prev]);
    }
  };

  const openGroupChat = (group: GroupInfo) => {
    stopTypingNow();
    setSelectedRoomId(null);
    setActiveRoomMeta(null);
    setShowRoomAdmin(false);
    setSelectedContact(null);
    setShowContactInfo(false);
    setSelectedGroup(group);
    setShowGroupInfo(false);
    setGroupInfoTab('members');
    setChatSearchOpen(false);
    setChatSearchTerm('');
    setContextMenu(null);
    setReplyTo(null);
    setActivePinIndex(0);
    exitSelectionMode();
    setEditingGroupMeta(false);
    setTab('groups');
  };

  const handleSelectRoom = (room: LiveRoomSummary) => {
    stopTypingNow();
    if (room.isPrivate && !room.hasAccess && !room.isAdmin) {
      setRoomPasskeyError('');
      setRoomPasskeyInput('');
      setShowUnlockPasskey(false);
      setRoomPasskeyPrompt(room);
      return;
    }
    socketRef.current?.emit('room:join', { roomId: room.id });
  };

  const handleSubmitRoomPasskey = (e: React.FormEvent) => {
    e.preventDefault();
    if (!roomPasskeyPrompt || !roomPasskeyInput.trim()) return;
    setRoomPasskeyError('');
    socketRef.current?.emit('room:join', {
      roomId: roomPasskeyPrompt.id,
      passkey: roomPasskeyInput.trim()
    });
  };

  const isGroupAdminOrOwner =
    selectedGroup?.myRole === 'owner' || selectedGroup?.myRole === 'admin';
  const otherAdminCount = (selectedGroup?.memberDetails || []).filter(
    (m) => m.username !== user.username && (m.role === 'owner' || m.role === 'admin')
  ).length;
  const isSoleAdmin = Boolean(isGroupAdminOrOwner && otherAdminCount === 0);
  const canAddMembers = Boolean(
    selectedGroup && (isGroupAdminOrOwner || selectedGroup.allowMembersToAdd !== false)
  );
  const canEditGroupMeta = Boolean(
    selectedGroup && (isGroupAdminOrOwner || selectedGroup.allowMembersToEdit)
  );
  const groupComposerLocked = Boolean(
    selectedGroup && selectedGroup.adminOnlyMessaging && !isGroupAdminOrOwner
  );

  const canDeleteModalForEveryone = useMemo(() => {
    if (!deleteModalPackets || deleteModalPackets.length === 0) return false;
    return deleteModalPackets.every((pid) => {
      const m = messages.find((item) => item.packetId === pid);
      if (!m) return false;
      return m.sender === user.username || Boolean(selectedGroup && isGroupAdminOrOwner);
    });
  }, [deleteModalPackets, messages, user.username, selectedGroup, isGroupAdminOrOwner]);

  const openMessageContextMenu = (e: React.MouseEvent, msg: DecryptedMessage) => {
    e.preventDefault();
    e.stopPropagation();
    const menuWidth = 256;
    const menuHeight = 460;
    const x = Math.min(e.clientX, window.innerWidth - menuWidth - 12);
    const y = Math.min(e.clientY, window.innerHeight - menuHeight - 12);
    setContextMenu({ msg, x: Math.max(12, x), y: Math.max(12, y) });
  };

  const mobileShowingMain = Boolean(
    selectedContact || selectedGroup || selectedRoomId || tab === 'ai'
  );

  const cardSurface = isDark
    ? 'bg-[#151919] border-[#242B2B]'
    : 'bg-white border-[#E7E7E1]';
  const subSurface = isDark
    ? 'bg-[#0E1111] border-[#252C2C]'
    : 'bg-[#FAF9F5] border-[#E7E7E1]';
  const softBoxOutline = isDark
    ? 'bg-[#131717] border-[#262E2E] text-zinc-300 hover:border-[#0B996E]/55 hover:text-white'
    : 'bg-[#FAF9F5] border-[#E4E4DC] text-[#3F434A] hover:border-[#0B996E]/50 hover:text-[#1B1B1B]';
  const activeBoxOutline = isDark
    ? 'bg-[#0B996E]/20 border-[#0B996E]/60 text-white shadow-xs'
    : 'bg-[#DCFCE7] border-[#86EFAC] text-[#065F46] shadow-xs';
  const borderClass = isDark ? 'border-[#242B2B]' : 'border-[#EAEAE4]';
  const textPrimary = isDark ? 'text-zinc-100' : 'text-[#1B1B1B]';
  const textMuted = isDark ? 'text-zinc-400' : 'text-[#64686E]';
  const iconBtn = isDark
    ? 'bg-[#1B2121] border-[#2A3232] text-zinc-300 hover:text-white hover:border-[#0B996E]/60'
    : 'bg-[#F5F5F0] border-[#E5E5DF] text-[#3F434A] hover:text-[#1B1B1B] hover:bg-[#ECECE5]';
  const primaryPillBtn = isDark
    ? 'bg-[#0B996E] hover:bg-[#0EA97A] text-white'
    : 'bg-[#1B1B1B] hover:bg-[#313131] text-white';
  const softAccentPill = isDark
    ? 'bg-[#1D2433] hover:bg-[#273147] text-indigo-300'
    : 'bg-[#EEF2FF] hover:bg-[#E0E7FF] text-[#3730A3]';

  const pinnedMessages = useMemo(
  () =>
    pinnedPacketIds
      .map((id) => messages.find((m) => m.packetId === id))
      .filter((m): m is DecryptedMessage => Boolean(m)),
  [messages, pinnedPacketIds]
);

const safePinIndex =
  pinnedMessages.length > 0 ? activePinIndex % pinnedMessages.length : 0;
const activePinnedMsg = pinnedMessages[safePinIndex] || null;

  const unseenStatusCount = useMemo(() => {
    let localSeen: number[] = [];
    try {
      const raw = localStorage.getItem(`xongjog_seen_statuses_${user.username}`);
      localSeen = raw ? JSON.parse(raw).map(Number) : [];
    } catch {
      localSeen = [];
    }
    return statuses.filter((s) => {
      const item = s as StatusItem & { viewed_by_me?: boolean };
      if (item.username === user.username) return false;
      return !item.viewed_by_me && !localSeen.includes(Number(item.id));
    }).length;
  }, [statuses, user.username]);

  return (
    <div
      className={`h-[100dvh] w-full flex gap-0 md:gap-3 p-0 md:p-3 overflow-hidden select-none transition-colors duration-300 ${
        isDark ? 'bg-[#0E1111] text-zinc-100' : 'bg-[#F3F3EE] text-[#1B1B1B]'
      }`}
    >
      {/* MOBILE / RESPONSIVE ERROR POP-UP TOAST */}
      {bannerError && (
        <div className="md:hidden fixed top-3 left-3 right-3 z-50 rounded-2xl bg-red-600 text-white px-4 py-3 shadow-2xl flex items-center justify-between gap-2 text-xs font-semibold">
          <span className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span className="truncate">{bannerError}</span>
          </span>
          <button
            type="button"
            onClick={() => setBannerError('')}
            className="p-1 rounded-full hover:bg-white/15 cursor-pointer shrink-0"
            aria-label="Close alert"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* 1. LEFT SIDEBAR */}
      <aside
        className={`${
          mobileShowingMain ? 'hidden md:flex' : 'flex'
        } w-full md:w-[350px] lg:w-[375px] md:rounded-2xl border-b md:border flex-col overflow-hidden shrink-0 shadow-[0_2px_16px_rgba(27,27,27,0.04)] ${cardSurface}`}
      >
        <div
          className={`h-16 px-3.5 border-b flex items-center justify-between gap-2 shrink-0 ${borderClass}`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <XongjogLogo />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-bold text-base tracking-tight text-[#0B996E] truncate">
                  Xongjog
                </span>
                <span
                  className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full shrink-0 ${
                    isDark ? 'bg-[#1F2727] text-emerald-300' : 'bg-[#EFECE1] text-[#524B38]'
                  }`}
                >
                  সংযোগ
                </span>
              </div>
              <div className={`text-[10px] font-mono truncate ${textMuted}`}>
                @{user.username} • E2EE
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={async () => {
                const opening = tab !== 'notifications';
                setTab(opening ? 'notifications' : 'chats');
                if (opening) {
                  await loadNotifications();
                  if (unreadNotifCount > 0) {
                    await fetch('/api/notifications/read-all', {
                      method: 'POST',
                      headers: authHeaders()
                    }).catch(() => {});
                    setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
                  }
                }
              }}
              title="Notifications"
              className={`relative w-8 h-8 rounded-full border flex items-center justify-center transition cursor-pointer ${
                tab === 'notifications'
                  ? 'border-[#0B996E] ring-2 ring-[#0B996E]/25 bg-[#DCFCE7] text-[#065F46]'
                  : iconBtn
              }`}
            >
              <Bell className="w-4 h-4" />
              {unreadNotifCount > 0 && (
                <span
                  aria-label="Unread notifications"
                  className={`absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#0B996E] animate-pulse shadow-[0_0_8px_#0B996E] ring-2 ${
                    isDark ? 'ring-[#151919]' : 'ring-white'
                  }`}
                />
              )}
            </button>

            <button
              type="button"
              onClick={cycleTheme}
              title={`Theme: ${themeMode.toUpperCase()} (click to switch)`}
              className={`w-8 h-8 rounded-full border flex items-center justify-center transition cursor-pointer ${iconBtn}`}
            >
              {themeMode === 'light' ? (
                <Sun className="w-4 h-4 text-amber-500" />
              ) : themeMode === 'dark' ? (
                <Moon className="w-4 h-4 text-emerald-400" />
              ) : (
                <Monitor className="w-4 h-4 text-[#5B5CE6]" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setTab(tab === 'profile' ? 'chats' : 'profile')}
              title="Your Profile"
              className={`w-8 h-8 rounded-full overflow-hidden border transition flex items-center justify-center text-xs font-bold cursor-pointer ${
                tab === 'profile'
                  ? 'border-[#0B996E] ring-2 ring-[#0B996E]/25 bg-[#DCFCE7] text-[#065F46]'
                  : isDark
                  ? 'bg-[#1F2727] border-[#2E3838] text-zinc-100'
                  : 'bg-[#1B1B1B] border-[#1B1B1B] text-white'
              }`}
            >
              {profile.avatarDataUrl ? (
                <img
                  src={profile.avatarDataUrl}
                  alt="Profile"
                  className="w-full h-full object-cover"
                />
              ) : (
                profile.displayName.charAt(0).toUpperCase()
              )}
            </button>

            <button
              type="button"
              onClick={onLogout}
              title="Lock Vault & Sign Out"
              className={`w-8 h-8 rounded-full border hover:bg-red-500/10 hover:border-red-400/50 hover:text-red-500 flex items-center justify-center transition cursor-pointer ${iconBtn}`}
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 6-Tab Switcher */}
        {tab !== 'profile' && tab !== 'notifications' && (
          <div className="px-3 pt-3 pb-2 shrink-0">
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'chats', label: 'Chats', icon: MessageSquare, badge: totalUnread },
                  {
                    id: 'groups',
                    label: 'Groups',
                    icon: Users,
                    badge: groups.reduce((acc, g) => acc + (g.pendingRequests?.length || 0), 0)
                  },
                  { id: 'rooms', label: 'Rooms', icon: Hash, badge: 0 },
                  { id: 'calls', label: 'Calls', icon: PhoneCall, badge: liveConferences.length },
                  { id: 'statuses', label: 'Moments', icon: CircleDot, badge: unseenStatusCount },
                  { id: 'ai', label: 'AI', icon: Sparkles, badge: 0 }
                ] as const
              ).map(({ id, label, icon: Icon, badge }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className={`relative h-9 px-2.5 rounded-xl border flex items-center justify-center gap-1.5 text-xs font-semibold transition cursor-pointer ${
                    tab === id ? activeBoxOutline : softBoxOutline
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{label}</span>
                  {badge > 0 &&
                    (id === 'statuses' ? (
                      <span
                        aria-label="New moment update"
                        className={`absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#0B996E] ring-2 ${
                          isDark ? 'ring-[#151919]' : 'ring-white'
                        }`}
                      />
                    ) : (
                      <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-[#0B996E] text-white text-[9px] font-bold flex items-center justify-center">
                        {badge > 99 ? '99+' : badge}
                      </span>
                    ))}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* NOTIFICATIONS PANEL / PROFILE PANEL / MAIN TABS */}
        {tab === 'notifications' ? (
          <div className="flex-1 flex flex-col overflow-hidden">
            <div className={`px-4 py-3 border-b flex items-center justify-between gap-2 ${borderClass}`}>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setTab('chats')}
                  className={`p-1.5 rounded-full hover:bg-black/5 cursor-pointer ${textMuted}`}
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <span className="text-sm font-semibold flex items-center gap-1.5">
                  <Bell className="w-4 h-4 text-[#0B996E]" /> Notifications
                </span>
              </div>

              {notifications.length > 0 && (
                <button
                  type="button"
                  onClick={async () => {
                    setNotifications([]);
                    await fetch('/api/notifications/clear-all', {
                      method: 'DELETE',
                      headers: authHeaders()
                    }).catch(() => {});
                  }}
                  className="text-[11px] font-semibold text-red-500 hover:underline cursor-pointer"
                >
                  Clear all
                </button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {notifications.length === 0 ? (
                <p className={`text-center py-12 text-xs ${textMuted}`}>
                  No notifications yet.
                </p>
              ) : (
                notifications.map((n) => (
                  <div
                    key={n.id}
                    className={`p-3 rounded-2xl border flex items-start justify-between gap-2.5 ${
                      n.type === 'screenshot_alert'
                        ? 'border-amber-500/40 bg-amber-500/10'
                        : subSurface
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className={`text-xs font-bold flex items-center gap-1.5 ${textPrimary}`}>
                        {n.type === 'screenshot_alert' && (
                          <Camera className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                        )}
                        <span className="truncate">{n.title}</span>
                      </div>
                      <div className={`text-[11px] mt-0.5 ${textMuted}`}>{n.body}</div>
                      <div className={`text-[10px] font-mono mt-1 ${textMuted}`}>
                        {new Date(n.created_at).toLocaleString()}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {n.type === 'missed_call' && (
                        <button
                          type="button"
                          onClick={() => {
                            const found = contacts.find((c) => c.username === n.sender) || {
                              username: n.sender,
                              displayName: n.sender_display,
                              online: false,
                              rsaEncPub: '',
                              rsaSignPub: ''
                            };
                            startCallWithPeer(
                              found as RichContact,
                              n.call_type === 'video' ? 'video' : 'audio'
                            );
                          }}
                          className="px-2.5 py-1 rounded-full bg-[#0B996E] hover:bg-[#087F5B] text-white text-[10px] font-semibold cursor-pointer"
                        >
                          Call
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={async () => {
                          setNotifications((prev) => prev.filter((item) => item.id !== n.id));
                          await fetch(`/api/notifications/${n.id}`, {
                            method: 'DELETE',
                            headers: authHeaders()
                          }).catch(() => {});
                        }}
                        title="Dismiss"
                        className={`p-1 rounded-full hover:bg-red-500/15 hover:text-red-500 cursor-pointer transition ${textMuted}`}
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        ) : tab === 'profile' ? (
          <div className="flex-1 flex flex-col overflow-y-auto">
            <div className={`px-4 py-3 border-b flex items-center gap-3 ${borderClass}`}>
              <button
                type="button"
                onClick={() => setTab('chats')}
                className={`p-1.5 rounded-full hover:bg-black/5 cursor-pointer ${textMuted}`}
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
              <span className="text-sm font-semibold">Profile &amp; Xongjog ID</span>
            </div>

            <div className="py-6 flex flex-col items-center">
              <input
                ref={avatarInputRef}
                type="file"
                accept="image/*"
                onChange={handleAvatarUpload}
                className="hidden"
              />
              <input
                ref={cameraAvatarInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handleAvatarUpload}
                className="hidden"
              />
              <div
                onClick={() => setShowPhotoSourceModal(true)}
                className={`relative group w-28 h-28 rounded-3xl overflow-hidden border-2 border-[#0B996E]/35 flex items-center justify-center cursor-pointer shadow-sm ${
                  isDark ? 'bg-[#1D2626]' : 'bg-[#DCFCE7]'
                }`}
              >
                {profile.avatarDataUrl ? (
                  <img
                    src={profile.avatarDataUrl}
                    alt="Profile"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <span className="text-4xl font-bold text-[#0B996E]">
                    {profile.displayName.charAt(0).toUpperCase()}
                  </span>
                )}
                <div className="absolute inset-0 bg-black/55 opacity-0 group-hover:opacity-100 transition flex flex-col items-center justify-center text-center px-3">
                  <Camera className="w-5 h-5 text-white mb-1" />
                  <span className="text-[10px] uppercase tracking-wider font-semibold text-white">
                    Update
                  </span>
                </div>
              </div>

              <div className="mt-3 flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setShowPhotoSourceModal(true)}
                  className="text-xs font-semibold text-[#5B5CE6] hover:underline cursor-pointer"
                >
                  Upload photo
                </button>
                {profile.avatarDataUrl && (
                  <button
                    type="button"
                    onClick={() => updateProfile({ avatarDataUrl: null })}
                    className="text-xs font-semibold text-red-500 hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Remove
                  </button>
                )}
              </div>
            </div>

            <div className={`px-5 py-4 border-t space-y-1.5 ${borderClass}`}>
              <div className={`text-[11px] uppercase tracking-wider font-semibold ${textMuted}`}>
                Display Name
              </div>
              {editingName ? (
                <div className="flex items-center gap-2 border-b border-[#0B996E] pb-1">
                  <input
                    type="text"
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    maxLength={40}
                    className={`flex-1 bg-transparent text-sm focus:outline-none ${textPrimary}`}
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const clean = nameDraft.trim() || user.username;
                      updateProfile({ displayName: clean });
                      setNameDraft(clean);
                      setEditingName(false);
                      setInfoToast('Display name synced to peers.');
                    }}
                    className="text-[#0B996E] cursor-pointer"
                  >
                    <Check className="w-4 h-4" />
                  </button>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <span className={`text-sm font-semibold ${textPrimary}`}>
                    {profile.displayName}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setNameDraft(profile.displayName);
                      setEditingName(true);
                    }}
                    className={`${textMuted} hover:text-[#0B996E] cursor-pointer`}
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>

            <div className={`px-5 py-4 border-t space-y-1.5 ${borderClass}`}>
              <div className={`text-[11px] uppercase tracking-wider font-semibold ${textMuted}`}>
                Bio / Tagline
              </div>
              {editingAbout ? (
                <div className="flex items-center gap-2 border-b border-[#0B996E] pb-1">
                  <input
                    type="text"
                    value={aboutDraft}
                    onChange={(e) => setAboutDraft(e.target.value)}
                    maxLength={120}
                    className={`flex-1 bg-transparent text-sm focus:outline-none ${textPrimary}`}
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const clean = aboutDraft.trim() || 'Available';
                      updateProfile({ about: clean });
                      setAboutDraft(clean);
                      setEditingAbout(false);
                      setInfoToast('Bio synced in real time.');
                    }}
                    className="text-[#0B996E] cursor-pointer"
                  >
                    <Check className="w-4 h-4" />
                  </button>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <span className={`text-xs ${textMuted}`}>{profile.about}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setAboutDraft(profile.about);
                      setEditingAbout(true);
                    }}
                    className={`${textMuted} hover:text-[#0B996E] cursor-pointer`}
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>

            <div className={`px-5 py-4 border-t space-y-2 ${borderClass}`}>
              <div className="text-[11px] uppercase tracking-wider font-semibold text-[#0B996E] flex items-center gap-1.5">
                <Fingerprint className="w-3.5 h-3.5" /> RSA-2048 Key Fingerprint
              </div>
              <div
                className={`p-3 rounded-xl border font-mono text-[11px] break-all ${subSurface} ${textMuted}`}
              >
                {keys.fingerprint}
              </div>
            </div>
          </div>
        ) : (
          <>
            {tab === 'chats' && (
              <div className={`px-3 pb-3 space-y-2.5 border-b shrink-0 ${borderClass}`}>
                <div className="relative">
                  <Search
                    className={`w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 ${textMuted}`}
                  />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Find Xongjog ID to message..."
                    className={`w-full h-9 pl-9 pr-3 rounded-xl border text-xs focus:outline-none focus:border-[#0B996E] ${subSurface} ${textPrimary}`}
                  />
                </div>

                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      {
                        id: 'unread',
                        label: totalUnread > 0 ? `Unread (${totalUnread})` : 'Unread'
                      },
                      { id: 'online', label: 'Active Now' }
                    ] as const
                  ).map((pill) => (
                    <button
                      key={pill.id}
                      type="button"
                      onClick={() => setChatFilter(pill.id)}
                      className={`h-7 rounded-full text-[11px] font-semibold transition cursor-pointer border ${
                        chatFilter === pill.id
                          ? isDark
                            ? 'bg-[#0B996E]/20 text-emerald-300 border-[#0B996E]/40'
                            : 'bg-[#DCFCE7] text-[#065F46] border-[#B9F2CC]'
                          : `${subSurface} ${textMuted}`
                      }`}
                    >
                      {pill.label}
                    </button>
                  ))}
                </div>

                {searchResults.length > 0 && (
                  <div
                    className={`rounded-2xl border divide-y max-h-48 overflow-y-auto shadow-lg ${cardSurface} ${borderClass}`}
                  >
                    {searchResults.map((u) => (
                      <button
                        key={u.username}
                        type="button"
                        onClick={() => openDirectChat(u)}
                        className={`w-full px-3 py-2.5 text-left flex items-center justify-between text-xs cursor-pointer transition ${
                          isDark ? 'hover:bg-white/5' : 'hover:bg-[#FAF9F5]'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div
                            className={`w-8 h-8 rounded-full overflow-hidden font-bold flex items-center justify-center shrink-0 ${
                              isDark
                                ? 'bg-[#1D2A26] text-emerald-300'
                                : 'bg-[#DCFCE7] text-[#065F46]'
                            }`}
                          >
                            {u.avatarData ? (
                              <img
                                src={u.avatarData}
                                alt=""
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              (u.displayName || u.username).charAt(0).toUpperCase()
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className={`font-semibold truncate ${textPrimary}`}>
                              {u.displayName || u.username}
                            </div>
                            <div className={`text-[11px] font-mono truncate ${textMuted}`}>
                              @{u.username} {u.bio ? `• ${u.bio}` : ''}
                            </div>
                          </div>
                        </div>
                        <span className="text-[11px] text-[#5B5CE6] font-semibold shrink-0">
                          Start →
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                {searchQuery.trim().length >= 2 && searchResults.length === 0 && (
                  <div
                    className={`px-3 py-2 rounded-xl border text-[11px] text-amber-600 ${subSurface}`}
                  >
                    No user found — <span className="font-mono">@{searchQuery.trim()}</span> is
                    unavailable.
                  </div>
                )}
              </div>
            )}

            {tab === 'groups' && (
              <div className={`px-3 pb-3 space-y-2 border-b shrink-0 ${borderClass}`}>
                <div className="relative">
                  <Search
                    className={`w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 ${textMuted}`}
                  />
                  <input
                    type="search"
                    value={groupSearchQuery}
                    onChange={(e) => setGroupSearchQuery(e.target.value)}
                    placeholder="Search your groups or discover public groups..."
                    className={`w-full h-9 pl-9 pr-3 rounded-xl border text-xs focus:outline-none focus:border-[#0B996E] ${subSurface} ${textPrimary}`}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setShowGroupModal(true)}
                  className={`w-full h-9 px-3 rounded-full text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition ${primaryPillBtn}`}
                >
                  <Plus className="w-4 h-4" /> New Encrypted Group
                </button>
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {tab === 'chats' &&
                (filteredContacts.length === 0 ? (
                  <div className={`p-8 text-center text-xs ${textMuted}`}>
                    {contacts.length === 0
                      ? 'Search for a Xongjog ID above to start an encrypted conversation.'
                      : 'No conversations match this filter.'}
                  </div>
                ) : (
                  filteredContacts.map((c) => {
                    const active = selectedContact?.username === c.username;
                    const unread = unreadByUser[c.username] || 0;
                    const isTyping = typingPeer === c.username;
                    const preview = lastMessageByPeer[c.username];
                    return (
                      <button
                        key={c.username}
                        type="button"
                        onClick={() => openDirectChat(c)}
                        className={`relative w-full p-2.5 rounded-xl flex items-center gap-3 text-left transition cursor-pointer ${
                          active
                            ? isDark
                              ? 'bg-[#0B996E]/20'
                              : 'bg-[#DCFCE7]/85'
                            : isDark
                            ? 'hover:bg-white/5'
                            : 'hover:bg-[#F5F5F0]'
                        }`}
                      >
                        {active && (
                          <span className="absolute left-0 top-2.5 bottom-2.5 w-1 rounded-r-full bg-[#0B996E]" />
                        )}
                        <div className="relative w-10 h-10 shrink-0">
                          <div
                            className={`w-10 h-10 rounded-full overflow-hidden flex items-center justify-center font-bold text-sm ${
                              active
                                ? 'bg-[#0B996E] text-white'
                                : isDark
                                ? 'bg-[#1F2626] text-zinc-200'
                                : 'bg-[#EFECE1] text-[#3B382D]'
                            }`}
                          >
                            {c.avatarData ? (
                              <img
                                src={c.avatarData}
                                alt=""
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              (c.displayName || c.username).charAt(0).toUpperCase()
                            )}
                          </div>
                          <span
                            className={`absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full border-2 ${
                              isDark ? 'border-[#151919]' : 'border-white'
                            } ${c.online ? 'bg-[#0B996E]' : 'bg-zinc-400'}`}
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className={`font-semibold text-sm truncate ${textPrimary}`}>
                              {c.displayName || c.username}
                            </span>
                            {unread > 0 && (
                              <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-[#0B996E] text-white text-[10px] font-bold flex items-center justify-center shrink-0">
                                {unread}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] truncate mt-0.5">
                            {isTyping ? (
                              <span className="text-[#0B996E] font-semibold">typing...</span>
                            ) : preview ? (
                              <span className={textMuted}>{preview}</span>
                            ) : !c.online ? (
                              <span className={textMuted}>Offline</span>
                            ) : (
                              <span className={textMuted}>New chat</span>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })
                ))}

              {tab === 'groups' && (
                <div className="space-y-3 p-1">
                  {filteredMyGroups.length === 0 && discoverGroups.length === 0 ? (
                    <p className={`p-6 text-center text-xs ${textMuted}`}>
                      {groupSearchQuery
                        ? 'No matching groups found.'
                        : 'No groups yet. Create one above or search for a group to join.'}
                    </p>
                  ) : (
                    <>
                      {filteredMyGroups.length > 0 && (
                        <div className="space-y-1.5">
                          <div
                            className={`px-2 text-[10px] uppercase tracking-wider font-semibold ${textMuted}`}
                          >
                            Your Groups
                          </div>
                          {filteredMyGroups.map((g) => {
                            const pendingCount = g.pendingRequests?.length || 0;
                            const active = selectedGroup?.id === g.id;
                            return (
                              <button
                                key={g.id}
                                type="button"
                                onClick={() => openGroupChat(g)}
                                className={`relative w-full p-2.5 rounded-xl text-left cursor-pointer transition flex items-center gap-3 border ${
                                  active
                                    ? isDark
                                      ? 'bg-[#0B996E]/20 border-[#0B996E]/40'
                                      : 'bg-[#DCFCE7]/85 border-[#B9F2CC]'
                                    : `${subSurface} hover:border-[#0B996E]/40`
                                }`}
                              >
                                <div
                                  className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 font-bold text-sm ${
                                    active
                                      ? 'bg-[#0B996E] text-white'
                                      : isDark
                                      ? 'bg-[#1D2433] text-indigo-300'
                                      : 'bg-[#EEF2FF] text-[#3730A3]'
                                  }`}
                                >
                                  {g.name.charAt(0).toUpperCase()}
                                </div>
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className={`font-semibold text-sm truncate ${textPrimary}`}>
                                      {g.name}
                                    </span>
                                     
                                     {(groupVoiceById[g.id]?.count || 0) > 0 && (
                                      <span className="px-2 py-0.5 rounded-full bg-[#0B996E] text-white text-[10px] font-bold animate-pulse shrink-0">
                                       {groupVoiceById[g.id]?.callType === 'video' ? 'Video Live' : 'Voice Live'}
                                       </span>
                                       )}
                                    {pendingCount > 0 && (
                                      <span className="px-2 py-0.5 rounded-full bg-[#EFECE1] text-[#524B38] text-[10px] font-bold shrink-0">
                                        {pendingCount} pending
                                      </span>
                                    )}
                                  </div>
                                  <div
                                    className={`text-[11px] mt-0.5 flex items-center gap-1.5 ${textMuted}`}
                                  >
                                    <span>
                                      {g.memberCount || g.members?.length || 0} /{' '}
                                      {g.maxMembers || 3000}
                                    </span>
                                    <span>•</span>
                                    <span className="capitalize text-[#0B996E] font-semibold">
                                      {g.myRole || 'member'}
                                    </span>
                                  </div>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {discoverGroups.length > 0 && (
                        <div className={`space-y-1.5 pt-2 border-t ${borderClass}`}>
                          <div className="px-2 text-[10px] uppercase tracking-wider font-semibold text-[#5B5CE6] flex items-center gap-1.5">
                            <Globe className="w-3 h-3" /> Global Search Results
                          </div>
                          {discoverGroups.map((dg) => (
                            <div
                              key={dg.id}
                              className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 ${subSurface}`}
                            >
                              <div className="min-w-0">
                                <div className={`font-semibold text-xs truncate ${textPrimary}`}>
                                  {dg.name}
                                </div>
                                <div className={`text-[10px] truncate ${textMuted}`}>
                                  {dg.memberCount} / {dg.maxMembers} members
                                </div>
                              </div>
                              <button
                                type="button"
                                disabled={groupActionBusy || dg.hasRequested}
                                onClick={() => handleRequestJoinGroup(dg)}
                                className={`px-3 py-1.5 rounded-full text-[11px] font-semibold shrink-0 cursor-pointer transition ${
                                  dg.hasRequested
                                    ? 'bg-zinc-200 text-zinc-500 cursor-default'
                                    : primaryPillBtn
                                }`}
                              >
                                {dg.hasRequested ? 'Requested' : 'Join'}
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {tab === 'rooms' && (
                <div className="space-y-2.5 p-1">
                  <div className="relative">
                    <Search
                      className={`w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 ${textMuted}`}
                    />
                    <input
                      type="search"
                      value={roomSearchQuery}
                      onChange={(e) => setRoomSearchQuery(e.target.value)}
                      placeholder="Search public or private room..."
                      className={`w-full h-9 pl-9 pr-3 rounded-xl border text-xs focus:outline-none focus:border-[#0B996E] ${subSurface} ${textPrimary}`}
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowCreateRoom((v) => !v)}
                    className={`w-full h-9 px-3 rounded-full text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition ${primaryPillBtn}`}
                  >
                    <Plus className="w-4 h-4" />
                    {showCreateRoom ? 'Close Room Creator' : 'Create Public / Private Room'}
                  </button>

                  {showCreateRoom && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!newRoomName.trim()) return;
                        socketRef.current?.emit('room:create', {
                          name: newRoomName.trim(),
                          topic: newRoomTopic.trim(),
                          isPrivate: newRoomPrivate,
                          passkey: newRoomPrivate ? newRoomPasskey.trim() : ''
                        });
                      }}
                      className={`p-3 rounded-2xl border space-y-2.5 ${subSurface}`}
                    >
                      <input
                        type="text"
                        required
                        value={newRoomName}
                        onChange={(e) => setNewRoomName(e.target.value)}
                        placeholder="Room name (e.g. dev-squad)"
                        className={`w-full h-9 px-3 rounded-xl border text-xs focus:outline-none focus:border-[#0B996E] ${cardSurface} ${textPrimary}`}
                      />
                      <input
                        type="text"
                        value={newRoomTopic}
                        onChange={(e) => setNewRoomTopic(e.target.value)}
                        placeholder="Short topic (optional)"
                        className={`w-full h-9 px-3 rounded-xl border text-xs focus:outline-none focus:border-[#0B996E] ${cardSurface} ${textPrimary}`}
                      />
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={() => setNewRoomPrivate(false)}
                          className={`py-1.5 rounded-xl border text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer ${
                            !newRoomPrivate
                              ? 'bg-[#DCFCE7] border-[#0B996E] text-[#065F46]'
                              : `${cardSurface} ${textMuted}`
                          }`}
                        >
                          <Globe className="w-3.5 h-3.5" /> Public
                        </button>
                        <button
                          type="button"
                          onClick={() => setNewRoomPrivate(true)}
                          className={`py-1.5 rounded-xl border text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer ${
                            newRoomPrivate
                              ? 'bg-[#EEF2FF] border-[#5B5CE6] text-[#3730A3]'
                              : `${cardSurface} ${textMuted}`
                          }`}
                        >
                          <Lock className="w-3.5 h-3.5" /> Private (Key)
                        </button>
                      </div>
                      {newRoomPrivate && (
                        <div className="relative">
                          <input
                            type={showNewRoomKey ? 'text' : 'password'}
                            required
                            minLength={3}
                            value={newRoomPasskey}
                            onChange={(e) => setNewRoomPasskey(e.target.value)}
                            placeholder="Set Room Passkey (min 3 chars)"
                            className={`w-full h-9 pl-3 pr-9 rounded-xl border text-xs focus:outline-none focus:border-[#5B5CE6] ${cardSurface} ${textPrimary}`}
                          />
                          <button
                            type="button"
                            onClick={() => setShowNewRoomKey((v) => !v)}
                            title={showNewRoomKey ? 'Hide passkey' : 'Show passkey'}
                            className={`absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer ${textMuted} hover:text-[#5B5CE6]`}
                          >
                            {showNewRoomKey ? (
                              <EyeOff className="w-4 h-4" />
                            ) : (
                              <Eye className="w-4 h-4" />
                            )}
                          </button>
                        </div>
                      )}
                      <button
                        type="submit"
                        className={`w-full h-9 rounded-full text-xs font-semibold cursor-pointer ${primaryPillBtn}`}
                      >
                        Create Room
                      </button>
                    </form>
                  )}

                  {roomSearchQuery.trim() && (
                    <div className="space-y-1.5">
                      <div className="px-2 text-[10px] uppercase tracking-wider font-semibold text-[#5B5CE6]">
                        Search Results ({roomSearchResults.length})
                      </div>
                      {roomSearchResults.length === 0 ? (
                        <p className={`px-2 py-3 text-xs ${textMuted}`}>
                          No rooms match &ldquo;{roomSearchQuery}&rdquo;.
                        </p>
                      ) : (
                        roomSearchResults.map((r) => (
                          <button
                            key={r.id}
                            type="button"
                            onClick={() => handleSelectRoom(r)}
                            className={`w-full p-2.5 rounded-xl border text-left flex items-center justify-between gap-2 cursor-pointer transition ${subSurface} hover:border-[#0B996E]`}
                          >
                            <div className="min-w-0">
                              <div
                                className={`font-semibold text-xs truncate flex items-center gap-1.5 ${textPrimary}`}
                              >
                                {r.isPrivate ? (
                                  <Lock className="w-3.5 h-3.5 text-[#5B5CE6] shrink-0" />
                                ) : (
                                  <Hash className="w-3.5 h-3.5 text-[#0B996E] shrink-0" />
                                )}
                                <span className="truncate">{r.name}</span>
                              </div>
                              <div className={`text-[10px] truncate ${textMuted}`}>{r.topic}</div>
                            </div>
                            <span className="px-2.5 py-1 rounded-full bg-[#EEF2FF] text-[#3730A3] text-[10px] font-semibold shrink-0">
                              {r.isPrivate && !r.hasAccess ? 'Unlock' : 'Join'}
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <div
                      className={`px-2 text-[10px] uppercase tracking-wider font-semibold ${textMuted}`}
                    >
                      Live Rooms ({liveRooms.length})
                    </div>
                    {liveRooms.length === 0 ? (
                      <p className={`p-5 text-center text-xs ${textMuted}`}>
                        No public rooms yet. Create one above or search for a private room.
                      </p>
                    ) : (
                      liveRooms.map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          onClick={() => handleSelectRoom(r)}
                          className={`w-full p-2.5 rounded-xl border text-left flex items-center justify-between gap-2 cursor-pointer transition ${
                            selectedRoomId === r.id
                              ? isDark
                                ? 'bg-[#0B996E]/20 border-[#0B996E]/40'
                                : 'bg-[#DCFCE7]/85 border-[#B9F2CC]'
                              : subSurface
                          }`}
                        >
                          <div className="min-w-0">
                            <div
                              className={`font-semibold text-sm truncate flex items-center gap-1.5 ${textPrimary}`}
                            >
                              {r.isPrivate ? (
                                <Lock className="w-3.5 h-3.5 text-[#5B5CE6] shrink-0" />
                              ) : (
                                <Hash className="w-3.5 h-3.5 text-[#0B996E] shrink-0" />
                              )}
                              <span className="truncate">{r.name}</span>
                              {r.locked && (
                                <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-600 font-bold">
                                  Locked
                                </span>
                              )}
                            </div>
                            <div className={`text-[11px] truncate ${textMuted}`}>{r.topic}</div>
                          </div>
                          <div className="flex flex-col items-end gap-1 shrink-0">
                            {r.callCount > 0 && (
                              <span className="px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[10px] font-bold">
                                {r.callCount}/50 live
                              </span>
                            )}
                            {r.isAdmin && (
                              <span className="text-[9px] font-semibold text-[#0B996E]">Admin</span>
                            )}
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}

              {/* TAB 4: DEDICATED CALLS HUB */}
              {tab === 'calls' && (
                <div className="space-y-3 p-1">
                  <div className={`p-3.5 rounded-2xl border space-y-2.5 ${subSurface}`}>
                    <div className="flex items-center justify-between">
                      <span className={`text-xs font-bold flex items-center gap-1.5 ${textPrimary}`}>
                        <Users className="w-4 h-4 text-[#0B996E]" /> Instant Conference (Up to 50)
                      </span>
                      <span className="text-[10px] font-mono text-[#0B996E] font-semibold">
                        WebRTC
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => startInstantConference('audio')}
                        className={`h-9 rounded-full border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${iconBtn}`}
                      >
                        <Phone className="w-3.5 h-3.5 text-[#0B996E]" /> Start Voice
                      </button>
                      <button
                        type="button"
                        onClick={() => startInstantConference('video')}
                        className={`h-9 rounded-full text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${primaryPillBtn}`}
                      >
                        <Video className="w-3.5 h-3.5" /> Start Video
                      </button>
                    </div>
                    <div className="flex items-center gap-1.5 pt-1">
                      <input
                        type="text"
                        value={joinConfCode}
                        onChange={(e) => setJoinConfCode(e.target.value.toUpperCase())}
                        placeholder="Enter code (e.g. XJG-4821)"
                        className={`flex-1 min-w-0 h-8 px-3 rounded-xl border text-xs font-mono focus:outline-none focus:border-[#0B996E] ${cardSurface} ${textPrimary}`}
                      />
                      <button
                        type="button"
                        disabled={!joinConfCode.trim()}
                        onClick={() => joinConferenceByCode('audio')}
                        title="Join Voice Conference"
                        className={`h-8 px-2.5 rounded-xl border cursor-pointer disabled:opacity-40 ${iconBtn}`}
                      >
                        <Phone className="w-3.5 h-3.5 text-[#0B996E]" />
                      </button>
                      <button
                        type="button"
                        disabled={!joinConfCode.trim()}
                        onClick={() => joinConferenceByCode('video')}
                        title="Join Video Conference"
                        className={`h-8 px-2.5 rounded-xl cursor-pointer disabled:opacity-40 ${primaryPillBtn}`}
                      >
                        <Video className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {bannerError && bannerError.toLowerCase().includes('invalid code') && (
                      <p className="text-[11px] font-medium text-red-600 pt-0.5">
                        {bannerError}
                      </p>
                    )}
                  </div>

                  {liveConferences.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="px-2 text-[10px] uppercase tracking-wider font-semibold text-[#0B996E]">
                        Live Conferences ({liveConferences.length})
                      </div>
                      {liveConferences.map((conf) => (
                        <div
                          key={conf.confId}
                          className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 ${subSurface}`}
                        >
                          <div className="min-w-0">
                            <div className={`font-semibold text-xs truncate ${textPrimary}`}>
                              {conf.title}
                            </div>
                            <div className={`text-[10px] truncate ${textMuted}`}>
                              {conf.count}/{conf.max || 50} live • {conf.participants.join(', ')}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              openConference({
                                confId: conf.confId,
                                title: conf.title,
                                callType: conf.callType
                              })
                            }
                            className="px-3 py-1.5 rounded-full bg-[#0B996E] hover:bg-[#087F5B] text-white text-[11px] font-semibold cursor-pointer shrink-0"
                          >
                            Join
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* RECENT CALLS HISTORY */}
                  <div className="space-y-1.5">
                    <div className="px-2 flex items-center justify-between">
                      <span
                        className={`text-[10px] uppercase tracking-wider font-semibold ${textMuted}`}
                      >
                        Recent Calls ({callLogs.length})
                      </span>
                      {callLogs.length > 0 && (
                        <button
                          type="button"
                          onClick={clearAllCallLogs}
                          className="text-[10px] font-semibold text-red-500 hover:underline cursor-pointer"
                        >
                          Clear all
                        </button>
                      )}
                    </div>

                    {callLogs.length === 0 ? (
                      <p className={`px-3 py-4 text-center text-xs ${textMuted}`}>
                        No recent calls yet.
                      </p>
                    ) : (
                      callLogs.map((log) => {
                        const isMissed = log.direction === 'missed';
                        const contactMatch = contacts.find((c) => c.username === log.username);
                        return (
                          <div
                            key={log.id}
                            className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 ${subSurface}`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <div
                                className={`w-9 h-9 rounded-full overflow-hidden flex items-center justify-center font-bold text-xs shrink-0 ${
                                  isDark
                                    ? 'bg-[#1F2626] text-zinc-200'
                                    : 'bg-[#EFECE1] text-[#3B382D]'
                                }`}
                              >
                                {contactMatch?.avatarData ? (
                                  <img
                                    src={contactMatch.avatarData}
                                    alt=""
                                    className="w-full h-full object-cover"
                                  />
                                ) : (
                                  (log.displayName || log.username).charAt(0).toUpperCase()
                                )}
                              </div>
                              <div className="min-w-0">
                                <div
                                  className={`font-semibold text-xs truncate ${
                                    isMissed ? 'text-red-500' : textPrimary
                                  }`}
                                >
                                  {log.displayName || log.username}
                                </div>
                                <div
                                  className={`text-[10px] flex items-center gap-1 mt-0.5 ${textMuted}`}
                                >
                                  {log.direction === 'missed' ? (
                                    <PhoneMissed className="w-3 h-3 text-red-500 shrink-0" />
                                  ) : log.direction === 'incoming' ? (
                                    <PhoneIncoming className="w-3 h-3 text-[#0B996E] shrink-0" />
                                  ) : (
                                    <PhoneOutgoing className="w-3 h-3 text-[#0B996E] shrink-0" />
                                  )}
                                  <span className="truncate">
                                    {new Date(log.timestamp).toLocaleString([], {
                                      day: 'numeric',
                                      month: 'short',
                                      hour: '2-digit',
                                      minute: '2-digit'
                                    })}
                                  </span>
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  const target = contactMatch || {
                                    username: log.username,
                                    displayName: log.displayName,
                                    online: false,
                                    rsaEncPub: '',
                                    rsaSignPub: ''
                                  };
                                  startCallWithPeer(target as RichContact, log.callType);
                                }}
                                title={`Call back (${log.callType})`}
                                className={`w-8 h-8 rounded-full border flex items-center justify-center cursor-pointer ${iconBtn}`}
                              >
                                {log.callType === 'video' ? (
                                  <Video className="w-3.5 h-3.5 text-[#0B996E]" />
                                ) : (
                                  <Phone className="w-3.5 h-3.5 text-[#0B996E]" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => deleteCallLog(log.id)}
                                title="Delete call log"
                                className={`w-7 h-7 rounded-full hover:bg-red-500/15 hover:text-red-500 flex items-center justify-center cursor-pointer ${textMuted}`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <div
                      className={`px-2 text-[10px] uppercase tracking-wider font-semibold ${textMuted}`}
                    >
                      Quick 1-on-1 Call ({contacts.length})
                    </div>
                    {contacts.length === 0 ? (
                      <p className={`p-5 text-center text-xs ${textMuted}`}>
                        Add contacts in the Chats tab to call them directly from here.
                      </p>
                    ) : (
                      contacts.map((c) => (
                        <div
                          key={c.username}
                          className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 ${subSurface}`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="relative w-9 h-9 shrink-0">
                              <div
                                className={`w-9 h-9 rounded-full overflow-hidden flex items-center justify-center font-bold text-xs ${
                                  isDark
                                    ? 'bg-[#1F2626] text-zinc-200'
                                    : 'bg-[#EFECE1] text-[#3B382D]'
                                }`}
                              >
                                {c.avatarData ? (
                                  <img
                                    src={c.avatarData}
                                    alt=""
                                    className="w-full h-full object-cover"
                                  />
                                ) : (
                                  (c.displayName || c.username).charAt(0).toUpperCase()
                                )}
                              </div>
                              <span
                                className={`absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full border-2 ${
                                  isDark ? 'border-[#0E1111]' : 'border-[#FAF9F5]'
                                } ${c.online ? 'bg-[#0B996E]' : 'bg-zinc-400'}`}
                              />
                            </div>
                            <div className="min-w-0">
                              <div className={`font-semibold text-xs truncate ${textPrimary}`}>
                                {c.displayName || c.username}
                              </div>
                              <div className={`text-[10px] font-mono truncate ${textMuted}`}>
                                @{c.username} • {c.online ? 'Online' : 'Offline'}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => startCallWithPeer(c, 'audio')}
                              title={`Voice call ${c.displayName || c.username}`}
                              className={`w-8 h-8 rounded-full border flex items-center justify-center cursor-pointer ${iconBtn}`}
                            >
                              <Phone className="w-3.5 h-3.5 text-[#0B996E]" />
                            </button>
                            <button
                              type="button"
                              onClick={() => startCallWithPeer(c, 'video')}
                              title={`Video call ${c.displayName || c.username}`}
                              className={`w-8 h-8 rounded-full flex items-center justify-center cursor-pointer ${primaryPillBtn}`}
                            >
                              <Video className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}

              {tab === 'statuses' && (
                <StatusSection
                  statuses={statuses}
                  contacts={contacts}
                  currentUsername={user.username}
                  authHeaders={authHeaders}
                  onRefresh={loadStatusesOnly}
                  onScreenshotDetected={(ownerUsername) => {
                    socketRef.current?.emit('screenshot_alert', {
                      chatType: 'direct',
                      target: ownerUsername.toLowerCase(),
                      action: 'attempted to screenshot your protected story'
                    });
                  }}
                />
              )}

              {tab === 'ai' && (
                <div
                  className={`p-4 rounded-2xl border text-xs space-y-2.5 ${subSurface} ${textMuted}`}
                >
                  <div className="flex items-center justify-between">
                    <span className={`font-semibold flex items-center gap-2 text-sm ${textPrimary}`}>
                      <Sparkles className="w-4 h-4 text-[#5B5CE6]" /> @XongjogAI
                    </span>
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#EFECE1] text-[#524B38]">
                      Live
                    </span>
                  </div>
                  <p className="leading-relaxed">
                    Your built-in assistant for coding, cryptography concepts, and instant
                    translation. Private chats remain strictly end-to-end encrypted.
                  </p>
                </div>
              )}
            </div>
          </>
        )}
      </aside>

      {/* 2. RIGHT MAIN WORKSPACE CARD */}
      <main
        className={`${
          mobileShowingMain ? 'flex' : 'hidden md:flex'
        } flex-1 md:rounded-2xl border-0 md:border flex-col min-w-0 overflow-hidden shadow-[0_2px_16px_rgba(27,27,27,0.04)] ${cardSurface}`}
      >
        {incomingNotice && (
          <div className="px-4 py-2.5 bg-[#EEF2FF] border-b border-[#DCE3FB] text-[#1E1B4B] text-xs flex items-center justify-between gap-3">
            <span className="flex items-center gap-2 truncate font-medium">
              <Lock className="w-4 h-4 text-[#5B5CE6] shrink-0" /> {incomingNotice.text}
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  const found = contacts.find((c) => c.username === incomingNotice.sender);
                  if (found) openDirectChat(found);
                  setIncomingNotice(null);
                }}
                className="px-3 py-1 rounded-full bg-[#1B1B1B] hover:bg-[#333] text-white font-semibold cursor-pointer"
              >
                Open
              </button>
              <button
                type="button"
                onClick={() => setIncomingNotice(null)}
                className="text-[#4F46E5] hover:opacity-75 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        <P2PFileTransfer
          socket={socketRef.current}
          outgoingFile={outgoingP2P}
          onClearOutgoing={() => setOutgoingP2P(null)}
          onNotify={(m) => setInfoToast(m)}
        />

        {infoToast && (
          <div className="px-4 py-2.5 bg-[#ECFDF5] border-b border-[#A7F3D0] text-[#065F46] text-xs font-medium flex items-center justify-between">
            <span>{infoToast}</span>
            <button
              type="button"
              onClick={() => setInfoToast('')}
              className="hover:opacity-75 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {bannerError && (
          <div className="px-4 py-2.5 bg-red-50 border-b border-red-200 text-red-800 text-xs font-medium flex items-center justify-between">
            <span className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-red-500" /> {bannerError}
            </span>
            <button
              type="button"
              onClick={() => setBannerError('')}
              className="hover:opacity-75 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {tab === 'ai' ? (
          <>
            <header
              className={`h-16 px-4 sm:px-6 border-b flex items-center gap-3 shrink-0 ${borderClass}`}
            >
              <button
                type="button"
                onClick={() => setTab('chats')}
                className={`md:hidden w-9 h-9 rounded-full border flex items-center justify-center cursor-pointer ${iconBtn}`}
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
              <div className="w-9 h-9 rounded-full bg-[#EEF2FF] border border-[#DCE3FB] flex items-center justify-center shrink-0">
                <Sparkles className="w-4 h-4 text-[#5B5CE6]" />
              </div>
              <div>
                <h2 className={`font-bold text-sm ${textPrimary}`}>@XongjogAI Assistant</h2>
                <p className={`text-xs ${textMuted}`}>Coding, Security &amp; Translation Copilot</p>
              </div>
            </header>

            <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-3" style={canvasStyle}>
              {aiMessages.map((m) => (
                <div
                  key={m.id}
                  className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-xl rounded-2xl px-4 py-2.5 text-sm whitespace-pre-wrap shadow-xs ${
                      m.role === 'user'
                        ? 'bg-[#0B996E] text-white rounded-br-sm'
                        : isDark
                        ? 'bg-[#1A2020] border border-[#283030] text-zinc-100 rounded-bl-sm'
                        : 'bg-white border border-[#E7E7E1] text-[#1B1B1B] rounded-bl-sm'
                    }`}
                  >
                    {m.text}
                    <div className="text-[10px] opacity-65 text-right mt-1">{m.time}</div>
                  </div>
                </div>
              ))}
              {aiLoading && (
                <div className={`flex items-center gap-2 text-xs ${textMuted}`}>
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#0B996E]" /> XongjogAI is
                  thinking...
                </div>
              )}
              <div ref={messagesEndRef} />
            </div>

            <form
              onSubmit={handleAskAi}
              className={`p-3 sm:p-4 border-t flex items-center gap-2 ${borderClass}`}
            >
              <input
                type="text"
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                placeholder="Ask @XongjogAI anything..."
                className={`flex-1 min-w-0 h-10 px-4 rounded-full border text-sm focus:outline-none focus:border-[#0B996E] ${subSurface} ${textPrimary}`}
              />
              <button
                type="submit"
                disabled={aiLoading}
                className={`h-10 px-4 sm:px-5 rounded-full text-sm font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition shrink-0 ${primaryPillBtn}`}
              >
                <Send className="w-4 h-4" /> <span className="hidden sm:inline">Send</span>
              </button>
            </form>
          </>
        ) : selectedRoomId ? (
          <div className="relative flex-1 flex min-h-0">
            <div className="flex-1 flex flex-col min-w-0">
              <header
                className={`h-16 px-3 sm:px-6 border-b flex items-center justify-between gap-2 shrink-0 ${borderClass}`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedRoomId(null);
                      setActiveRoomMeta(null);
                      setShowRoomAdmin(false);
                    }}
                    className={`md:hidden w-9 h-9 rounded-full border flex items-center justify-center cursor-pointer shrink-0 ${iconBtn}`}
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                  <div className="min-w-0">
                    <h2
                      className={`font-bold text-sm sm:text-base flex items-center gap-1.5 truncate ${textPrimary}`}
                    >
                      {activeRoomMeta?.isPrivate ? (
                        <Lock className="w-4 h-4 text-[#5B5CE6] shrink-0" />
                      ) : (
                        <Hash className="w-4 h-4 text-[#0B996E] shrink-0" />
                      )}
                      <span className="truncate">{selectedRoomId}</span>
                      {activeRoomMeta?.locked && (
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-600 font-semibold">
                          Locked
                        </span>
                      )}
                    </h2>
                    <p className={`text-[11px] truncate ${textMuted}`}>
                      {activeRoomMeta?.isPrivate ? 'Private Passkey Room' : 'Public Live Room'} •{' '}
                      {activeRoomMeta?.memberCount || 1} members • Voice &amp; Video (up to 50)
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      openConference({
                        confId: `room:${selectedRoomId}`,
                        title: `#${selectedRoomId} Voice Lounge`,
                        callType: 'audio'
                      })
                    }
                    className={`h-9 px-3 rounded-full border text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${iconBtn}`}
                  >
                    <Phone className="w-3.5 h-3.5 text-[#0B996E]" />
                    <span className="hidden sm:inline">Voice</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      openConference({
                        confId: `room:${selectedRoomId}`,
                        title: `#${selectedRoomId} Video Lounge`,
                        callType: 'video'
                      })
                    }
                    className={`h-9 px-3 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${primaryPillBtn}`}
                  >
                    <Video className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Video</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      openReportModal({
                        targetType: 'room',
                        targetId: selectedRoomId,
                        targetLabel: `#${selectedRoomId}`
                      })
                    }
                    title="Report Room"
                    className={`w-9 h-9 rounded-full border flex items-center justify-center cursor-pointer text-red-500 hover:bg-red-500/10 ${iconBtn}`}
                  >
                    <Flag className="w-3.5 h-3.5" />
                  </button>
                  {activeRoomMeta?.isAdmin && (
                    <button
                      type="button"
                      onClick={() => setShowRoomAdmin((v) => !v)}
                      title="Room Admin Controls"
                      className={`h-9 px-3 rounded-full border text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                        showRoomAdmin
                          ? 'bg-[#DCFCE7] border-[#0B996E] text-[#065F46]'
                          : iconBtn
                      }`}
                    >
                      <Crown className="w-3.5 h-3.5 text-amber-500" />
                      <span className="hidden sm:inline">Admin</span>
                    </button>
                  )}
                </div>
              </header>

              {activeRoomMeta && activeRoomMeta.callCount > 0 && (
  <div className="px-4 py-2 bg-[#0B996E]/15 border-b border-[#0B996E]/30 flex items-center justify-between gap-3">
    <div className="flex items-center gap-2 min-w-0 text-xs">
      {activeRoomMeta.callType === 'video' ? (
        <Video className="w-4 h-4 text-[#0B996E] animate-pulse shrink-0" />
      ) : (
        <AudioLines className="w-4 h-4 text-[#0B996E] animate-pulse shrink-0" />
      )}
      <span className="font-semibold text-[#0B996E] truncate">
        {activeRoomMeta.callType === 'video' ? 'Video lounge' : 'Voice lounge'} active (
        {activeRoomMeta.callCount} in call)
      </span>
    </div>
    <button
      type="button"
      onClick={() =>
        openConference({
          confId: `room:${selectedRoomId}`,
          title: `#${selectedRoomId} ${
            activeRoomMeta.callType === 'video' ? 'Video' : 'Voice'
          } Lounge`,
          callType: activeRoomMeta.callType === 'video' ? 'video' : 'audio'
        })
      }
      className="px-3.5 py-1 rounded-full bg-[#0B996E] hover:bg-[#087F5B] text-white text-xs font-bold cursor-pointer shrink-0"
    >
      Join
    </button>
  </div>
)}

              <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-2.5" style={canvasStyle}>
                {roomMessages.length === 0 ? (
                  <div className={`text-center py-12 text-xs ${textMuted}`}>
                    Welcome to #{selectedRoomId}! Say hi or join the Voice/Video Lounge above.
                  </div>
                ) : (
                  roomMessages.map((m) => (
                    <div
                      key={m.id}
                      className={`flex ${
                        m.sender === 'system'
                          ? 'justify-center'
                          : m.sender === user.username
                          ? 'justify-end'
                          : 'justify-start'
                      }`}
                    >
                      {m.sender === 'system' ? (
                        <div className="px-3 py-1 rounded-full bg-amber-500/15 text-amber-600 text-[11px] font-semibold">
                          {m.text}
                        </div>
                      ) : (
                        <div
                          className={`max-w-lg rounded-2xl px-4 py-2 text-sm shadow-xs ${
                            m.sender === user.username
                              ? 'bg-[#0B996E] text-white rounded-br-sm'
                              : isDark
                              ? 'bg-[#1A2020] border border-[#283030] text-zinc-100 rounded-bl-sm'
                              : 'bg-white border border-[#E7E7E1] text-[#1B1B1B] rounded-bl-sm'
                          }`}
                        >
                          {m.sender !== user.username && (
                            <div className="text-[11px] font-semibold text-[#0B996E] mb-0.5">
                              {m.displayName}{' '}
                              <span className="font-mono opacity-70">@{m.sender}</span>
                            </div>
                          )}
                          <p className="whitespace-pre-wrap break-words">{m.text}</p>
                        </div>
                      )}
                    </div>
                  ))
                )}
                <div ref={messagesEndRef} />
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!roomDraft.trim()) return;
                  socketRef.current?.emit('room:message', {
                    roomId: selectedRoomId,
                    text: roomDraft.trim(),
                    displayName: profile.displayName || user.username
                  });
                  setRoomDraft('');
                }}
                className={`p-3 sm:p-4 border-t flex items-center gap-2 ${borderClass}`}
              >
                <input
                  type="text"
                  value={roomDraft}
                  onChange={(e) => setRoomDraft(e.target.value)}
                  placeholder={`Message #${selectedRoomId}...`}
                  className={`flex-1 min-w-0 h-10 px-4 rounded-full border text-sm focus:outline-none focus:border-[#0B996E] ${subSurface} ${textPrimary}`}
                />
                <button
                  type="submit"
                  className={`h-10 px-4 sm:px-5 rounded-full text-sm font-semibold flex items-center gap-1.5 cursor-pointer shrink-0 ${primaryPillBtn}`}
                >
                  <Send className="w-4 h-4" /> <span className="hidden sm:inline">Send</span>
                </button>
              </form>
            </div>

            {showRoomAdmin && activeRoomMeta?.isAdmin && (
              <aside
                className={`fixed inset-0 z-30 lg:static lg:w-76 border-l flex flex-col shrink-0 overflow-y-auto ${cardSurface}`}
              >
                <div
                  className={`h-16 px-4 border-b flex items-center justify-between shrink-0 ${borderClass}`}
                >
                  <span className="text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 text-amber-600">
                    <Crown className="w-4 h-4" /> Room Admin
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowRoomAdmin(false)}
                    className={`p-1.5 rounded-full cursor-pointer ${textMuted}`}
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className={`p-4 border-b space-y-2.5 ${borderClass}`}>
                  <div className={`text-[11px] uppercase font-semibold ${textMuted}`}>
                    Room Access Controls
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      socketRef.current?.emit('room:toggle_lock', {
                        roomId: activeRoomMeta.id,
                        locked: !activeRoomMeta.locked
                      })
                    }
                    className={`w-full py-2 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
                      activeRoomMeta.locked
                        ? 'bg-amber-500/15 border-amber-400 text-amber-600'
                        : `${subSurface} ${textPrimary}`
                    }`}
                  >
                    {activeRoomMeta.locked ? (
                      <>
                        <Unlock className="w-3.5 h-3.5" /> Unlock Room (Allow New Joins)
                      </>
                    ) : (
                      <>
                        <Lock className="w-3.5 h-3.5" /> Lock Room (Block New Joins)
                      </>
                    )}
                  </button>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (adminNewPasskey.trim().length < 3) return;
                      socketRef.current?.emit('room:change_passkey', {
                        roomId: activeRoomMeta.id,
                        isPrivate: true,
                        passkey: adminNewPasskey.trim()
                      });
                      setAdminNewPasskey('');
                      setShowAdminPasskey(false);
                    }}
                    className="space-y-2 pt-1"
                  >
                    <div className="relative">
                      <input
                        type={showAdminPasskey ? 'text' : 'password'}
                        value={adminNewPasskey}
                        onChange={(e) => setAdminNewPasskey(e.target.value)}
                        placeholder="New passkey (min 3 chars)"
                        className={`w-full h-9 pl-3 pr-9 rounded-xl border text-xs focus:outline-none focus:border-[#5B5CE6] ${subSurface} ${textPrimary}`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowAdminPasskey((v) => !v)}
                        title={showAdminPasskey ? 'Hide passkey' : 'Show passkey'}
                        className={`absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer ${textMuted} hover:text-[#5B5CE6]`}
                      >
                        {showAdminPasskey ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="submit"
                        disabled={adminNewPasskey.trim().length < 3}
                        className={`py-1.5 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-40 ${primaryPillBtn}`}
                      >
                        Set Private Key
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          socketRef.current?.emit('room:change_passkey', {
                            roomId: activeRoomMeta.id,
                            isPrivate: false,
                            passkey: ''
                          })
                        }
                        className={`py-1.5 rounded-full border text-[11px] font-semibold cursor-pointer ${subSurface} ${textPrimary}`}
                      >
                        Make Public
                      </button>
                    </div>
                  </form>
                </div>

                <div className={`p-4 border-b space-y-2 ${borderClass}`}>
                  <div className={`text-[11px] uppercase font-semibold ${textMuted}`}>
                    Members ({activeRoomMeta.members.length})
                  </div>
                  <div className="space-y-1.5">
                    {activeRoomMeta.members.map((member) => {
                      const isSelf = member === user.username;
                      const isOwner = member === activeRoomMeta.createdBy;
                      return (
                        <div
                          key={member}
                          className={`p-2 rounded-xl border flex items-center justify-between text-xs ${subSurface}`}
                        >
                          <span className={`font-mono truncate ${textPrimary}`}>
                            @{member} {isSelf && '(You)'} {isOwner && '👑'}
                          </span>
                          {!isSelf && !isOwner && (
                            <button
                              type="button"
                              onClick={() =>
                                socketRef.current?.emit('room:kick', {
                                  roomId: activeRoomMeta.id,
                                  targetUsername: member
                                })
                              }
                              className="px-2.5 py-1 rounded-full bg-red-500/15 hover:bg-red-600 text-red-600 hover:text-white text-[10px] font-bold cursor-pointer transition"
                            >
                              Kick
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="p-4">
                  <button
                    type="button"
                    onClick={() => {
                      if (window.confirm(`Delete room #${activeRoomMeta.name} for everyone?`)) {
                        socketRef.current?.emit('room:delete', { roomId: activeRoomMeta.id });
                      }
                    }}
                    className="w-full py-2.5 rounded-full bg-red-600 hover:bg-red-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Delete Room
                  </button>
                </div>
              </aside>
            )}
          </div>
        ) : selectedContact || selectedGroup ? (
          <div className="relative flex-1 flex min-h-0">
            <div className="flex-1 flex flex-col min-w-0">
              <header
                className={`h-16 px-3 sm:px-5 border-b flex items-center justify-between gap-2 shrink-0 ${borderClass}`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <button
                    type="button"
                    onClick={() => {
                      stopTypingNow();
                      setSelectedContact(null);
                      setSelectedGroup(null);
                      setShowContactInfo(false);
                      setShowGroupInfo(false);
                      exitSelectionMode();
                    }}
                    title="Back to chats"
                    className={`md:hidden w-9 h-9 rounded-full border flex items-center justify-center cursor-pointer shrink-0 ${iconBtn}`}
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>

                  <div
                    onClick={() => {
                      if (selectedContact) setShowContactInfo((v) => !v);
                      if (selectedGroup) setShowGroupInfo((v) => !v);
                    }}
                    className="flex items-center gap-3 min-w-0 cursor-pointer"
                  >
                    <div
                      className={`w-9 h-9 rounded-full overflow-hidden flex items-center justify-center font-bold text-sm shrink-0 ${
                        isDark ? 'bg-[#1D2A26] text-emerald-300' : 'bg-[#DCFCE7] text-[#065F46]'
                      }`}
                    >
                      {selectedContact?.avatarData ? (
                        <img
                          src={selectedContact.avatarData}
                          alt=""
                          className="w-full h-full object-cover"
                        />
                      ) : selectedContact ? (
                        (selectedContact.displayName || selectedContact.username)
                          .charAt(0)
                          .toUpperCase()
                      ) : (
                        selectedGroup?.name.charAt(0).toUpperCase()
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h2 className={`font-bold text-sm sm:text-base truncate ${textPrimary}`}>
                          {selectedContact
                            ? selectedContact.displayName || selectedContact.username
                            : selectedGroup?.name}
                        </h2>
                        <span
                          className={`hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                            isDark
                              ? 'bg-[#0B996E]/20 text-emerald-300'
                              : 'bg-[#DCFCE7] text-[#065F46]'
                          }`}
                        >
                          <ShieldCheck className="w-3 h-3" /> E2EE
                        </span>
                      </div>
                      <div className={`text-[11px] truncate mt-0.5 ${textMuted}`}>
                        {selectedContact ? (
                          typingPeer === selectedContact.username ? (
                            <span className="text-[#0B996E] font-semibold">typing...</span>
                          ) : selectedContact.online ? (
                            <span className="text-[#0B996E] font-medium">
                              Online
                              {selectedContact.bio
                                ? ` • ${selectedContact.bio}`
                                : ' • RSA-2048 Verified'}
                            </span>
                          ) : (
                            selectedContact.bio || `@${selectedContact.username} • Offline E2EE`
                          )
                        ) : (
                          <span>
                            {selectedGroup?.memberCount || selectedGroup?.members?.length || 0} /{' '}
                            {selectedGroup?.maxMembers || 3000} members
                            {selectedGroup?.requireAdminApproval ? ' • Approval ON' : ''}
                            {selectedGroup?.adminOnlyMessaging ? ' • Admins Only' : ''}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setChatSearchOpen((v) => !v);
                      setChatSearchTerm('');
                    }}
                    title="Search messages in this chat"
                    className={`w-9 h-9 rounded-full border flex items-center justify-center transition cursor-pointer ${
                      chatSearchOpen ? 'bg-[#DCFCE7] border-[#B9F2CC] text-[#065F46]' : iconBtn
                    }`}
                  >
                    <Search className="w-4 h-4" />
                  </button>

                  {selectedContact ? (
                    <>
                      <button
                        type="button"
                        onClick={() => startCallWithPeer(selectedContact, 'audio')}
                        title="Encrypted Voice Call"
                        className={`w-9 h-9 rounded-full border flex items-center justify-center cursor-pointer ${iconBtn}`}
                      >
                        <Phone className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => startCallWithPeer(selectedContact, 'video')}
                        title="Encrypted Video Call"
                        className={`h-9 px-3 sm:px-3.5 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition ${primaryPillBtn}`}
                      >
                        <Video className="w-4 h-4" />
                        <span className="hidden lg:inline">Video Call</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowContactInfo((v) => !v)}
                        title="Session Security & Peer Info"
                        className={`w-9 h-9 rounded-full border flex items-center justify-center transition cursor-pointer ${
                          showContactInfo ? 'bg-[#DCFCE7] border-[#B9F2CC] text-[#065F46]' : iconBtn
                        }`}
                      >
                        <Info className="w-4 h-4" />
                      </button>
                    </>
                  ) : (
                    selectedGroup && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            openConference({
                              confId: `group-audio:${selectedGroup.id}`,
                              title: `${selectedGroup.name} — Voice Chat`,
                              callType: 'audio',
                              unlimited: true
                            })
                          }
                          title="Start or Join Unlimited Group Voice Chat"
                          className="h-9 px-3 rounded-full bg-[#DCFCE7] hover:bg-[#0B996E] text-[#065F46] hover:text-white border border-[#B9F2CC] text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition"
                        >
                          <AudioLines className="w-4 h-4" />
                          <span className="hidden sm:inline">
                            {groupVoiceState &&
                            groupVoiceState.groupId === selectedGroup.id &&
                            groupVoiceState.count > 0
                              ? `Join Voice (${groupVoiceState.count})`
                              : 'Voice Chat'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            openConference({
                              confId: `group-video:${selectedGroup.id}`,
                              title: `${selectedGroup.name} — Video`,
                              callType: 'video'
                            })
                          }
                          title="Group Video Conference (up to 50)"
                          className={`h-9 px-3 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${primaryPillBtn}`}
                        >
                          <Video className="w-4 h-4" />
                          <span className="hidden lg:inline">Meet (50)</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowGroupInfo((v) => !v)}
                          className={`h-9 px-3 rounded-full border text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
                            showGroupInfo
                              ? 'bg-[#DCFCE7] border-[#B9F2CC] text-[#065F46]'
                              : iconBtn
                          }`}
                        >
                          <Users className="w-4 h-4" />
                          <span className="hidden sm:inline">Group Info</span>
                          {(selectedGroup.pendingRequests?.length || 0) > 0 && (
                            <span className="px-1.5 py-0.5 rounded-full bg-[#5B5CE6] text-white text-[10px] font-bold">
                              {selectedGroup.pendingRequests?.length}
                            </span>
                          )}
                        </button>
                      </>
                    )
                  )}
                </div>
              </header>

             {activePinnedMsg && (
             <div
              onClick={() => {
              scrollToMessage(activePinnedMsg.packetId);
               if (pinnedMessages.length > 1) {
               setActivePinIndex((prev) => (prev + 1) % pinnedMessages.length);
              }
              }}
              className={`px-4 py-2 border-b flex items-center justify-between gap-2 text-xs cursor-pointer hover:opacity-90 transition ${subSurface} ${borderClass}`}
              >
           <div className="flex items-center gap-2 min-w-0">
             <Pin className="w-3.5 h-3.5 text-[#0B996E] shrink-0" />
              <span className="font-semibold text-[#0B996E] shrink-0">
              Pinned{pinnedMessages.length > 1 ? ` (${safePinIndex + 1}/${pinnedMessages.length})` : ''}:
             </span>
               <span className="truncate">
                {formatMessagePreview(activePinnedMsg)}
             </span>
             </div>
           <button
        type="button"
        onClick={(e) => {
        e.stopPropagation();
        togglePinMessage(activePinnedMsg.packetId);
        }}
      className="text-[11px] opacity-70 hover:opacity-100 cursor-pointer shrink-0"
       >
        Unpin
      </button>
     </div>
    )}

              {selectedGroup &&
                groupVoiceState &&
                groupVoiceState.groupId === selectedGroup.id &&
                groupVoiceState.count > 0 && (
                  <div className="px-4 py-2 bg-[#0B996E]/15 border-b border-[#0B996E]/30 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2 min-w-0 text-xs">
                      <AudioLines className="w-4 h-4 text-[#0B996E] animate-pulse shrink-0" />
                      <span className="font-semibold text-[#0B996E] truncate">
                       {groupVoiceState.callType === 'video' ? 'Video call' : 'Voice chat'} active (
                       {groupVoiceState.count} in call):{' '}
                       {groupVoiceState.participants.map((p) => p.displayName).join(', ')}
                      </span>
                    </div>
                    <button
                      type="button"
                     onClick={() =>
                         openConference({
                         confId:
                         groupVoiceState.callType === 'video'
                         ? `group-video:${selectedGroup.id}`
                         : `group-audio:${selectedGroup.id}`,
                         title: `${selectedGroup.name} — ${
                         groupVoiceState.callType === 'video' ? 'Video' : 'Voice Chat'
                         }`,
    callType: groupVoiceState.callType === 'video' ? 'video' : 'audio',
    unlimited: true
  })
}
                      className="px-3.5 py-1 rounded-full bg-[#0B996E] hover:bg-[#087F5B] text-white text-xs font-bold cursor-pointer shrink-0"
                    >
                      Join
                    </button>
                  </div>
                )}

              {chatSearchOpen && (
                <div
                  className={`px-4 sm:px-5 py-2.5 border-b flex items-center gap-2 ${subSurface} ${borderClass}`}
                >
                  <Search className={`w-3.5 h-3.5 ${textMuted}`} />
                  <input
                    type="search"
                    value={chatSearchTerm}
                    onChange={(e) => setChatSearchTerm(e.target.value)}
                    placeholder="Filter decrypted messages in this conversation..."
                    className={`flex-1 bg-transparent text-xs focus:outline-none ${textPrimary}`}
                    autoFocus
                  />
                  {chatSearchTerm && (
                    <span className={`text-[11px] font-mono ${textMuted}`}>
                      {displayedMessages.length} matches
                    </span>
                  )}
                </div>
              )}

              <div
                className="flex-1 overflow-y-auto px-3 sm:px-6 md:px-10 py-5 space-y-2.5"
                style={canvasStyle}
              >
                <div className="flex justify-center mb-4">
                  <div
                    className={`px-3.5 py-1.5 rounded-full border text-[11px] font-medium flex items-center gap-1.5 ${
                      isDark
                        ? 'bg-[#151919] border-[#252C2C] text-zinc-400'
                        : 'bg-white border-[#E7E7E1] text-[#64686E] shadow-2xs'
                    }`}
                  >
                    <Lock className="w-3 h-3 text-[#0B996E] shrink-0" />
                    <span>
                      Zero-Knowledge Session • Right-click or tap ⋮ on any message to react, reply,
                      forward, or translate
                    </span>
                  </div>
                </div>

                {displayedMessages.map((msg) => {
                  const isMine = msg.sender === user.username;
                  const isAlert = msg.kind === 'alert' || !msg.verified;
                  const viewOnceMeta = parseViewOnceMetadata(msg);
                  const isDocFile = msg.kind === 'file' && msg.text.startsWith('CW_DOC::');
                  const isImage =
                    !viewOnceMeta &&
                    !isDocFile &&
                    msg.kind === 'file' &&
                    Boolean(msg.fileDataUrl?.startsWith('data:image/'));
                  const isSelected = selectedPacketIds.includes(msg.packetId);
                  const tr = translations[msg.packetId];
                  const envelope = parseQuotedEnvelope(msg.text);
                  const msgReactions = reactionsByPacket[msg.packetId] || {};
                  const reactionEntries = Object.entries(msgReactions);
                  const isStarred = starredPacketIds.includes(msg.packetId);
                  const isPinned = pinnedPacketIds.includes(msg.packetId);

                  return (
                    <div
                      key={msg.packetId || msg.id}
                      id={`msg-${msg.packetId}`}
                      onContextMenu={(e) => openMessageContextMenu(e, msg)}
                      onClick={() => {
                        if (selectionMode) togglePacketSelection(msg.packetId);
                      }}
                      className={`group flex items-center gap-3 px-2 py-1 rounded-xl transition ${
                      selectionMode ? 'cursor-pointer' : ''
                       } ${
                     highlightedPacketId === msg.packetId
                     ? 'ring-2 ring-[#0B996E] bg-[#0B996E]/20'
                    : isSelected
                     ? isDark
                   ? 'bg-[#0B996E]/20'
                   : 'bg-[#DCFCE7]/70'
                   : selectionMode
                    ? 'hover:bg-[#0B996E]/10'
                  : ''
                    }`}
                    >
                      {selectionMode && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            togglePacketSelection(msg.packetId);
                          }}
                          className="shrink-0 cursor-pointer"
                          aria-label="Select message"
                        >
                          {isSelected ? (
                            <CheckSquare className="w-5 h-5 text-[#0B996E]" />
                          ) : (
                            <Square className={`w-5 h-5 ${textMuted}`} />
                          )}
                        </button>
                      )}

                      <div
                        className={`flex-1 flex items-center gap-1.5 ${
                          isMine ? 'justify-end' : 'justify-start'
                        }`}
                      >
                        {!selectionMode && isMine && (
                          <button
                            type="button"
                            onClick={(e) => openMessageContextMenu(e, msg)}
                            title="Message options"
                            className={`opacity-0 group-hover:opacity-100 focus:opacity-100 p-1.5 rounded-full transition cursor-pointer ${textMuted} hover:bg-black/5`}
                          >
                            <MoreVertical className="w-3.5 h-3.5" />
                          </button>
                        )}

                        <div className="relative max-w-[82%] md:max-w-[62%] min-w-0">
                        <div
                           className={`rounded-2xl px-4 py-2.5 text-sm shadow-[0_1px_4px_rgba(27,27,27,0.05)] select-text overflow-hidden ${
                              isAlert
                                ? 'bg-red-50 border border-red-300 text-red-800'
                                : isMine
                                ? 'bg-[#0B996E] text-white rounded-br-sm'
                                : isDark
                                ? 'bg-[#1A2020] border border-[#283030] text-zinc-100 rounded-bl-sm'
                                : 'bg-white border border-[#E7E7E1] text-[#1B1B1B] rounded-bl-sm'
                            }`}
                          >
                            {selectedGroup && !isMine && (
                              <div className="text-[11px] font-mono text-[#0B996E] font-semibold mb-1">
                                @{msg.sender}
                              </div>
                            )}

                            {envelope.forwarded && (
                              <div className="text-[10px] italic opacity-80 flex items-center gap-1 mb-1">
                                <Forward className="w-3 h-3" /> Forwarded
                              </div>
                            )}

                            {envelope.replyTo && (
                              <div
                                className={`mb-1.5 px-2.5 py-1.5 rounded-xl border-l-3 text-xs ${
                                  isMine
                                    ? 'bg-black/15 border-white/80 text-white'
                                    : isDark
                                    ? 'bg-black/30 border-[#0B996E] text-zinc-200'
                                    : 'bg-[#FAF9F5] border-[#0B996E] text-[#1B1B1B]'
                                }`}
                              >
                                <div className="font-semibold text-[10px] opacity-90">
                                  @{envelope.replyTo.sender}
                                </div>
                                <div className="truncate opacity-80">{envelope.replyTo.preview}</div>
                              </div>
                            )}

                            {viewOnceMeta ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (selectionMode) return;
                                  setViewOnceSession({
                                    msg,
                                    meta: viewOnceMeta,
                                    remainingSec: viewOnceMeta.viewDurationSec,
                                    blurred: false
                                  });
                                }}
                                className={`w-full py-2 px-3 rounded-xl flex items-center gap-2.5 text-left cursor-pointer transition ${
                                  isMine
                                    ? 'bg-black/20 hover:bg-black/30 text-white'
                                    : 'bg-[#0B996E]/15 hover:bg-[#0B996E]/25 text-[#0B996E]'
                                }`}
                              >
                                <span className="w-7 h-7 rounded-full border-2 border-dashed border-current flex items-center justify-center text-[11px] font-black shrink-0">
                                  1×
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="font-bold text-xs flex items-center gap-1">
                                    <Flame className="w-3.5 h-3.5" />
                                    {viewOnceMeta.mediaKind === 'video'
                                      ? 'View-Once Video'
                                      : viewOnceMeta.mediaKind === 'audio'
                                      ? 'View-Once Voice / Audio'
                                      : 'View-Once Photo'}
                                  </div>
                                  <div className="text-[10px] opacity-80">
                                    {isMine
                                      ? 'Sent as 1× self-destructing media'
                                      : viewOnceMeta.viewDurationSec > 0
                                      ? `Tap to view (${viewOnceMeta.viewDurationSec}s timer • auto-deletes)`
                                      : 'Tap to open once (auto-deletes after viewing)'}
                                  </div>
                                </div>
                              </button>
                            ) : isImage && msg.fileDataUrl ? (
                              <div className="space-y-1.5">
                                <div className="relative group/img">
                                  <img
                                    src={msg.fileDataUrl}
                                    alt={msg.fileName || 'Encrypted image'}
                                    onClick={(e) => {
                                      if (selectionMode) return;
                                      e.stopPropagation();
                                      openMediaPreview(msg.fileDataUrl, msg.fileName);
                                    }}
                                    className="max-h-72 rounded-xl object-cover cursor-pointer"
                                  />
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      triggerFileDownload(msg.fileDataUrl!, msg.fileName);
                                    }}
                                    title="Download photo"
                                    className="absolute bottom-2 right-2 p-2 rounded-full bg-black/65 hover:bg-black/85 text-white cursor-pointer transition"
                                  >
                                    <Download className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                                {msg.fileName && (
                                  <div className="text-xs opacity-80">{msg.fileName}</div>
                                )}
                              </div>
                            ) : !isDocFile &&
                              msg.kind === 'file' &&
                              msg.fileDataUrl?.startsWith('data:video/') ? (
                              <div className="space-y-1.5">
                                <div
                                  onClick={(e) => {
                                    if (selectionMode) return;
                                    e.stopPropagation();
                                    openMediaPreview(msg.fileDataUrl, msg.fileName);
                                  }}
                                  className="cursor-pointer rounded-xl overflow-hidden bg-black"
                                >
                                  <video
                                    src={msg.fileDataUrl}
                                    className="max-h-72 w-full object-contain pointer-events-none"
                                  />
                                </div>
                                <div className="flex items-center justify-between gap-2 text-xs">
                                  <span className="truncate opacity-80">
                                    {msg.fileName || 'Video'}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openMediaPreview(msg.fileDataUrl, msg.fileName);
                                    }}
                                    className="inline-flex items-center gap-1 underline font-medium cursor-pointer shrink-0"
                                  >
                                    Preview
                                  </button>
                                </div>
                              </div>
                            ) : !isDocFile &&
                              msg.kind === 'file' &&
                              msg.fileDataUrl?.startsWith('data:audio/') ? (
                              <div className="space-y-1">
                                <div className="flex items-center gap-2">
                                  <audio src={msg.fileDataUrl} controls className="max-w-full h-9" />
                                  <button
                                    type="button"
                                    onClick={() =>
                                      triggerFileDownload(
                                        msg.fileDataUrl!,
                                        msg.fileName || 'audio.webm'
                                      )
                                    }
                                    title="Download audio"
                                    className="p-2 rounded-full bg-black/15 hover:bg-black/25 cursor-pointer shrink-0"
                                  >
                                    <Download className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                                <div className="text-[10px] opacity-75">
                                  {msg.fileName || 'Voice Note'}
                                </div>
                              </div>
                            ) : msg.kind === 'file' && msg.fileDataUrl ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  if (selectionMode) return;
                                  e.stopPropagation();
                                  openMediaPreview(msg.fileDataUrl, msg.fileName);
                                }}
                                className={`flex items-start gap-2 py-0.5 underline font-medium cursor-pointer text-left w-full max-w-full min-w-0 overflow-hidden ${
                                  isMine ? 'text-emerald-100' : 'text-[#5B5CE6]'
                                }`}
                              >
                                <FileText className="w-4 h-4 shrink-0 mt-0.5" />
                                <span className="min-w-0 flex-1 break-all whitespace-normal">{msg.fileName || 'View attachment'}</span>
                              </button>
                            ) : envelope.body.startsWith('CW_RICH::') ? (
                              (() => {
                                try {
                                  const rich = JSON.parse(envelope.body.slice(9));
                                  if (rich.type === 'gif') {
                                    return (
                                      <img
                                        src={rich.url}
                                        alt={rich.title || 'GIF'}
                                        className="max-h-56 rounded-xl object-cover"
                                      />
                                    );
                                  }
                                  if (rich.type === 'sticker') {
                                    return (
                                      <img
                                        src={rich.dataUrl}
                                        alt="Sticker"
                                        className="w-32 h-32 object-contain"
                                      />
                                    );
                                  }
                                  if (rich.type === 'emote') {
                                    return (
                                      <div
                                        className={`px-4 py-2.5 rounded-xl bg-gradient-to-r ${rich.bg} text-white font-extrabold text-sm flex items-center gap-2`}
                                      >
                                        <span className="text-2xl">{rich.emoji}</span>
                                        <span>{rich.label}</span>
                                      </div>
                                    );
                                  }
                                  if (rich.type === 'poll') {
                                    return (
                                      <div className="space-y-2 min-w-[200px]">
                                        <div className="font-bold text-sm">📊 {rich.question}</div>
                                        <div className="space-y-1">
                                          {(rich.options as string[]).map((opt, idx) => (
                                            <button
                                              key={idx}
                                              type="button"
                                              onClick={() =>
                                                sendEncryptedContent(
                                                  `Voted "${opt}" on poll: ${rich.question}`,
                                                  'text'
                                                )
                                              }
                                              className="w-full text-left px-3 py-1.5 rounded-lg bg-black/10 hover:bg-black/20 text-xs cursor-pointer transition"
                                            >
                                              - {opt}
                                            </button>
                                          ))}
                                        </div>
                                      </div>
                                    );
                                  }
                                  if (rich.type === 'event') {
                                    return (
                                      <div className="space-y-1 min-w-[200px]">
                                        <div className="font-bold text-sm">📅 {rich.title}</div>
                                        {rich.date && (
                                          <div className="text-xs opacity-85">
                                            {new Date(rich.date).toLocaleString()}
                                          </div>
                                        )}
                                        {rich.location && (
                                          <div className="text-xs opacity-75">
                                            📍 {rich.location}
                                          </div>
                                        )}
                                      </div>
                                    );
                                  }
                                  if (rich.type === 'contact') {
                                    return (
                                      <div className="space-y-1 min-w-[180px]">
                                        <div className="text-[10px] uppercase tracking-wider opacity-70">
                                          Shared Contact
                                        </div>
                                        <div className="font-bold text-sm">{rich.displayName}</div>
                                        <div className="text-xs font-mono opacity-85">
                                          @{rich.username}
                                        </div>
                                      </div>
                                    );
                                  }
                                } catch {
                                  // Fallback
                                }
                                return <p>{envelope.body}</p>;
                              })()
                            ) : (
                              <p className="whitespace-pre-wrap break-words leading-relaxed">
                                {envelope.body}
                              </p>
                            )}

                            {tr && (
                              <div
                                className={`mt-2 pt-2 border-t text-xs space-y-1 ${
                                  isMine
                                    ? 'border-white/25'
                                    : isDark
                                    ? 'border-[#2E3838]'
                                    : 'border-[#EAEAE4]'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2 text-[10px] opacity-85">
                                  <span className="flex items-center gap-1 font-semibold">
                                    <Languages className="w-3 h-3" />
                                    {tr.loading
                                      ? `Translating to ${tr.targetLang}...`
                                      : `${
                                          tr.detectedLang ? `${tr.detectedLang} → ` : ''
                                        }${tr.targetLang} • Private`}
                                  </span>
                                  {!tr.loading && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setTranslations((prev) => {
                                          const next = { ...prev };
                                          delete next[msg.packetId];
                                          return next;
                                        });
                                      }}
                                      className="hover:opacity-100 opacity-70 cursor-pointer"
                                      title="Hide translation"
                                    >
                                      <X className="w-3 h-3" />
                                    </button>
                                  )}
                                </div>
                                {tr.loading ? (
                                  <div className="flex items-center gap-1.5 opacity-80">
                                    <Loader2 className="w-3 h-3 animate-spin" /> Translating...
                                  </div>
                                ) : (
                                  <p className="whitespace-pre-wrap break-words leading-relaxed font-medium">
                                    {tr.text}
                                  </p>
                                )}
                              </div>
                            )}

                            <div className="flex items-center justify-end gap-1.5 mt-1 text-[10px] opacity-80 font-mono">
                              {isPinned && <Pin className="w-2.5 h-2.5" />}
                              {isStarred && <Star className="w-2.5 h-2.5 fill-current" />}
                              <span>
                                {new Date(msg.createdAt).toLocaleTimeString([], {
                                  hour: '2-digit',
                                  minute: '2-digit'
                                })}
                              </span>
                              {isMine && (
                                <CheckCheck
                                  className={`w-3.5 h-3.5 ${
                                    msg.isRead ? 'text-sky-300' : 'text-white/60'
                                  }`}
                                />
                              )}
                            </div>
                          </div>

                          {reactionEntries.length > 0 && (
                            <div
                              className={`flex flex-wrap gap-1 mt-1 ${
                                isMine ? 'justify-end' : 'justify-start'
                              }`}
                            >
                              {Array.from(
                                reactionEntries.reduce((acc, [reactor, em]) => {
                                  const list = acc.get(em) || [];
                                  list.push(reactor);
                                  acc.set(em, list);
                                  return acc;
                                }, new Map<string, string[]>())
                              ).map(([em, reactors]) => (
                                <button
                                  key={em}
                                  type="button"
                                  onClick={() => sendReaction(msg.packetId, em)}
                                  title={reactors.map((r) => `@${r}`).join(', ')}
                                  className={`px-2 py-0.5 rounded-full border text-xs flex items-center gap-1 shadow-2xs cursor-pointer ${
                                    reactors.includes(user.username)
                                      ? 'bg-[#0B996E]/20 border-[#0B996E] text-[#0B996E] font-bold'
                                      : `${cardSurface} ${textPrimary}`
                                  }`}
                                >
                                  <span>{em}</span>
                                  {reactors.length > 1 && (
                                    <span className="text-[10px] font-mono">{reactors.length}</span>
                                  )}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        {!selectionMode && !isMine && (
                          <button
                            type="button"
                            onClick={(e) => openMessageContextMenu(e, msg)}
                            title="Message options"
                            className={`opacity-0 group-hover:opacity-100 focus:opacity-100 p-1.5 rounded-full transition cursor-pointer ${textMuted} hover:bg-black/5`}
                          >
                            <MoreVertical className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
                <div ref={messagesEndRef} />
              </div>

              {selectionMode ? (
                <div
                  className={`h-16 px-5 border-t flex items-center justify-between shrink-0 ${cardSurface} ${borderClass}`}
                >
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={exitSelectionMode}
                      title="Cancel selection"
                      className={`p-2 rounded-full border cursor-pointer ${iconBtn}`}
                    >
                      <X className="w-4 h-4" />
                    </button>
                    <span className={`text-sm font-semibold ${textPrimary}`}>
                      {selectedPacketIds.length} selected
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={selectedPacketIds.length === 0}
                    onClick={() => setDeleteModalPackets([...selectedPacketIds])}
                    title="Delete selected messages"
                    className="p-2.5 rounded-full bg-red-50 hover:bg-red-600 text-red-600 hover:text-white border border-red-200 transition cursor-pointer disabled:opacity-40"
                  >
                    <Trash2 className="w-5 h-5" />
                  </button>
                </div>
              ) : (
                <ChatComposer
                  draft={draft}
                  onDraftChange={(val) => {
                    setDraft(val);
                    if (!selectedContact) return;
                    const peerName = selectedContact.username;

                    if (typingIdleTimerRef.current) {
                      window.clearTimeout(typingIdleTimerRef.current);
                      typingIdleTimerRef.current = null;
                    }

                    if (val.trim().length > 0) {
                      typingTargetRef.current = peerName;
                      socketRef.current?.emit('typing', {
                        to: peerName,
                        isTyping: true
                      });
                      typingIdleTimerRef.current = window.setTimeout(() => {
                        socketRef.current?.emit('typing', {
                          to: peerName,
                          isTyping: false
                        });
                        if (typingTargetRef.current === peerName) {
                          typingTargetRef.current = null;
                        }
                      }, 2000);
                    } else {
                      stopTypingNow();
                    }
                  }}
                  onSendText={(text) => sendEncryptedContent(text, 'text')}
                  onSendFile={(file, options?: EphemeralMediaOptions) => {
                    const reader = new FileReader();
                    reader.onload = () => {
                      const mediaKind: 'image' | 'video' | 'audio' = file.type.startsWith('video/')
                        ? 'video'
                        : file.type.startsWith('audio/')
                        ? 'audio'
                        : 'image';
                      const envelope = JSON.stringify({
                        fileName: file.name,
                        dataUrl: reader.result,
                        caption: options?.caption,
                        viewOnce: Boolean(options?.viewOnce),
                        viewDurationSec: Number(options?.viewDurationSec) || 0,
                        asDocument: Boolean(options?.asDocument),
                        mediaKind
                      });
                      sendEncryptedContent(envelope, 'file', file.name);
                    };
                    reader.readAsDataURL(file);
                  }}
                  onSendLargeP2P={(file) => {
                    if (!selectedContact) {
                      setBannerError(
                        'Files larger than 3.5 MB (up to 100 GB) stream via WebRTC P2P in Direct Chats.'
                      );
                      return;
                    }
                    setOutgoingP2P({ file, to: selectedContact.username });
                  }}
                  replyTo={replyTo}
                  onClearReply={() => setReplyTo(null)}
                  contacts={contacts}
                  sending={sending}
                  isDirectChat={Boolean(selectedContact)}
                  lockedMessage={
                    groupComposerLocked
                      ? 'Only group Admins can send messages in this group.'
                      : undefined
                  }
                />
              )}
            </div>

            {showContactInfo && selectedContact && (
              <aside
                className={`fixed inset-0 z-30 lg:static lg:w-72 border-l flex flex-col shrink-0 overflow-y-auto ${cardSurface}`}
              >
                <div
                  className={`h-16 px-4 border-b flex items-center justify-between shrink-0 ${borderClass}`}
                >
                  <span className={`text-xs font-semibold uppercase tracking-wider ${textMuted}`}>
                    Peer Security
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowContactInfo(false)}
                    className={`p-1.5 rounded-full cursor-pointer ${textMuted}`}
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div
                  className={`p-6 flex flex-col items-center text-center border-b ${borderClass}`}
                >
                  <div
                    className={`w-20 h-20 rounded-3xl overflow-hidden flex items-center justify-center text-3xl font-bold mb-3 ${
                      isDark ? 'bg-[#1D2A26] text-emerald-300' : 'bg-[#DCFCE7] text-[#065F46]'
                    }`}
                  >
                    {selectedContact.avatarData ? (
                      <img
                        src={selectedContact.avatarData}
                        alt=""
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      (selectedContact.displayName || selectedContact.username)
                        .charAt(0)
                        .toUpperCase()
                    )}
                  </div>
                  <h3 className={`font-bold text-sm ${textPrimary}`}>
                    {selectedContact.displayName || selectedContact.username}
                  </h3>
                  <p className={`text-xs font-mono mt-0.5 ${textMuted}`}>
                    @{selectedContact.username}
                  </p>
                  {selectedContact.bio && (
                    <div
                      className={`mt-3 w-full px-3 py-2 rounded-xl border text-xs ${subSurface} ${textPrimary}`}
                    >
                      <div className={`text-[10px] uppercase font-semibold mb-0.5 ${textMuted}`}>
                        Bio / Tagline:
                      </div>
                      {selectedContact.bio}
                    </div>
                  )}
                </div>
                <div className="p-5 space-y-3 text-xs">
                  <div className="text-[#0B996E] font-semibold flex items-center gap-1.5">
                    <Fingerprint className="w-4 h-4" /> RSA-2048 Fingerprint
                  </div>
                  <p className={`leading-relaxed ${textMuted}`}>
                    Compare this fingerprint with your contact to verify end-to-end key integrity:
                  </p>
                  <div
                    className={`p-3 rounded-xl border font-mono text-[11px] break-all ${subSurface} ${textPrimary}`}
                  >
                    {peerFingerprint || 'Verifying key...'}
                  </div>

                  {/* SHARED MEDIA & DOCS (Month by Month) */}
                  <div className={`pt-3 border-t space-y-2.5 ${borderClass}`}>
                    <div
                      className={`text-[11px] uppercase tracking-wider font-semibold flex items-center gap-1.5 ${textMuted}`}
                    >
                      <ImageIcon className="w-3.5 h-3.5 text-[#0B996E]" />
                      Shared Media ({groupMediaItems.length})
                    </div>
                    {mediaByMonth.length === 0 ? (
                      <p className={`text-[11px] py-3 text-center ${textMuted}`}>
                        No shared photos or files yet.
                      </p>
                    ) : (
                      <div className="space-y-3 max-h-64 overflow-y-auto pr-0.5">
                        {mediaByMonth.map((bucket) => (
                          <div key={bucket.key} className="space-y-1.5">
                            <div
                              className={`text-[10px] font-semibold uppercase tracking-wider ${textMuted}`}
                            >
                              {bucket.label} ({bucket.items.length})
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                              {bucket.items.map((item) => {
                                const isImg = item.fileDataUrl?.startsWith('data:image/');
                                const isVid = item.fileDataUrl?.startsWith('data:video/');
                                return isImg ? (
                                  <button
                                    key={item.packetId || item.id}
                                    type="button"
                                    onClick={() => openMediaPreview(item.fileDataUrl, item.fileName)}
                                    className={`block w-full rounded-xl overflow-hidden border hover:border-[#0B996E] cursor-pointer ${subSurface}`}
                                  >
                                    <img
                                      src={item.fileDataUrl}
                                      alt={item.fileName || 'media'}
                                      className="w-full h-24 object-cover"
                                    />
                                  </button>
                                ) : isVid ? (
                                  <div
                                    key={item.packetId || item.id}
                                    onClick={() => openMediaPreview(item.fileDataUrl, item.fileName)}
                                    className="col-span-2 relative rounded-xl overflow-hidden bg-black border border-transparent hover:border-[#0B996E] cursor-pointer"
                                  >
                                    <video
                                      src={item.fileDataUrl}
                                      className="w-full max-h-40 object-contain pointer-events-none"
                                    />
                                  </div>
                                ) : (
                                  <button
                                    key={item.packetId || item.id}
                                    type="button"
                                    onClick={() => openMediaPreview(item.fileDataUrl, item.fileName)}
                                    className={`col-span-2 w-full text-left p-2.5 rounded-xl border hover:border-[#0B996E] flex items-center gap-2 text-xs text-[#5B5CE6] cursor-pointer ${subSurface}`}
                                  >
                                    <FileText className="w-4 h-4 shrink-0" />
                                    <span className="truncate">{item.fileName || 'Attachment'}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* STARRED MESSAGES */}
                  <div className={`pt-3 border-t space-y-2 ${borderClass}`}>
                    <div
                      className={`text-[11px] uppercase tracking-wider font-semibold flex items-center gap-1.5 ${textMuted}`}
                    >
                      <Star className="w-3.5 h-3.5 text-amber-400" />
                      Starred Messages ({starredItems.length})
                    </div>
                    {starredItems.length === 0 ? (
                      <p className={`text-[11px] py-2 text-center ${textMuted}`}>
                        No starred messages in this chat yet.
                      </p>
                    ) : (
                      <div className="space-y-1.5 max-h-48 overflow-y-auto pr-0.5">
                        {starredItems.map((m) => (
                          <div
                            key={m.packetId || m.id}
                            className={`p-2 rounded-xl border text-xs ${subSurface}`}
                          >
                            <div className={`text-[10px] font-mono ${textMuted}`}>
                              @{m.sender}
                            </div>
                            <div className="truncate mt-0.5">
                              {formatMessagePreview(m)}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className={`pt-3 border-t space-y-2 ${borderClass}`}>
                    {contacts.some((c) => c.username === selectedContact.username) ? (
                      <button
                        type="button"
                        onClick={() => handleRemoveContact(selectedContact.username)}
                        className="w-full py-2.5 rounded-full border border-red-200 bg-red-50 hover:bg-red-600 text-red-600 hover:text-white text-xs font-semibold cursor-pointer transition"
                      >
                        Remove from Saved Contacts
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleSaveContact(selectedContact.username)}
                        className={`w-full py-2.5 rounded-full text-xs font-semibold cursor-pointer transition ${primaryPillBtn}`}
                      >
                        Save to Contacts
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() =>
                        openReportModal({
                          targetType: 'user',
                          targetId: selectedContact.username,
                          targetLabel: `${
                            selectedContact.displayName || selectedContact.username
                          } (@${selectedContact.username})`
                        })
                      }
                      className="w-full py-2.5 rounded-full border border-amber-500/30 bg-amber-500/10 hover:bg-amber-600 text-amber-600 hover:text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition"
                    >
                      <Flag className="w-3.5 h-3.5" /> Report @{selectedContact.username}
                    </button>
                  </div>
                </div>
              </aside>
            )}

            {showGroupInfo && selectedGroup && (
              <aside
                className={`fixed inset-0 z-30 lg:static lg:w-84 border-l flex flex-col shrink-0 overflow-hidden ${cardSurface}`}
              >
                <div
                  className={`h-16 px-4 border-b flex items-center justify-between shrink-0 ${borderClass}`}
                >
                  <span className={`text-xs font-semibold uppercase tracking-wider ${textMuted}`}>
                    Group Info
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowGroupInfo(false)}
                    className={`p-1.5 rounded-full cursor-pointer ${textMuted}`}
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className={`p-4 border-b space-y-2 shrink-0 ${borderClass}`}>
                  {editingGroupMeta ? (
                    <div className="space-y-2">
                      <input
                        type="text"
                        value={groupNameDraft}
                        onChange={(e) => setGroupNameDraft(e.target.value)}
                        className={`w-full px-3 py-1.5 rounded-xl border text-xs focus:outline-none focus:border-[#0B996E] ${subSurface} ${textPrimary}`}
                        placeholder="Group name"
                      />
                      <input
                        type="text"
                        value={groupDescDraft}
                        onChange={(e) => setGroupDescDraft(e.target.value)}
                        className={`w-full px-3 py-1.5 rounded-xl border text-xs focus:outline-none focus:border-[#0B996E] ${subSurface} ${textPrimary}`}
                        placeholder="Group description"
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={groupActionBusy}
                          onClick={() =>
                            handleUpdateGroupSetting({
                              name: groupNameDraft,
                              description: groupDescDraft
                            })
                          }
                          className={`flex-1 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer ${primaryPillBtn}`}
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingGroupMeta(false)}
                          className={`px-3 py-1.5 rounded-full text-[11px] cursor-pointer ${subSurface} ${textMuted}`}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className={`font-bold text-sm truncate ${textPrimary}`}>
                          {selectedGroup.name}
                        </h3>
                        <p className={`text-[11px] mt-0.5 line-clamp-2 ${textMuted}`}>
                          {selectedGroup.description || 'End-to-End Encrypted Group'}
                        </p>
                      </div>
                      {canEditGroupMeta && (
                        <button
                          type="button"
                          onClick={() => {
                            setGroupNameDraft(selectedGroup.name);
                            setGroupDescDraft(selectedGroup.description || '');
                            setEditingGroupMeta(true);
                          }}
                          title="Edit group name & description"
                          className={`p-1.5 rounded-full hover:text-[#0B996E] cursor-pointer shrink-0 ${textMuted}`}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )}

                  <div>
                    <div
                      className={`flex items-center justify-between text-[10px] font-mono mb-1 ${textMuted}`}
                    >
                      <span>Group Capacity</span>
                      <span className="text-[#0B996E] font-semibold">
                        {selectedGroup.memberCount || selectedGroup.members.length} /{' '}
                        {selectedGroup.maxMembers || 3000}
                      </span>
                    </div>
                    <div
                      className={`h-1.5 rounded-full overflow-hidden ${
                        isDark ? 'bg-[#252C2C]' : 'bg-[#EAEAE4]'
                      }`}
                    >
                      <div
                        className="h-full bg-[#0B996E]"
                        style={{
                          width: `${Math.min(
                            100,
                            Math.max(
                              2,
                              ((selectedGroup.memberCount || selectedGroup.members.length) /
                                (selectedGroup.maxMembers || 3000)) *
                                100
                            )
                          )}%`
                        }}
                      />
                    </div>
                  </div>
                </div>

                <div
                  className={`grid grid-cols-3 border-b shrink-0 text-[11px] font-semibold ${borderClass}`}
                >
                  {(
                    [
                      { id: 'members', label: 'Members', icon: Users },
                      { id: 'media', label: `Media (${groupMediaItems.length})`, icon: ImageIcon },
                      { id: 'settings', label: 'Settings', icon: SettingsIcon }
                    ] as const
                  ).map(({ id, label, icon: Icon }) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setGroupInfoTab(id)}
                      className={`py-2.5 flex items-center justify-center gap-1 border-b-2 transition cursor-pointer ${
                        groupInfoTab === id
                          ? 'border-[#0B996E] text-[#0B996E]'
                          : `border-transparent ${textMuted}`
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>

                <div
                  className={`flex-1 overflow-y-auto divide-y ${
                    isDark ? 'divide-[#242B2B]' : 'divide-[#EAEAE4]'
                  }`}
                >
                  {groupInfoTab === 'members' && (
                    <>
                      {isGroupAdminOrOwner && (selectedGroup.pendingRequests?.length || 0) > 0 && (
                        <div className="p-4 space-y-2.5 bg-amber-50/50">
                          <div className="text-[11px] uppercase tracking-wider font-semibold text-amber-700 flex items-center gap-1.5">
                            <ShieldAlert className="w-3.5 h-3.5" /> Pending Approvals (
                            {selectedGroup.pendingRequests?.length})
                          </div>
                          {selectedGroup.pendingRequests?.map((reqItem) => (
                            <div
                              key={reqItem.username}
                              className={`p-2.5 rounded-xl border border-amber-300 space-y-2 ${cardSurface}`}
                            >
                              <div className="text-xs">
                                <span className={`font-semibold ${textPrimary}`}>
                                  {reqItem.displayName}
                                </span>{' '}
                                <span className={`font-mono ${textMuted}`}>
                                  @{reqItem.username}
                                </span>
                                <div className={`text-[10px] mt-0.5 ${textMuted}`}>
                                  {reqItem.invitedBy === reqItem.username
                                    ? 'Requested via Group Search'
                                    : `Invited by @${reqItem.invitedBy}`}
                                </div>
                              </div>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  disabled={groupActionBusy}
                                  onClick={() => handleApproveRequest(reqItem)}
                                  className="flex-1 py-1.5 rounded-full bg-[#0B996E] hover:bg-[#087F5B] text-white text-[11px] font-semibold cursor-pointer"
                                >
                                  Approve &amp; Share Key
                                </button>
                                <button
                                  type="button"
                                  disabled={groupActionBusy}
                                  onClick={() => handleRejectRequest(reqItem.username)}
                                  className="px-3 py-1.5 rounded-full bg-red-50 hover:bg-red-500 text-red-600 hover:text-white text-[11px] font-semibold cursor-pointer"
                                >
                                  Reject
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {canAddMembers ? (
                        <div className="p-4 space-y-2.5">
                          <div
                            className={`text-[11px] uppercase tracking-wider font-semibold flex items-center gap-1.5 ${textMuted}`}
                          >
                            <UserPlus className="w-3.5 h-3.5 text-[#0B996E]" />
                            {selectedGroup.requireAdminApproval && !isGroupAdminOrOwner
                              ? 'Request to Add Member'
                              : 'Add Members'}
                          </div>
                          <div className="relative">
                            <Search
                              className={`w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 ${textMuted}`}
                            />
                            <input
                              type="search"
                              value={addMemberQuery}
                              onChange={(e) => setAddMemberQuery(e.target.value)}
                              placeholder="Search any Xongjog ID..."
                              className={`w-full pl-8 pr-3 py-2 rounded-xl border text-xs focus:outline-none focus:border-[#0B996E] ${subSurface} ${textPrimary}`}
                            />
                          </div>
                          {addMemberResults.length > 0 && (
                            <div
                              className={`rounded-xl border divide-y max-h-40 overflow-y-auto ${subSurface} ${borderClass}`}
                            >
                              {addMemberResults.map((u) => (
                                <div
                                  key={u.username}
                                  className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                                >
                                  <div className="min-w-0">
                                    <div className={`font-medium truncate ${textPrimary}`}>
                                      {u.displayName}
                                    </div>
                                    <div className={`text-[10px] font-mono ${textMuted}`}>
                                      @{u.username}
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    disabled={groupActionBusy}
                                    onClick={() => handleAddMemberToGroup(u)}
                                    className={`px-3 py-1 rounded-full text-[11px] font-semibold cursor-pointer shrink-0 ${primaryPillBtn}`}
                                  >
                                    {selectedGroup.requireAdminApproval && !isGroupAdminOrOwner
                                      ? 'Request'
                                      : 'Add'}
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}

                          {(() => {
                            const existingSet = new Set(selectedGroup.members || []);
                            const quickContacts = contacts.filter(
                              (c) => !existingSet.has(c.username)
                            );
                            if (quickContacts.length === 0) return null;
                            return (
                              <div className="pt-2 space-y-1.5">
                                <div
                                  className={`text-[10px] uppercase tracking-wider font-semibold ${textMuted}`}
                                >
                                  Frequently Contacted
                                </div>
                                {quickContacts.slice(0, 8).map((c) => (
                                  <div
                                    key={c.username}
                                    className={`px-2.5 py-2 rounded-xl border flex items-center justify-between gap-2 text-xs ${subSurface}`}
                                  >
                                    <div className="min-w-0">
                                      <div className={`font-medium truncate ${textPrimary}`}>
                                        {c.displayName}
                                      </div>
                                      <div className={`text-[10px] font-mono ${textMuted}`}>
                                        @{c.username}
                                      </div>
                                    </div>
                                    <button
                                      type="button"
                                      disabled={groupActionBusy}
                                      onClick={() => handleAddMemberToGroup(c)}
                                      className={`px-3 py-1 rounded-full text-[11px] font-semibold cursor-pointer shrink-0 transition ${softAccentPill}`}
                                    >
                                      {selectedGroup.requireAdminApproval && !isGroupAdminOrOwner
                                        ? 'Request'
                                        : 'Add'}
                                    </button>
                                  </div>
                                ))}
                              </div>
                            );
                          })()}
                        </div>
                      ) : (
                        <div className={`p-4 text-[11px] ${textMuted}`}>
                          Only group admins are allowed to add new members.
                        </div>
                      )}

                      <div className="p-4 space-y-2">
                        <div
                          className={`text-[11px] uppercase tracking-wider font-semibold ${textMuted}`}
                        >
                          Participants (
                          {selectedGroup.memberDetails?.length || selectedGroup.members.length})
                        </div>
                        <div className="space-y-1.5">
                          {(selectedGroup.memberDetails || []).map((m) => {
                            const isMe = m.username === user.username;
                            const canManage =
                              isGroupAdminOrOwner &&
                              !isMe &&
                              m.role !== 'owner' &&
                              !(m.role === 'admin' && selectedGroup.myRole !== 'owner');

                            return (
                              <div
                                key={m.username}
                                className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 ${subSurface}`}
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span
                                      className={`text-xs font-semibold truncate ${textPrimary}`}
                                    >
                                      {m.displayName} {isMe && '(You)'}
                                    </span>
                                    {m.role === 'owner' && (
                                      <span className="px-1.5 py-0.5 rounded-full bg-[#EFECE1] text-[#524B38] text-[9px] font-bold flex items-center gap-0.5">
                                        <Crown className="w-2.5 h-2.5" /> Owner
                                      </span>
                                    )}
                                    {m.role === 'admin' && (
                                      <span className="px-1.5 py-0.5 rounded-full bg-[#DCFCE7] text-[#065F46] text-[9px] font-bold">
                                        Admin
                                      </span>
                                    )}
                                  </div>
                                  <div className={`text-[10px] font-mono ${textMuted}`}>
                                    @{m.username} {m.online ? '• Online' : ''}
                                  </div>
                                </div>

                                {canManage && (
                                  <div className="flex items-center gap-1 shrink-0">
                                    <button
                                      type="button"
                                      disabled={groupActionBusy}
                                      onClick={() =>
                                        handleToggleRole(
                                          m.username,
                                          m.role === 'admin' ? 'member' : 'admin'
                                        )
                                      }
                                      className={`px-2 py-1 rounded-full text-[10px] font-semibold cursor-pointer ${softAccentPill}`}
                                    >
                                      {m.role === 'admin' ? 'Demote' : 'Make Admin'}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={groupActionBusy}
                                      onClick={() => handleRemoveOrLeave(m.username)}
                                      title="Remove member"
                                      className="p-1.5 rounded-full bg-red-50 hover:bg-red-500 text-red-500 hover:text-white cursor-pointer"
                                    >
                                      <UserMinus className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </>
                  )}

                  {groupInfoTab === 'media' && (
                    <div className="p-4 space-y-3">
                      <div
                        className={`text-[11px] uppercase tracking-wider font-semibold ${textMuted}`}
                      >
                        Encrypted Media &amp; Docs
                      </div>
                      {mediaByMonth.length === 0 ? (
                        <p className={`text-xs py-6 text-center ${textMuted}`}>
                          No encrypted photos or files shared in this group yet.
                        </p>
                      ) : (
                        <div className="space-y-3 max-h-96 overflow-y-auto pr-0.5">
                          {mediaByMonth.map((bucket) => (
                            <div key={bucket.key} className="space-y-1.5">
                              <div
                                className={`text-[10px] font-semibold uppercase tracking-wider ${textMuted}`}
                              >
                                {bucket.label} ({bucket.items.length})
                              </div>
                              <div className="grid grid-cols-2 gap-2">
                                {bucket.items.map((item) => {
                                  const isImg = item.fileDataUrl?.startsWith('data:image/');
                                  const isVid = item.fileDataUrl?.startsWith('data:video/');
                                  return isImg ? (
                                    <button
                                      key={item.packetId || item.id}
                                      type="button"
                                      onClick={() => openMediaPreview(item.fileDataUrl, item.fileName)}
                                      className={`block w-full rounded-xl overflow-hidden border hover:border-[#0B996E] cursor-pointer ${subSurface}`}
                                    >
                                      <img
                                        src={item.fileDataUrl}
                                        alt={item.fileName || 'media'}
                                        className="w-full h-24 object-cover"
                                      />
                                    </button>
                                  ) : isVid ? (
                                    <div
                                      key={item.packetId || item.id}
                                      onClick={() => openMediaPreview(item.fileDataUrl, item.fileName)}
                                      className="col-span-2 relative rounded-xl overflow-hidden bg-black border border-transparent hover:border-[#0B996E] cursor-pointer"
                                    >
                                      <video
                                        src={item.fileDataUrl}
                                        className="w-full max-h-40 object-contain pointer-events-none"
                                      />
                                    </div>
                                  ) : (
                                    <button
                                      key={item.packetId || item.id}
                                      type="button"
                                      onClick={() => openMediaPreview(item.fileDataUrl, item.fileName)}
                                      className={`col-span-2 w-full text-left p-2.5 rounded-xl border hover:border-[#0B996E] flex items-center gap-2 text-xs text-[#5B5CE6] cursor-pointer ${subSurface}`}
                                    >
                                      <FileText className="w-4 h-4 shrink-0" />
                                      <span className="truncate">{item.fileName || 'Attachment'}</span>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {groupInfoTab === 'settings' && (
                    <>
                      {isGroupAdminOrOwner && (
                        <div className="p-4 space-y-3.5">
                          <div className="text-[11px] uppercase tracking-wider font-semibold text-[#0B996E]">
                            Group Permissions
                          </div>

                          <label className="flex items-start justify-between gap-3 cursor-pointer">
                            <div>
                              <div className={`text-xs font-semibold ${textPrimary}`}>
                                Allow Members to Add Others
                              </div>
                              <div className={`text-[10px] ${textMuted}`}>
                                {selectedGroup.allowMembersToAdd !== false
                                  ? 'Everyone can add new members'
                                  : 'Only admins can add members'}
                              </div>
                            </div>
                            <input
                              type="checkbox"
                              disabled={groupActionBusy}
                              checked={selectedGroup.allowMembersToAdd !== false}
                              onChange={(e) =>
                                handleUpdateGroupSetting({ allowMembersToAdd: e.target.checked })
                              }
                              className="mt-1 accent-[#0B996E] cursor-pointer disabled:opacity-50"
                            />
                          </label>

                          <label className="flex items-start justify-between gap-3 cursor-pointer">
                            <div>
                              <div className={`text-xs font-semibold ${textPrimary}`}>
                                Require Admin Approval
                              </div>
                              <div className={`text-[10px] ${textMuted}`}>
                                Admins must approve non-admin invites
                              </div>
                            </div>
                            <input
                              type="checkbox"
                              disabled={groupActionBusy}
                              checked={Boolean(selectedGroup.requireAdminApproval)}
                              onChange={(e) =>
                                handleUpdateGroupSetting({
                                  requireAdminApproval: e.target.checked
                                })
                              }
                              className="mt-1 accent-[#0B996E] cursor-pointer disabled:opacity-50"
                            />
                          </label>

                          <label className="flex items-start justify-between gap-3 cursor-pointer">
                            <div>
                              <div className={`text-xs font-semibold ${textPrimary}`}>
                                Admin-Only Messaging
                              </div>
                              <div className={`text-[10px] ${textMuted}`}>
                                {selectedGroup.adminOnlyMessaging
                                  ? 'Only admins can send messages'
                                  : 'Everyone can send messages'}
                              </div>
                            </div>
                            <input
                              type="checkbox"
                              disabled={groupActionBusy}
                              checked={Boolean(selectedGroup.adminOnlyMessaging)}
                              onChange={(e) =>
                                handleUpdateGroupSetting({ adminOnlyMessaging: e.target.checked })
                              }
                              className="mt-1 accent-[#0B996E] cursor-pointer disabled:opacity-50"
                            />
                          </label>

                          <label className="flex items-start justify-between gap-3 cursor-pointer">
                            <div>
                              <div className={`text-xs font-semibold ${textPrimary}`}>
                                Members Can Edit Group Info
                              </div>
                              <div className={`text-[10px] ${textMuted}`}>
                                Allow non-admins to change name &amp; description
                              </div>
                            </div>
                            <input
                              type="checkbox"
                              disabled={groupActionBusy}
                              checked={Boolean(selectedGroup.allowMembersToEdit)}
                              onChange={(e) =>
                                handleUpdateGroupSetting({ allowMembersToEdit: e.target.checked })
                              }
                              className="mt-1 accent-[#0B996E] cursor-pointer disabled:opacity-50"
                            />
                          </label>

                          <label className="flex items-start justify-between gap-3 cursor-pointer">
                            <div>
                              <div className={`text-xs font-semibold ${textPrimary}`}>
                                Discoverable in Group Search
                              </div>
                              <div className={`text-[10px] ${textMuted}`}>
                                Users can find this group &amp; request to join
                              </div>
                            </div>
                            <input
                              type="checkbox"
                              disabled={groupActionBusy}
                              checked={selectedGroup.isSearchable !== false}
                              onChange={(e) =>
                                handleUpdateGroupSetting({ isSearchable: e.target.checked })
                              }
                              className="mt-1 accent-[#0B996E] cursor-pointer disabled:opacity-50"
                            />
                          </label>
                        </div>
                      )}

                      <div className="p-4 space-y-2.5">
                        <button
                          type="button"
                          onClick={() =>
                            openReportModal({
                              targetType: 'group',
                              targetId: String(selectedGroup.id),
                              targetLabel: `${selectedGroup.name} (Group #${selectedGroup.id})`
                            })
                          }
                          className="w-full py-2 rounded-full border border-amber-500/30 bg-amber-500/10 hover:bg-amber-600 text-amber-600 hover:text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition"
                        >
                          <Flag className="w-3.5 h-3.5" /> Report Group
                        </button>

                        {isSoleAdmin ? (
                          <div className="p-3 rounded-xl bg-[#FAF9F3] border border-[#E7DFC6] text-[11px] text-[#524B38] leading-relaxed">
                            You are the only admin. Promote another member to{' '}
                            <strong>Admin</strong> in the Members tab before leaving, or destroy
                            this group permanently.
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={groupActionBusy}
                            onClick={() => handleRemoveOrLeave(user.username)}
                            className="w-full py-2 rounded-full border border-red-200 bg-red-50 hover:bg-red-600 text-red-600 hover:text-white text-xs font-semibold cursor-pointer transition"
                          >
                            Leave Group
                          </button>
                        )}

                        {isGroupAdminOrOwner && (
                          <button
                            type="button"
                            disabled={groupActionBusy}
                            onClick={handleDestroyGroup}
                            className="w-full py-2.5 rounded-full bg-red-600 hover:bg-red-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition"
                          >
                            <Trash2 className="w-3.5 h-3.5" /> Destroy Group Permanently
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              </aside>
            )}
          </div>
        ) : (
          <div
            className="flex-1 flex flex-col items-center justify-between p-6 sm:p-10"
            style={canvasStyle}
          >
            <div />

            <div className="max-w-xl w-full text-center space-y-6">
              <div className="space-y-2.5">
                <div
                  className={`w-14 h-14 mx-auto rounded-2xl border flex items-center justify-center shadow-2xs ${
                    isDark ? 'bg-[#151A1A] border-[#252D2D]' : 'bg-white border-[#E7E7E1]'
                  }`}
                >
                  <XongjogLogo size="md" />
                </div>

                <div className="space-y-1">
                  <h1 className={`text-xl sm:text-2xl font-semibold tracking-tight ${textPrimary}`}>
                    Xongjog • সংযোগ
                  </h1>
                  <p className={`text-xs sm:text-sm ${textMuted}`}>
                    Select a conversation on the left or open any of your 6 spaces below.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-left">
                {(
                  [
                    {
                      id: 'chats',
                      label: 'Chats',
                      meta: `${contacts.length} IDs`,
                      icon: MessageSquare,
                      accent: 'text-[#0B996E]'
                    },
                    {
                      id: 'groups',
                      label: 'Groups',
                      meta: `${groups.length} active`,
                      icon: Users,
                      accent: 'text-[#0B996E]'
                    },
                    {
                      id: 'rooms',
                      label: 'Rooms',
                      meta: `${liveRooms.length} live`,
                      icon: Hash,
                      accent: 'text-[#0B996E]'
                    },
                    {
                      id: 'calls',
                      label: 'Calls',
                      meta:
                        liveConferences.length > 0 ? `${liveConferences.length} live` : 'Up to 50',
                      icon: PhoneCall,
                      accent: 'text-[#0B996E]'
                    },
                    {
                      id: 'statuses',
                      label: 'Moments',
                      meta: unseenStatusCount > 0 ? 'New updates' : 'Up to date',
                      icon: CircleDot,
                      accent: 'text-[#0B996E]'
                    },
                    {
                      id: 'ai',
                      label: 'AI',
                      meta: 'Assistant',
                      icon: Sparkles,
                      accent: 'text-[#5B5CE6]'
                    }
                  ] as const
                ).map(({ id, label, meta, icon: Icon, accent }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setTab(id)}
                    className={`p-3.5 rounded-2xl border flex flex-col justify-between gap-2.5 transition cursor-pointer ${
                      tab === id ? activeBoxOutline : softBoxOutline
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 w-full">
                      <span
                        className={`w-8 h-8 rounded-xl border flex items-center justify-center ${
                          isDark
                            ? 'bg-[#0E1111] border-[#262E2E]'
                            : 'bg-white border-[#EAEAE4]'
                        }`}
                      >
                        <Icon className={`w-4 h-4 ${accent}`} />
                      </span>
                      <span className={`text-[10px] font-mono ${textMuted}`}>{meta}</span>
                    </div>
                    <span className={`text-xs sm:text-sm font-semibold ${textPrimary}`}>
                      {label}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div className={`text-[11px] flex items-center gap-1.5 ${textMuted}`}>
              <Lock className="w-3 h-3 text-[#0B996E] shrink-0" />
              <span>End-to-end encrypted • RSA-2048 &amp; AES-256-GCM</span>
            </div>
          </div>
        )}
      </main>

      {/* PHOTO SOURCE PICKER */}
      {showPhotoSourceModal && (
        <div
          onClick={() => {
            setShowPhotoSourceModal(false);
            setLiveWebcamOpen(false);
          }}
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-sm rounded-3xl border p-5 space-y-3 shadow-2xl ${cardSurface}`}
          >
            <div className="flex items-center justify-between">
              <h3 className={`font-bold text-sm ${textPrimary}`}>Choose Photo Source</h3>
              <button
                type="button"
                onClick={() => {
                  setShowPhotoSourceModal(false);
                  setLiveWebcamOpen(false);
                }}
                className={`p-1.5 rounded-full cursor-pointer ${textMuted}`}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {liveWebcamOpen ? (
              <div className="space-y-3">
                {webcamError ? (
                  <div className="space-y-2">
                    <p className="text-xs text-red-500">{webcamError}</p>
                    <button
                      type="button"
                      onClick={() => {
                        setLiveWebcamOpen(false);
                        cameraAvatarInputRef.current?.click();
                      }}
                      className={`w-full h-10 rounded-full text-xs font-semibold cursor-pointer ${primaryPillBtn}`}
                    >
                      Open Device Camera Picker
                    </button>
                  </div>
                ) : (
                  <>
                    <video
                      ref={cropVideoRef}
                      autoPlay
                      playsInline
                      muted
                      className="w-full h-56 rounded-2xl object-cover bg-black -scale-x-100"
                    />
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setLiveWebcamOpen(false)}
                        className={`flex-1 h-10 rounded-full border text-xs font-semibold cursor-pointer ${iconBtn}`}
                      >
                        Back
                      </button>
                      <button
                        type="button"
                        onClick={snapWebcamForCrop}
                        className={`flex-1 h-10 rounded-full text-xs font-semibold cursor-pointer ${primaryPillBtn}`}
                      >
                        Capture &amp; Crop
                      </button>
                    </div>
                  </>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => {
                    if (typeof navigator !== 'undefined' && navigator.mediaDevices) {
                      setLiveWebcamOpen(true);
                    } else {
                      cameraAvatarInputRef.current?.click();
                    }
                  }}
                  className={`w-full p-3 rounded-2xl border flex items-center gap-3 text-left text-xs font-semibold cursor-pointer transition ${subSurface} hover:border-[#0B996E] ${textPrimary}`}
                >
                  <Camera className="w-4 h-4 text-[#0B996E] shrink-0" />
                  <span>Camera</span>
                </button>

                <button
                  type="button"
                  onClick={() => avatarInputRef.current?.click()}
                  className={`w-full p-3 rounded-2xl border flex items-center gap-3 text-left text-xs font-semibold cursor-pointer transition ${subSurface} hover:border-[#0B996E] ${textPrimary}`}
                >
                  <ImageIcon className="w-4 h-4 text-[#0B996E] shrink-0" />
                  <span>Gallery / Device</span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* CROP & ROTATE PROFILE PHOTO MODAL */}
      {cropSourceUrl && (
        <div
          onClick={() => setCropSourceUrl(null)}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-sm rounded-3xl border p-5 space-y-4 shadow-2xl ${cardSurface}`}
          >
            <div className="flex items-center justify-between">
              <h3 className={`font-bold text-sm ${textPrimary}`}>Select Photo Area</h3>
              <button
                type="button"
                onClick={() => setCropSourceUrl(null)}
                className={`p-1.5 rounded-full cursor-pointer ${textMuted}`}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div
              onPointerDown={(e) => {
                cropDraggingRef.current = {
                  startX: e.clientX,
                  startY: e.clientY,
                  origX: cropOffset.x,
                  origY: cropOffset.y
                };
              }}
              onPointerMove={(e) => {
                if (!cropDraggingRef.current) return;
                const dx = e.clientX - cropDraggingRef.current.startX;
                const dy = e.clientY - cropDraggingRef.current.startY;
                setCropOffset({
                  x: Math.max(-110, Math.min(110, cropDraggingRef.current.origX + dx)),
                  y: Math.max(-110, Math.min(110, cropDraggingRef.current.origY + dy))
                });
              }}
              onPointerUp={() => {
                cropDraggingRef.current = null;
              }}
              onPointerCancel={() => {
                cropDraggingRef.current = null;
              }}
              className="relative w-[260px] h-[260px] mx-auto rounded-2xl overflow-hidden bg-black border-2 border-[#0B996E] touch-none cursor-grab active:cursor-grabbing flex items-center justify-center"
            >
              <img
                src={cropSourceUrl}
                alt="Crop preview"
                draggable={false}
                style={{
                  transform: `translate(${cropOffset.x}px, ${cropOffset.y}px) rotate(${cropRotation}deg) scale(${cropZoom})`,
                  maxWidth: cropNaturalSize.w >= cropNaturalSize.h ? 'none' : '100%',
                  maxHeight: cropNaturalSize.h > cropNaturalSize.w ? 'none' : '100%'
                }}
                className="select-none pointer-events-none transition-transform duration-75"
              />
              <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
                {Array.from({ length: 9 }).map((_, idx) => (
                  <div key={idx} className="border border-white/20" />
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className={textMuted}>Zoom</span>
                <span className="font-mono">{cropZoom.toFixed(1)}×</span>
              </div>
              <input
                type="range"
                min={1}
                max={3}
                step={0.1}
                value={cropZoom}
                onChange={(e) => setCropZoom(Number(e.target.value))}
                className="w-full accent-[#0B996E] cursor-pointer"
              />
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  setCropRotation((r) => (((r + 90) % 360) as 0 | 90 | 180 | 270))
                }
                className={`h-10 px-3.5 rounded-full border text-xs font-semibold cursor-pointer ${iconBtn}`}
              >
                Rotate 90°
              </button>
              <button
                type="button"
                onClick={() => setCropSourceUrl(null)}
                className={`flex-1 h-10 rounded-full border text-xs font-semibold cursor-pointer ${iconBtn}`}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmCroppedAvatar}
                className={`flex-1 h-10 rounded-full text-xs font-semibold cursor-pointer ${primaryPillBtn}`}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {viewOnceSession && (
        <div
          onClick={() => destroyViewOnceMessage(viewOnceSession.msg)}
          onContextMenu={(e) => e.preventDefault()}
          className="fixed inset-0 z-50 bg-black/95 text-white flex flex-col select-none"
        >
          <div className="p-4 flex items-center justify-between bg-black/60 border-b border-white/10">
            <div className="flex items-center gap-2.5">
              <span className="w-7 h-7 rounded-full border-2 border-dashed border-[#0B996E] text-[#0B996E] flex items-center justify-center text-xs font-black">
                1×
              </span>
              <div>
                <div className="text-sm font-bold flex items-center gap-1.5">
                  <span>@{viewOnceSession.msg.sender}</span>
                  {viewOnceSession.meta.viewDurationSec > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-red-600 text-[11px] font-mono inline-flex items-center gap-1">
                      <Clock className="w-3 h-3" /> {viewOnceSession.remainingSec}s
                    </span>
                  )}
                </div>
                <div className="text-[11px] opacity-75">
                  View-Once Protected • Auto-deletes when closed
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => destroyViewOnceMessage(viewOnceSession.msg)}
              className="p-2 rounded-full bg-white/15 hover:bg-white/25 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div
            onClick={(e) => e.stopPropagation()}
            className="relative flex-1 flex items-center justify-center p-4 overflow-hidden"
          >
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center opacity-15 rotate-[-24deg] text-2xl font-mono font-bold tracking-widest">
              @{user.username} • XONGJOG 1× PROTECTED
            </div>

            {viewOnceSession.blurred ? (
              <div className="text-center space-y-2 p-6">
                <ShieldAlert className="w-12 h-12 text-amber-400 mx-auto" />
                <div className="font-bold text-base">Protected Content Hidden</div>
                <div className="text-xs opacity-75">
                  Focus lost or screenshot shortcut blocked.
                </div>
              </div>
            ) : viewOnceSession.meta.mediaKind === 'video' ? (
              <video
                src={viewOnceSession.meta.dataUrl}
                controls
                controlsList="nodownload"
                disablePictureInPicture
                autoPlay
                playsInline
                onEnded={() => destroyViewOnceMessage(viewOnceSession.msg)}
                className="max-h-[80dvh] max-w-full rounded-2xl shadow-2xl"
              />
            ) : viewOnceSession.meta.mediaKind === 'audio' ? (
              <div className="w-full max-w-sm p-8 rounded-3xl bg-white/10 border border-white/15 text-center space-y-4">
                <AudioLines className="w-14 h-14 text-[#0B996E] mx-auto animate-pulse" />
                <div className="text-sm font-bold">1× Ephemeral Voice Note</div>
                <audio
                  src={viewOnceSession.meta.dataUrl}
                  controls
                  controlsList="nodownload"
                  autoPlay
                  onEnded={() => destroyViewOnceMessage(viewOnceSession.msg)}
                  className="w-full"
                />
              </div>
            ) : (
              <img
                src={viewOnceSession.meta.dataUrl}
                alt="1x View Once"
                draggable={false}
                className="max-h-[80dvh] max-w-full rounded-2xl object-contain shadow-2xl pointer-events-none"
              />
            )}
          </div>
        </div>
      )}

      {forwardMsg && (
        <div
          onClick={() => setForwardMsg(null)}
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-sm rounded-3xl border p-5 space-y-4 shadow-2xl ${cardSurface}`}
          >
            <div className="flex items-center justify-between">
              <h3 className={`font-bold text-base flex items-center gap-2 ${textPrimary}`}>
                <Forward className="w-4 h-4 text-[#0B996E]" /> Forward Encrypted Message
              </h3>
              <button
                type="button"
                onClick={() => setForwardMsg(null)}
                className={`p-1.5 rounded-full cursor-pointer ${textMuted}`}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="max-h-72 overflow-y-auto space-y-2">
              {contacts.map((c) => (
                <button
                  key={c.username}
                  type="button"
                  onClick={() => handleForwardToTarget({ contact: c })}
                  className={`w-full p-2.5 rounded-xl border flex items-center justify-between text-xs cursor-pointer transition ${subSurface} hover:border-[#0B996E]`}
                >
                  <span className="font-semibold">{c.displayName || c.username}</span>
                  <span className="text-[#0B996E] font-bold">Send →</span>
                </button>
              ))}
              {groups.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => handleForwardToTarget({ group: g })}
                  className={`w-full p-2.5 rounded-xl border flex items-center justify-between text-xs cursor-pointer transition ${subSurface} hover:border-[#0B996E]`}
                >
                  <span className="font-semibold">Group: {g.name}</span>
                  <span className="text-[#5B5CE6] font-bold">Send →</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {reportModal && (
        <div
          onClick={() => setReportModal(null)}
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <form
            onSubmit={handleSubmitReport}
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-md rounded-3xl border p-6 space-y-4 shadow-2xl ${cardSurface}`}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Flag className="w-5 h-5 text-amber-500" />
                <div>
                  <h3 className={`font-bold text-base ${textPrimary}`}>
                    Report {reportModal.targetLabel}
                  </h3>
                  <p className={`text-[11px] ${textMuted}`}>
                    Automated Tiered Moderation • False critical reports result in account suspension
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReportModal(null)}
                className={`p-1.5 rounded-full cursor-pointer ${textMuted}`}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <label className={`block text-xs font-semibold ${textMuted}`}>
                Select Violation Category
              </label>
              <div className="space-y-1.5 max-h-52 overflow-y-auto">
                {REPORT_CATEGORIES.map((cat) => (
                  <label
                    key={cat.id}
                    className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 text-xs cursor-pointer transition ${
                      reportCategory === cat.id
                        ? cat.critical
                          ? 'border-red-500 bg-red-500/10 text-red-500 font-semibold'
                          : 'border-[#0B996E] bg-[#0B996E]/10 text-[#0B996E] font-semibold'
                        : `${subSurface} ${textPrimary}`
                    }`}
                  >
                    <span>{cat.label}</span>
                    <input
                      type="radio"
                      name="reportCategory"
                      checked={reportCategory === cat.id}
                      onChange={() => setReportCategory(cat.id)}
                      className="accent-[#0B996E]"
                    />
                  </label>
                ))}
              </div>
            </div>

            {reportModal.packetId && (
              <div
                className={`p-2.5 rounded-xl border text-[11px] font-mono flex items-center gap-2 ${subSurface} text-[#0B996E]`}
              >
                <ShieldCheck className="w-4 h-4 shrink-0" />
                <span className="truncate">
                  Cryptographic Packet Proof Attached: {reportModal.packetId.slice(0, 18)}...
                </span>
              </div>
            )}

            <div>
              <label className={`block text-xs font-semibold mb-1 ${textMuted}`}>
                Additional Details (Optional)
              </label>
              <textarea
                rows={2}
                maxLength={300}
                value={reportDetails}
                onChange={(e) => setReportDetails(e.target.value)}
                placeholder="Briefly describe the issue..."
                className={`w-full p-3 rounded-xl border text-xs focus:outline-none focus:border-[#0B996E] resize-none ${subSurface} ${textPrimary}`}
              />
            </div>

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setReportModal(null)}
                className={`flex-1 h-10 rounded-full border text-xs font-semibold cursor-pointer ${subSurface} ${textMuted}`}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={reportBusy}
                className="flex-1 h-10 rounded-full bg-red-600 hover:bg-red-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {reportBusy ? 'Submitting...' : 'Submit Report'}
              </button>
            </div>
          </form>
        </div>
      )}

      {roomPasskeyPrompt && (
        <div
          onClick={() => setRoomPasskeyPrompt(null)}
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <form
            onSubmit={handleSubmitRoomPasskey}
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-sm rounded-3xl border p-6 space-y-4 shadow-2xl ${cardSurface}`}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <KeyRound className="w-5 h-5 text-[#5B5CE6]" />
                <h3 className={`font-bold text-base ${textPrimary}`}>
                  Unlock #{roomPasskeyPrompt.name}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setRoomPasskeyPrompt(null)}
                className={`p-1.5 rounded-full cursor-pointer ${textMuted}`}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className={`text-xs ${textMuted}`}>
              This is a private room. Enter the room passkey to join.
            </p>
            {roomPasskeyError && (
              <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-500 text-xs">
                {roomPasskeyError}
              </div>
            )}
            <div className="relative">
              <input
                type={showUnlockPasskey ? 'text' : 'password'}
                required
                value={roomPasskeyInput}
                onChange={(e) => setRoomPasskeyInput(e.target.value)}
                placeholder="Enter room passkey..."
                autoFocus
                className={`w-full h-10 pl-3.5 pr-10 rounded-xl border text-sm focus:outline-none focus:border-[#5B5CE6] ${subSurface} ${textPrimary}`}
              />
              <button
                type="button"
                onClick={() => setShowUnlockPasskey((v) => !v)}
                title={showUnlockPasskey ? 'Hide passkey' : 'Show passkey'}
                className={`absolute right-3 top-1/2 -translate-y-1/2 cursor-pointer ${textMuted} hover:text-[#5B5CE6]`}
              >
                {showUnlockPasskey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            <button
              type="submit"
              className={`w-full h-10 rounded-full text-sm font-semibold cursor-pointer ${primaryPillBtn}`}
            >
              Unlock &amp; Join Room
            </button>
          </form>
        </div>
      )}

      {contextMenu && (
        <div
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
          className={`fixed z-50 w-64 rounded-2xl border p-2 shadow-2xl space-y-1 ${cardSurface}`}
        >
          <div className={`flex items-center justify-between px-1.5 py-1.5 border-b ${borderClass}`}>
            {REACTION_EMOJIS.map((em) => {
              const active = reactionsByPacket[contextMenu.msg.packetId]?.[user.username] === em;
              return (
                <button
                  key={em}
                  type="button"
                  onClick={() => sendReaction(contextMenu.msg.packetId, em)}
                  className={`w-8 h-8 rounded-full flex items-center justify-center text-lg hover:scale-125 transition cursor-pointer ${
                    active ? 'bg-[#0B996E]/20 ring-1 ring-[#0B996E]' : ''
                  }`}
                >
                  {em}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => {
              const parsed = parseQuotedEnvelope(contextMenu.msg.text);
              setReplyTo({
                packetId: contextMenu.msg.packetId,
                sender: contextMenu.msg.sender,
                preview:
                  contextMenu.msg.kind === 'file'
                    ? contextMenu.msg.fileName || 'Encrypted attachment'
                    : parsed.body.slice(0, 80)
              });
              setContextMenu(null);
            }}
            className={`w-full px-3 py-2 rounded-xl flex items-center gap-2.5 text-xs font-medium cursor-pointer text-left ${
              isDark ? 'hover:bg-white/5' : 'hover:bg-[#F5F5F0]'
            }`}
          >
            <Reply className="w-3.5 h-3.5 text-[#0B996E]" />
            <span>Reply</span>
          </button>

          {contextMenu.msg.kind === 'text' && (
            <button
              type="button"
              onClick={() => {
                const parsed = parseQuotedEnvelope(contextMenu.msg.text);
                navigator.clipboard?.writeText(parsed.body).catch(() => {});
                setInfoToast('Message copied to clipboard.');
                setContextMenu(null);
              }}
              className={`w-full px-3 py-2 rounded-xl flex items-center gap-2.5 text-xs font-medium cursor-pointer text-left ${
                isDark ? 'hover:bg-white/5' : 'hover:bg-[#F5F5F0]'
              }`}
            >
              <Copy className={`w-3.5 h-3.5 ${textMuted}`} />
              <span>Copy</span>
            </button>
          )}

          {contextMenu.msg.kind === 'file' &&
            contextMenu.msg.fileDataUrl &&
            !parseViewOnceMetadata(contextMenu.msg) && (
              <button
                type="button"
                onClick={() => {
                  triggerFileDownload(contextMenu.msg.fileDataUrl!, contextMenu.msg.fileName);
                  setInfoToast(`Downloading ${contextMenu.msg.fileName || 'file'}...`);
                  setContextMenu(null);
                }}
                className={`w-full px-3 py-2 rounded-xl flex items-center gap-2.5 text-xs font-medium cursor-pointer text-left ${
                  isDark ? 'hover:bg-white/5' : 'hover:bg-[#F5F5F0]'
                }`}
              >
                <Download className="w-3.5 h-3.5 text-[#0B996E]" />
                <span>Download</span>
              </button>
            )}

          {!parseViewOnceMetadata(contextMenu.msg) && (
            <button
              type="button"
              onClick={() => {
                setForwardMsg(contextMenu.msg);
                setContextMenu(null);
              }}
              className={`w-full px-3 py-2 rounded-xl flex items-center gap-2.5 text-xs font-medium cursor-pointer text-left ${
                isDark ? 'hover:bg-white/5' : 'hover:bg-[#F5F5F0]'
              }`}
            >
              <Forward className={`w-3.5 h-3.5 ${textMuted}`} />
              <span>Forward</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => togglePinMessage(contextMenu.msg.packetId)}
            className={`w-full px-3 py-2 rounded-xl flex items-center gap-2.5 text-xs font-medium cursor-pointer text-left ${
              isDark ? 'hover:bg-white/5' : 'hover:bg-[#F5F5F0]'
            }`}
          >
            <Pin className={`w-3.5 h-3.5 ${textMuted}`} />
            <span>
              {pinnedPacketIds.includes(contextMenu.msg.packetId) ? 'Unpin' : 'Pin'}
            </span>
          </button>

          {contextMenu.msg.kind === 'text' && (
            <button
              type="button"
              onClick={() => askAiAboutMessage(contextMenu.msg)}
              className={`w-full px-3 py-2 rounded-xl flex items-center gap-2.5 text-xs font-medium cursor-pointer text-left ${
                isDark ? 'hover:bg-white/5' : 'hover:bg-[#F5F5F0]'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 text-[#5B5CE6]" />
              <span>Ask XongjogAI</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => toggleStarMessage(contextMenu.msg.packetId)}
            className={`w-full px-3 py-2 rounded-xl flex items-center gap-2.5 text-xs font-medium cursor-pointer text-left ${
              isDark ? 'hover:bg-white/5' : 'hover:bg-[#F5F5F0]'
            }`}
          >
            <Star className={`w-3.5 h-3.5 ${textMuted}`} />
            <span>
              {starredPacketIds.includes(contextMenu.msg.packetId) ? 'Unstar' : 'Star'}
            </span>
          </button>

          {contextMenu.msg.kind === 'text' && (
            <div className={`px-2 py-1.5 border-t border-b ${borderClass}`}>
              <div
                className={`text-[10px] uppercase tracking-wider font-semibold flex items-center gap-1 mb-1 ${textMuted}`}
              >
                <Languages className="w-3 h-3 text-[#0B996E]" /> Translate
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const lang = customTranslateLang.trim();
                  if (!lang) return;
                  handleTranslateMessage(contextMenu.msg, lang);
                  setCustomTranslateLang('');
                }}
                className="flex gap-1 mb-1"
              >
                <input
                  type="text"
                  value={customTranslateLang}
                  onChange={(e) => setCustomTranslateLang(e.target.value)}
                  placeholder="Any language..."
                  className={`flex-1 min-w-0 px-2 py-1 rounded-lg border text-[11px] focus:outline-none ${subSurface} ${textPrimary}`}
                />
                <button
                  type="submit"
                  className={`px-2 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${primaryPillBtn}`}
                >
                  Go
                </button>
              </form>
              <div className="grid grid-cols-2 gap-1">
                {TRANSLATE_LANGS.map((lang) => (
                  <button
                    key={lang}
                    type="button"
                    onClick={() => handleTranslateMessage(contextMenu.msg, lang)}
                    className={`px-2 py-0.5 rounded-md text-[10px] font-semibold text-left cursor-pointer ${
                      isDark ? 'bg-[#1D2424] hover:bg-[#0B996E]' : 'bg-[#F5F5F0] hover:bg-[#DCFCE7]'
                    }`}
                  >
                    {lang}
                  </button>
                ))}
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={() => {
              setSelectionMode(true);
              setSelectedPacketIds([contextMenu.msg.packetId]);
              setContextMenu(null);
            }}
            className={`w-full px-3 py-1.5 rounded-xl flex items-center gap-2.5 text-xs font-medium cursor-pointer text-left ${
              isDark ? 'hover:bg-white/5' : 'hover:bg-[#F5F5F0]'
            }`}
          >
            <CheckSquare className="w-3.5 h-3.5 text-[#0B996E]" />
            <span>Select</span>
          </button>

          {contextMenu.msg.sender !== user.username && (
            <button
              type="button"
              onClick={() => {
                const targetMsg = contextMenu.msg;
                setContextMenu(null);
                openReportModal({
                  targetType: 'user',
                  targetId: targetMsg.sender,
                  targetLabel: `@${targetMsg.sender} (Message)`,
                  packetId: targetMsg.packetId
                });
              }}
              className="w-full px-3 py-1.5 rounded-xl hover:bg-amber-500/10 text-amber-600 flex items-center gap-2.5 text-xs font-semibold cursor-pointer text-left"
            >
              <Flag className="w-3.5 h-3.5" />
              <span>Report</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setDeleteModalPackets([contextMenu.msg.packetId]);
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 rounded-xl hover:bg-red-500/10 text-red-500 flex items-center gap-2.5 text-xs font-semibold cursor-pointer text-left"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Delete</span>
          </button>
        </div>
      )}

      {deleteModalPackets && deleteModalPackets.length > 0 && (
        <div
          onClick={() => setDeleteModalPackets(null)}
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-xs rounded-3xl border p-6 space-y-4 shadow-2xl ${cardSurface}`}
          >
            <h3 className={`text-base font-bold text-center ${textPrimary}`}>
              {deleteModalPackets.length > 1
                ? `Delete ${deleteModalPackets.length} messages?`
                : 'Delete message?'}
            </h3>

            <div className="space-y-2.5">
              {canDeleteModalForEveryone && (
                <button
                  type="button"
                  onClick={() => handleDeletePacketsForEveryone(deleteModalPackets)}
                  className="w-full py-2.5 rounded-full border border-red-200 bg-red-50 hover:bg-red-600 text-red-600 hover:text-white text-xs font-semibold transition cursor-pointer"
                >
                  Delete for everyone
                </button>
              )}

              <button
                type="button"
                onClick={() => handleDeletePacketsForMe(deleteModalPackets)}
                className="w-full py-2.5 rounded-full border border-[#B9F2CC] bg-[#DCFCE7] hover:bg-[#0B996E] text-[#065F46] hover:text-white text-xs font-semibold transition cursor-pointer"
              >
                Delete for me
              </button>

              <button
                type="button"
                onClick={() => setDeleteModalPackets(null)}
                className={`w-full py-2.5 rounded-full border text-xs font-semibold transition cursor-pointer ${subSurface} ${textMuted}`}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {showGroupModal && (
        <div className="fixed inset-0 z-40 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateGroup}
            className={`w-full max-w-lg rounded-3xl border p-6 space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto ${cardSurface}`}
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className={`font-bold text-base ${textPrimary}`}>Create Encrypted Group</h3>
                <p className={`text-[11px] ${textMuted}`}>
                  Up to 3,000 members • Add members now or anytime later
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowGroupModal(false)}
                className={`p-1.5 rounded-full cursor-pointer ${textMuted}`}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <input
              type="text"
              required
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              placeholder="Group name"
              className={`w-full px-3.5 py-2.5 rounded-xl border text-sm focus:outline-none focus:border-[#0B996E] ${subSurface} ${textPrimary}`}
            />
            <input
              type="text"
              value={newGroupDesc}
              onChange={(e) => setNewGroupDesc(e.target.value)}
              placeholder="Short description (optional)"
              className={`w-full px-3.5 py-2.5 rounded-xl border text-sm focus:outline-none focus:border-[#0B996E] ${subSurface} ${textPrimary}`}
            />

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <label
                className={`p-2.5 rounded-xl border flex items-start gap-2 cursor-pointer ${subSurface}`}
              >
                <input
                  type="checkbox"
                  checked={newGroupApproval}
                  onChange={(e) => setNewGroupApproval(e.target.checked)}
                  className="mt-0.5 accent-[#0B996E]"
                />
                <div>
                  <div className={`text-[11px] font-semibold ${textPrimary}`}>Admin Approval</div>
                  <div className={`text-[10px] ${textMuted}`}>Approve new invites</div>
                </div>
              </label>

              <label
                className={`p-2.5 rounded-xl border flex items-start gap-2 cursor-pointer ${subSurface}`}
              >
                <input
                  type="checkbox"
                  checked={newGroupAdminOnly}
                  onChange={(e) => setNewGroupAdminOnly(e.target.checked)}
                  className="mt-0.5 accent-[#0B996E]"
                />
                <div>
                  <div className={`text-[11px] font-semibold ${textPrimary}`}>Admin-Only Chat</div>
                  <div className={`text-[10px] ${textMuted}`}>Only Admins post</div>
                </div>
              </label>

              <label
                className={`p-2.5 rounded-xl border flex items-start gap-2 cursor-pointer ${subSurface}`}
              >
                <input
                  type="checkbox"
                  checked={newGroupSearchable}
                  onChange={(e) => setNewGroupSearchable(e.target.checked)}
                  className="mt-0.5 accent-[#0B996E]"
                />
                <div>
                  <div className={`text-[11px] font-semibold ${textPrimary}`}>Searchable</div>
                  <div className={`text-[10px] ${textMuted}`}>Visible in search</div>
                </div>
              </label>
            </div>

            <div className="space-y-2">
              <div className={`text-xs font-semibold ${textPrimary}`}>
                Add Members Now (Optional)
              </div>
              {pickedMembers.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {pickedMembers.map((pm) => (
                    <span
                      key={pm.username}
                      className="px-2.5 py-1 rounded-full bg-[#DCFCE7] border border-[#B9F2CC] text-[#065F46] text-[11px] font-semibold flex items-center gap-1.5"
                    >
                      @{pm.username}
                      <button
                        type="button"
                        onClick={() =>
                          setPickedMembers((prev) =>
                            prev.filter((p) => p.username !== pm.username)
                          )
                        }
                        className="hover:opacity-75 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              <div className="relative">
                <Search
                  className={`w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 ${textMuted}`}
                />
                <input
                  type="search"
                  value={createMemberQuery}
                  onChange={(e) => setCreateMemberQuery(e.target.value)}
                  placeholder="Search any Xongjog user by username or name..."
                  className={`w-full pl-9 pr-3 py-2 rounded-xl border text-xs focus:outline-none focus:border-[#0B996E] ${subSurface} ${textPrimary}`}
                />
              </div>

              <div
                className={`max-h-40 overflow-y-auto rounded-xl border divide-y ${subSurface} ${borderClass}`}
              >
                {(createMemberQuery.trim()
                  ? createMemberResults
                  : contacts.filter((c) => !pickedMembers.some((p) => p.username === c.username))
                ).length === 0 ? (
                  <div className={`p-3 text-center text-xs ${textMuted}`}>
                    {createMemberQuery.trim()
                      ? 'No matching users found.'
                      : 'Search any Xongjog ID above to add members.'}
                  </div>
                ) : (
                  (createMemberQuery.trim()
                    ? createMemberResults
                    : contacts.filter(
                        (c) => !pickedMembers.some((p) => p.username === c.username)
                      )
                  ).map((u) => (
                    <button
                      key={u.username}
                      type="button"
                      onClick={() => setPickedMembers((prev) => [...prev, u])}
                      className={`w-full px-3 py-2 text-left flex items-center justify-between text-xs cursor-pointer transition ${
                        isDark ? 'hover:bg-white/5' : 'hover:bg-[#EAEAE4]/60'
                      }`}
                    >
                      <div>
                        <span className={`font-semibold ${textPrimary}`}>{u.displayName}</span>{' '}
                        <span className={`font-mono ${textMuted}`}>@{u.username}</span>
                      </div>
                      <span className="text-[#0B996E] font-bold">+ Add</span>
                    </button>
                  ))
                )}
              </div>
            </div>

            <button
              type="submit"
              disabled={groupActionBusy}
              className={`w-full h-11 rounded-full text-sm font-semibold cursor-pointer disabled:opacity-50 transition ${primaryPillBtn}`}
            >
              {groupActionBusy
                ? 'Generating Group Keys...'
                : `Create Group${
                    pickedMembers.length > 0 ? ` (${pickedMembers.length + 1} members)` : ''
                  }`}
            </button>
          </form>
        </div>
      )}

      {/* 1-ON-1 WEBRTC VOICE & VIDEO CALL MODAL */}
      {activeCall && socketRef.current && (
        <CallModal
          socket={socketRef.current}
          currentUser={{
            id: user.username,
            username: user.username,
            displayName: profile.displayName || user.username
          }}
          peer={activeCall.peer}
          callType={activeCall.callType}
          direction={activeCall.direction}
          incomingOffer={activeCall.incomingOffer}
          minimized={callMinimized}
          onToggleMinimize={() => setCallMinimized((v) => !v)}
          onClose={() => {
            setCallMinimized(false);
            setActiveCall(null);
          }}
        />
      )}

      {/* FLOATING 1-ON-1 CALL POP-UP (WHEN MINIMIZED) */}
      {activeCall && callMinimized && (
        <div
          className={`fixed bottom-4 right-4 z-50 w-76 rounded-2xl border p-3.5 shadow-2xl flex items-center justify-between gap-3 ${cardSurface}`}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[#0B996E] animate-pulse shrink-0" />
              <span className={`text-xs font-bold truncate ${textPrimary}`}>
                {activeCall.peer.displayName || activeCall.peer.username}
              </span>
            </div>
            <div className={`text-[11px] truncate mt-0.5 ${textMuted}`}>
              1-on-1 {activeCall.callType === 'video' ? 'Video' : 'Voice'} Call • Minimized
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setCallMinimized(false)}
              className={`px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer ${primaryPillBtn}`}
            >
              Expand
            </button>
            <button
              type="button"
              onClick={() => {
                setCallMinimized(false);
                setActiveCall(null);
              }}
              className="px-2.5 py-1.5 rounded-full bg-red-600 hover:bg-red-700 text-white text-[11px] font-semibold cursor-pointer"
            >
              End
            </button>
          </div>
        </div>
      )}

      {/* MULTI-PERSON VOICE & VIDEO CONFERENCE MODAL (UP TO 50) */}
      {activeConference && socketRef.current && (
        <ConferenceModal
          socket={socketRef.current}
          confId={activeConference.confId}
          title={activeConference.title}
          callType={activeConference.callType}
          unlimited={activeConference.unlimited}
          minimized={confMinimized}
          onToggleMinimize={() => setConfMinimized((v) => !v)}
          currentUser={{
            username: user.username,
            displayName: profile.displayName || user.username
          }}
          onClose={() => {
            setConfMinimized(false);
            setActiveConference(null);
          }}
        />
      )}

      {/* FLOATING CONFERENCE POP-UP (WHEN MINIMIZED) */}
      {activeConference && confMinimized && (
        <div
          className={`fixed bottom-20 right-4 z-50 w-76 rounded-2xl border p-3.5 shadow-2xl flex items-center justify-between gap-3 ${cardSurface}`}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[#0B996E] animate-pulse shrink-0" />
              <span className={`text-xs font-bold truncate ${textPrimary}`}>
                {activeConference.title}
              </span>
            </div>
            <div className={`text-[11px] truncate mt-0.5 ${textMuted}`}>
              {activeConference.callType === 'video' ? 'Video' : 'Voice'} Conference • Minimized
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setConfMinimized(false)}
              className={`px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer ${primaryPillBtn}`}
            >
              Expand
            </button>
            <button
              type="button"
              onClick={() => {
                setConfMinimized(false);
                setActiveConference(null);
              }}
              className="px-2.5 py-1.5 rounded-full bg-red-600 hover:bg-red-700 text-white text-[11px] font-semibold cursor-pointer"
            >
              Leave
            </button>
          </div>
        </div>
      )}

      {/* IN-APP MEDIA LIGHTBOX PREVIEW MODAL */}
      {mediaPreview && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setMediaPreview(null)}
          className="fixed inset-0 z-50 bg-black/90 backdrop-blur-sm flex flex-col"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="px-4 py-3 bg-[#0f1626]/95 border-b border-slate-800 flex items-center justify-between gap-3 text-white"
          >
            <span className="text-sm font-medium truncate">{mediaPreview.fileName}</span>
            <div className="flex items-center gap-2 shrink-0">
              <a
                href={mediaPreview.url}
                download={mediaPreview.fileName}
                className="px-3 py-1.5 rounded-full bg-[#0B996E] hover:bg-[#0EA97A] text-white text-xs font-semibold flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" /> Save
              </a>
              <button
                type="button"
                onClick={() => setMediaPreview(null)}
                aria-label="Close preview"
                className="p-1.5 rounded-full bg-slate-800 hover:bg-slate-700 text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div
            onClick={(e) => e.stopPropagation()}
            className="flex-1 flex items-center justify-center p-4 overflow-auto"
          >
            {mediaPreview.mimeType === 'image' && (
              <img
                src={mediaPreview.url}
                alt={mediaPreview.fileName}
                className="max-w-full max-h-full object-contain rounded-lg"
              />
            )}

            {mediaPreview.mimeType === 'video' && (
              <video
                src={mediaPreview.url}
                controls
                autoPlay
                className="max-w-full max-h-full rounded-lg bg-black"
              />
            )}

            {mediaPreview.mimeType === 'pdf' && (
              <div className="w-full h-full max-w-5xl flex flex-col gap-3">
                <div className="flex sm:hidden justify-center">
                  <a
                    href={mediaPreview.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-4 py-2 rounded-full bg-[#0B996E] hover:bg-[#0EA97A] text-white text-xs font-semibold"
                  >
                    Open PDF in Viewer
                  </a>
                </div>
                <iframe
                  src={mediaPreview.url}
                  title={mediaPreview.fileName}
                  className="w-full flex-1 rounded-lg bg-white"
                />
              </div>
            )}

            {mediaPreview.mimeType === 'other' && (
              <div className="text-center text-slate-300 space-y-3 p-6 rounded-2xl bg-[#0f1626] border border-slate-700">
                <FileText className="w-10 h-10 mx-auto text-[#0B996E]" />
                <p className="text-sm font-medium">Preview unavailable for this file type.</p>
                <a
                  href={mediaPreview.url}
                  download={mediaPreview.fileName}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#0B996E] hover:bg-[#0EA97A] text-white text-xs font-semibold"
                >
                  <Download className="w-3.5 h-3.5" /> Download {mediaPreview.fileName}
                </a>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}