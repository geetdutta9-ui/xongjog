import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import type { Socket } from 'socket.io-client';
import {
  Mic,
  MicOff,
  Video,
  VideoOff,
  PhoneOff,
  Users,
  Volume2,
  VolumeX,
  ShieldCheck,
  Send,
  Copy,
  Check,
  Minimize2
} from 'lucide-react';

export interface ConferenceModalProps {
  socket: Socket;
  confId: string;
  title: string;
  callType: 'audio' | 'video';
  unlimited?: boolean;
  minimized?: boolean;
  onToggleMinimize?: () => void;
  currentUser: { username: string; displayName: string };
  onClose: () => void;
}

interface RemotePeerState {
  socketId: string;
  username: string;
  displayName: string;
  stream: MediaStream | null;
}

interface CaptionEntry {
  id: string;
  sender: string;
  text: string;
}

type PeerConnectionRecord = Record<string, RTCPeerConnection>;
type PendingIceRecord = Record<string, RTCIceCandidateInit[]>;

const ICE_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
  ]
};

function RemoteTile({
  peer,
  isVideoMode
}: {
  peer: RemotePeerState;
  isVideoMode: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (!peer.stream) return;
    if (audioRef.current) audioRef.current.srcObject = peer.stream;
    if (videoRef.current) videoRef.current.srcObject = peer.stream;
  }, [peer.stream]);

  const hasVideo = Boolean(
    peer.stream && peer.stream.getVideoTracks().length > 0 && isVideoMode
  );

  return (
    <div className="relative rounded-2xl overflow-hidden bg-[#0f1626] border border-slate-800 flex items-center justify-center aspect-[3/4] sm:aspect-video w-full">
      <audio ref={audioRef} autoPlay playsInline />
      {hasVideo ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          className="w-full h-full object-cover bg-black"
        />
      ) : (
        <div className="flex flex-col items-center justify-center p-6 text-center">
          <div className="w-16 h-16 rounded-full bg-gradient-to-br from-emerald-500 to-teal-700 flex items-center justify-center text-2xl font-bold text-white mb-2">
            {(peer.displayName || peer.username).charAt(0).toUpperCase()}
          </div>
          <div className="text-sm font-semibold text-white">
            {peer.displayName || peer.username}
          </div>
          <div className="text-[11px] font-mono text-slate-400">@{peer.username}</div>
        </div>
      )}
      <div className="absolute bottom-2 left-2 px-2.5 py-1 rounded-full bg-black/70 text-[11px] font-semibold text-white">
        {peer.displayName || peer.username}
      </div>
    </div>
  );
}

export default function ConferenceModal({
  socket,
  confId,
  title,
  callType,
  unlimited = false,
  minimized = false,
  onToggleMinimize,
  currentUser,
  onClose
}: ConferenceModalProps) {
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const pcsRef = useRef<PeerConnectionRecord>({});
  const pendingIceRef = useRef<PendingIceRecord>({});

  const isVideoMode = callType === 'video';

  const [peers, setPeers] = useState<RemotePeerState[]>([]);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(isVideoMode);
  const [hasLocalVideoTrack, setHasLocalVideoTrack] = useState(false);
  const [ttsOn, setTtsOn] = useState(true);
  const [captions, setCaptions] = useState<CaptionEntry[]>([]);
  const [manualText, setManualText] = useState('');
  const [notice, setNotice] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);

  const inviteCode = useMemo(() => {
    const match = `${title} ${confId}`.toUpperCase().match(/XJG-\d{3,6}/);
    return match ? match[0] : null;
  }, [confId, title]);

  useEffect(() => {
    if (
      !minimized &&
      isVideoMode &&
      camOn &&
      hasLocalVideoTrack &&
      localVideoRef.current &&
      localStreamRef.current
    ) {
      if (localVideoRef.current.srcObject !== localStreamRef.current) {
        localVideoRef.current.srcObject = localStreamRef.current;
      }
      localVideoRef.current.play().catch(() => {});
    }
  }, [minimized, isVideoMode, camOn, hasLocalVideoTrack, peers.length]);

  const speakAloud = useCallback(
    (text: string) => {
      if (!ttsOn || !('speechSynthesis' in window) || !text.trim()) return;
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      window.speechSynthesis.speak(u);
    },
    [ttsOn]
  );

  const addCaption = useCallback((sender: string, text: string) => {
    setCaptions((prev) => [
      ...prev.slice(-3),
      { id: `${Date.now()}-${Math.random()}`, sender, text }
    ]);
  }, []);

  const createPeerConnection = useCallback(
    (targetSocketId: string, meta: { username: string; displayName: string }) => {
      const existing = pcsRef.current[targetSocketId];
      if (existing) return existing;

      const pc = new RTCPeerConnection(ICE_CONFIG);
      pcsRef.current[targetSocketId] = pc;

      if (localStreamRef.current && localStreamRef.current.getTracks().length > 0) {
        const stream = localStreamRef.current;
        stream.getTracks().forEach((track) => {
          pc.addTrack(track, stream);
        });
      } else {
        pc.addTransceiver('audio', { direction: 'recvonly' });
        if (isVideoMode) {
          pc.addTransceiver('video', { direction: 'recvonly' });
        }
      }

      pc.ontrack = (event) => {
        const [stream] = event.streams;
        if (!stream) return;
        setPeers((prev) => {
          const found = prev.some((p) => p.socketId === targetSocketId);
          if (found) {
            return prev.map((p) =>
              p.socketId === targetSocketId ? { ...p, stream } : p
            );
          }
          return [
            ...prev,
            {
              socketId: targetSocketId,
              username: meta.username,
              displayName: meta.displayName,
              stream
            }
          ];
        });
      };

      pc.onicecandidate = (event) => {
        if (event.candidate) {
          socket.emit('conf:ice-candidate', {
            targetSocketId,
            candidate: event.candidate
          });
        }
      };

      return pc;
    },
    [isVideoMode, socket]
  );

  const cleanupAll = useCallback(() => {
    socket.emit('conf:leave');
    Object.values(pcsRef.current).forEach((pc) => pc.close());
    pcsRef.current = {};
    pendingIceRef.current = {};
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    setHasLocalVideoTrack(false);
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }, [socket]);

  useEffect(() => {
    let cancelled = false;

    const acquireMediaWithFallback = async (): Promise<MediaStream | null> => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setNotice(
          'Camera/Mic API unavailable (requires localhost or HTTPS). Joined in Listen & Type mode.'
        );
        return null;
      }
      if (isVideoMode) {
        const isPortrait =
          typeof window !== 'undefined' && window.innerHeight > window.innerWidth;

        try {
          return await navigator.mediaDevices.getUserMedia({
            audio: true,
            video: {
              width: { ideal: isPortrait ? 480 : 640 },
              height: { ideal: isPortrait ? 640 : 480 },
              frameRate: { ideal: 24 },
              facingMode: 'user'
            }
          });
        } catch {
          try {
            const audioOnly = await navigator.mediaDevices.getUserMedia({
              audio: true,
              video: false
            });
            setCamOn(false);
            setNotice('Camera unavailable or blocked — switched to Voice-only automatically.');
            return audioOnly;
          } catch {
            setCamOn(false);
            setMicOn(false);
            setNotice(
              'Camera & Mic permission blocked in browser — joined in Listen & Type-to-Voice mode.'
            );
            return null;
          }
        }
      } else {
        try {
          return await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        } catch {
          setMicOn(false);
          setNotice(
            'Microphone permission blocked in browser — joined in Listen & Type-to-Voice mode.'
          );
          return null;
        }
      }
    };

    const startConference = async () => {
      const stream = await acquireMediaWithFallback();
      if (cancelled) {
        stream?.getTracks().forEach((t) => t.stop());
        return;
      }
      localStreamRef.current = stream;
      const gotVideo = Boolean(stream && stream.getVideoTracks().length > 0 && isVideoMode);
      setHasLocalVideoTrack(gotVideo);

      if (gotVideo && stream && localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
        localVideoRef.current.play().catch(() => {});
      }

      socket.emit('conf:join', {
        confId,
        callType,
        title,
        unlimited,
        maxParticipants: 50,
        displayName: currentUser.displayName
      });
    };

    const onExistingPeers = async ({
      peers: existing
    }: {
      peers: { socketId: string; username: string; displayName: string }[];
    }) => {
      for (const p of existing) {
        setPeers((prev) =>
          prev.some((x) => x.socketId === p.socketId)
            ? prev
            : [...prev, { ...p, stream: null }]
        );
        const pc = createPeerConnection(p.socketId, p);
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        socket.emit('conf:offer', {
          targetSocketId: p.socketId,
          offer,
          callType,
          displayName: currentUser.displayName
        });
      }
    };

    const onPeerJoined = (p: {
      socketId: string;
      username: string;
      displayName: string;
    }) => {
      setPeers((prev) =>
        prev.some((x) => x.socketId === p.socketId)
          ? prev
          : [...prev, { ...p, stream: null }]
      );
    };

    const onOffer = async ({
      fromSocketId,
      username,
      displayName,
      offer
    }: {
      fromSocketId: string;
      username: string;
      displayName: string;
      offer: RTCSessionDescriptionInit;
    }) => {
      const pc = createPeerConnection(fromSocketId, { username, displayName });
      await pc.setRemoteDescription(new RTCSessionDescription(offer));
      const queued = pendingIceRef.current[fromSocketId] || [];
      for (const c of queued) {
        await pc.addIceCandidate(new RTCIceCandidate(c));
      }
      delete pendingIceRef.current[fromSocketId];

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      socket.emit('conf:answer', { targetSocketId: fromSocketId, answer });
    };

    const onAnswer = async ({
      fromSocketId,
      answer
    }: {
      fromSocketId: string;
      answer: RTCSessionDescriptionInit;
    }) => {
      const pc = pcsRef.current[fromSocketId];
      if (!pc) return;
      await pc.setRemoteDescription(new RTCSessionDescription(answer));
      const queued = pendingIceRef.current[fromSocketId] || [];
      for (const c of queued) {
        await pc.addIceCandidate(new RTCIceCandidate(c));
      }
      delete pendingIceRef.current[fromSocketId];
    };

    const onIce = async ({
      fromSocketId,
      candidate
    }: {
      fromSocketId: string;
      candidate: RTCIceCandidateInit;
    }) => {
      const pc = pcsRef.current[fromSocketId];
      if (pc && pc.remoteDescription) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch {
          // Ignore stale ICE
        }
      } else {
        if (!pendingIceRef.current[fromSocketId]) {
          pendingIceRef.current[fromSocketId] = [];
        }
        pendingIceRef.current[fromSocketId].push(candidate);
      }
    };

    const onPeerLeft = ({ socketId }: { socketId: string }) => {
      const pc = pcsRef.current[socketId];
      if (pc) {
        pc.close();
        delete pcsRef.current[socketId];
      }
      setPeers((prev) => prev.filter((p) => p.socketId !== socketId));
    };

    const onFull = ({ message }: { message: string }) => {
      setNotice(message);
    };

    const onCaption = (msg: { sender: string; text: string }) => {
      addCaption(msg.sender, msg.text);
      speakAloud(msg.text);
    };

    socket.on('conf:existing-peers', onExistingPeers);
    socket.on('conf:peer-joined', onPeerJoined);
    socket.on('conf:offer', onOffer);
    socket.on('conf:answer', onAnswer);
    socket.on('conf:ice-candidate', onIce);
    socket.on('conf:peer-left', onPeerLeft);
    socket.on('conf:full', onFull);
    socket.on('conf:caption', onCaption);

    startConference();

    return () => {
      cancelled = true;
      socket.off('conf:existing-peers', onExistingPeers);
      socket.off('conf:peer-joined', onPeerJoined);
      socket.off('conf:offer', onOffer);
      socket.off('conf:answer', onAnswer);
      socket.off('conf:ice-candidate', onIce);
      socket.off('conf:peer-left', onPeerLeft);
      socket.off('conf:full', onFull);
      socket.off('conf:caption', onCaption);
      cleanupAll();
    };
  }, [
    addCaption,
    callType,
    cleanupAll,
    confId,
    createPeerConnection,
    currentUser.displayName,
    isVideoMode,
    socket,
    speakAloud,
    title,
    unlimited
  ]);

  const toggleMic = () => {
    const t = localStreamRef.current?.getAudioTracks()[0];
    if (!t) {
      setNotice('Allow microphone in browser site settings (ⓘ icon next to URL) to unmute.');
      return;
    }
    t.enabled = !micOn;
    setMicOn((prev) => !prev);
  };

  const toggleCam = () => {
    const t = localStreamRef.current?.getVideoTracks()[0];
    if (!t) {
      setNotice('Allow camera in browser site settings (ⓘ icon next to URL) to enable video.');
      return;
    }
    t.enabled = !camOn;
    setCamOn((prev) => !prev);
  };

  const handleSpeakText = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = manualText.trim();
    if (!clean) return;
    addCaption(currentUser.displayName, clean);
    socket.emit('conf:caption', {
      confId,
      sender: currentUser.displayName,
      text: clean,
      mode: 'text'
    });
    setManualText('');
  };

  const totalCount = peers.length + 1;
  const showLocalVideo = Boolean(isVideoMode && camOn && hasLocalVideoTrack);
  const gridCols =
    totalCount <= 1
      ? 'grid-cols-1 max-w-sm sm:max-w-xl mx-auto'
      : totalCount === 2
      ? 'grid-cols-1 sm:grid-cols-2'
      : totalCount <= 4
      ? 'grid-cols-2'
      : 'grid-cols-2 md:grid-cols-3 lg:grid-cols-5';

  return (
    <div
      className={`${
        minimized ? 'hidden' : 'flex'
      } fixed inset-0 z-50 bg-[#070b14] text-slate-100 flex-col`}
    >
      <header className="px-5 py-3.5 border-b border-slate-800 bg-[#0f1626] flex items-center justify-between gap-3">
        <div>
          <h2 className="font-bold text-sm sm:text-base">{title}</h2>
          <div className="flex items-center gap-2 text-[11px] font-mono text-slate-400">
            <span className="inline-flex items-center gap-1 text-emerald-400">
              <ShieldCheck className="w-3.5 h-3.5" /> WebRTC Mesh
            </span>
            <span>•</span>
            <span>
              {isVideoMode
                ? 'Video Conference'
                : unlimited
                ? 'Unlimited Group Audio Chat'
                : 'Voice Conference'}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {inviteCode && (
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(inviteCode).catch(() => {});
                setCopiedCode(true);
                window.setTimeout(() => setCopiedCode(false), 2000);
              }}
              title="Copy conference invite code"
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 text-xs font-mono font-bold cursor-pointer transition"
            >
              {copiedCode ? (
                <>
                  <Check className="w-3.5 h-3.5" /> Copied {inviteCode}
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" /> Code: {inviteCode}
                </>
              )}
            </button>
          )}

          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-semibold">
            <Users className="w-3.5 h-3.5" />{' '}
            {unlimited ? `${totalCount} live (Unlimited)` : `${totalCount} / 50`}
          </span>

          {onToggleMinimize && (
            <button
              type="button"
              onClick={onToggleMinimize}
              title="Minimize conference"
              className="p-2 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
            >
              <Minimize2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </header>

      <div className="relative flex-1 p-4 overflow-y-auto flex flex-col justify-center">
        {notice && (
          <div className="mb-3 px-4 py-2 rounded-xl bg-amber-950/90 border border-amber-500/50 text-amber-200 text-xs text-center">
            {notice}
          </div>
        )}

        <div className={`grid gap-3 w-full items-center ${gridCols}`}>
          <div className="relative rounded-2xl overflow-hidden bg-[#0f1626] border border-emerald-500/40 flex items-center justify-center aspect-[3/4] sm:aspect-video w-full">
            {showLocalVideo ? (
              <video
                ref={localVideoRef}
                autoPlay
                muted
                playsInline
                className="w-full h-full object-cover bg-black scale-x-[-1]"
              />
            ) : (
              <div className="flex flex-col items-center justify-center p-6 text-center">
                <div className="w-16 h-16 rounded-full bg-emerald-600 flex items-center justify-center text-2xl font-bold text-white mb-2">
                  {currentUser.displayName.charAt(0).toUpperCase()}
                </div>
                <div className="text-sm font-semibold">{currentUser.displayName} (You)</div>
                <div className="text-[11px] font-mono text-slate-400">@{currentUser.username}</div>
              </div>
            )}
            <div className="absolute bottom-2 left-2 px-2.5 py-1 rounded-full bg-black/70 text-[11px] font-semibold text-emerald-300">
              You {!micOn && '(Muted)'} {isVideoMode && !camOn && '(Cam Off)'}
            </div>
          </div>

          {peers.map((p) => (
            <RemoteTile key={p.socketId} peer={p} isVideoMode={isVideoMode} />
          ))}
        </div>

        {captions.length > 0 && (
          <div className="absolute bottom-4 left-1/2 -translate-x-1/2 w-[92%] max-w-2xl rounded-xl p-3 space-y-1 bg-[#070b14]/90 border border-slate-700 backdrop-blur">
            {captions.map((c) => (
              <div key={c.id} className="text-sm">
                <span className="font-semibold text-emerald-300 mr-1.5">{c.sender}:</span>
                <span>{c.text}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <form
        onSubmit={handleSpeakText}
        className="px-4 py-2.5 bg-[#0f1626] border-t border-slate-800 flex items-center gap-2"
      >
        <input
          type="text"
          value={manualText}
          onChange={(e) => setManualText(e.target.value)}
          placeholder="Type a message to speak aloud to everyone..."
          className="flex-1 px-3.5 py-2 rounded-xl bg-[#070b14] border border-slate-700 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-400"
        />
        <button
          type="submit"
          className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
        >
          <Send className="w-3.5 h-3.5" /> Speak
        </button>
      </form>

      <footer className="px-4 py-3.5 bg-[#070b14] border-t border-slate-800 flex items-center justify-center gap-2.5">
        <button
          type="button"
          onClick={toggleMic}
          className={`p-3 rounded-full cursor-pointer ${
            micOn ? 'bg-slate-800 hover:bg-slate-700' : 'bg-red-600 hover:bg-red-500'
          }`}
        >
          {micOn ? <Mic className="w-5 h-5" /> : <MicOff className="w-5 h-5" />}
        </button>

        {isVideoMode && (
          <button
            type="button"
            onClick={toggleCam}
            className={`p-3 rounded-full cursor-pointer ${
              camOn ? 'bg-slate-800 hover:bg-slate-700' : 'bg-red-600 hover:bg-red-500'
            }`}
          >
            {camOn ? <Video className="w-5 h-5" /> : <VideoOff className="w-5 h-5" />}
          </button>
        )}

        <button
          type="button"
          onClick={() => setTtsOn((v) => !v)}
          className={`p-3 rounded-full cursor-pointer ${
            ttsOn ? 'bg-slate-800 hover:bg-slate-700' : 'bg-amber-600'
          }`}
        >
          {ttsOn ? <Volume2 className="w-5 h-5" /> : <VolumeX className="w-5 h-5" />}
        </button>

        <button
          type="button"
          onClick={() => {
            cleanupAll();
            onClose();
          }}
          className="px-5 py-2.5 rounded-full bg-red-600 hover:bg-red-500 text-white font-semibold text-sm flex items-center gap-2 cursor-pointer ml-1"
        >
          <PhoneOff className="w-4 h-4" /> Leave
        </button>
      </footer>
    </div>
  );
}