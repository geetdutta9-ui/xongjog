import React, { useEffect, useRef, useState, useCallback } from 'react';
import type { Socket } from 'socket.io-client';
import {
  Mic,
  MicOff,
  Video,
  VideoOff,
  Phone,
  PhoneOff,
  PhoneIncoming,
  Volume2,
  VolumeX,
  ShieldCheck,
  Send,
  Minimize2,
  Maximize2
} from 'lucide-react';

export interface CallPeer {
  id: string;
  username: string;
  displayName: string;
  avatarData?: string | null;
}

export interface CallModalProps {
  socket: Socket;
  currentUser: CallPeer;
  peer: CallPeer;
  callType: 'audio' | 'video';
  direction: 'outgoing' | 'incoming';
  incomingOffer?: RTCSessionDescriptionInit | null;
  minimized?: boolean;
  onToggleMinimize?: () => void;
  onClose: () => void;
}

const ICE_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.relay.metered.ca:80' },
    {
      urls: 'turn:global.relay.metered.ca:80',
      username: 'e8dd65b92f621963c2765c29',
      credential: 'uWdWNmkhvyqTWFqZ'
    },
    {
      urls: 'turn:global.relay.metered.ca:80?transport=tcp',
      username: 'e8dd65b92f621963c2765c29',
      credential: 'uWdWNmkhvyqTWFqZ'
    },
    {
      urls: 'turn:global.relay.metered.ca:443',
      username: 'e8dd65b92f621963c2765c29',
      credential: 'uWdWNmkhvyqTWFqZ'
    },
    {
      urls: 'turns:global.relay.metered.ca:443?transport=tcp',
      username: 'e8dd65b92f621963c2765c29',
      credential: 'uWdWNmkhvyqTWFqZ'
    }
  ],
  iceCandidatePoolSize: 4
};

const QUICK_PHRASES = [
  'Hello!',
  'Yes',
  'No',
  'Please wait a moment',
  'Thank you',
  'Can you repeat that?'
];

const NO_ANSWER_TIMEOUT_MS = 30_000;
const OFFLINE_TIMEOUT_MS = 10_000;

function formatDuration(totalSec: number): string {
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function startCallTone(mode: 'incoming' | 'outgoing'): () => void {
  let ctx: AudioContext | null = null;
  let timer: number | null = null;

  const playBurst = () => {
    try {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      if (!ctx) ctx = new AudioCtor();
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      const now = ctx.currentTime;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, now);

      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      osc1.type = 'sine';
      osc2.type = 'sine';

      if (mode === 'incoming') {
        osc1.frequency.setValueAtTime(523.25, now);
        osc2.frequency.setValueAtTime(659.25, now);
        gain.gain.exponentialRampToValueAtTime(0.14, now + 0.04);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);

        osc1.connect(gain);
        osc2.connect(gain);
        gain.connect(ctx.destination);

        osc1.start(now);
        osc2.start(now);
        osc1.stop(now + 0.48);
        osc2.stop(now + 0.48);

        if ('vibrate' in navigator) {
          navigator.vibrate([260, 140, 260]);
        }
      } else {
        osc1.frequency.setValueAtTime(440, now);
        osc2.frequency.setValueAtTime(480, now);
        gain.gain.exponentialRampToValueAtTime(0.05, now + 0.05);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.75);

        osc1.connect(gain);
        osc2.connect(gain);
        gain.connect(ctx.destination);

        osc1.start(now);
        osc2.start(now);
        osc1.stop(now + 0.8);
        osc2.stop(now + 0.8);
      }
    } catch {
      // Ignore autoplay restriction
    }
  };

  playBurst();
  timer = window.setInterval(playBurst, mode === 'incoming' ? 1800 : 3000);

  return () => {
    if (timer) window.clearInterval(timer);
    if ('vibrate' in navigator) navigator.vibrate(0);
    if (ctx) {
      ctx.close().catch(() => {});
      ctx = null;
    }
  };
}

function renderPeerAvatar(
  avatarData: string | null | undefined,
  initial: string,
  className: string
) {
  if (avatarData) {
    return <img src={avatarData} alt="" className={`${className} object-cover`} />;
  }
  return (
    <div
      className={`${className} bg-gradient-to-br from-emerald-500 to-teal-700 flex items-center justify-center font-bold text-white`}
    >
      {initial}
    </div>
  );
}

export default function CallModal({
  socket,
  currentUser,
  peer,
  callType,
  direction,
  incomingOffer,
  minimized = false,
  onToggleMinimize,
  onClose
}: CallModalProps) {
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const subtitleTimerRef = useRef<number | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const callTimeoutRef = useRef<number | null>(null);
  const hasStartedOutgoingRef = useRef(false);
  const isPeerOfflineRef = useRef(false);

  const isVideoMode = callType === 'video';
  const targetPeerId = (peer.username || peer.id).trim().toLowerCase();

  const [callState, setCallState] = useState<'ringing' | 'connecting' | 'connected' | 'ended'>(
    direction === 'incoming' ? 'ringing' : 'connecting'
  );
  const [peerOffline, setPeerOffline] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(isVideoMode);
  const [hasRemoteVideo, setHasRemoteVideo] = useState(false);
  const [ttsOn, setTtsOn] = useState(true);
  const [activeSubtitle, setActiveSubtitle] = useState<{ sender: string; text: string } | null>(
    null
  );
  const [manualText, setManualText] = useState('');
  const [error, setError] = useState('');

  const clearCallTimer = useCallback(() => {
    if (callTimeoutRef.current) {
      window.clearTimeout(callTimeoutRef.current);
      callTimeoutRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (callState !== 'connected') {
      setElapsedSec(0);
      return undefined;
    }
    const id = window.setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [callState]);

  useEffect(() => {
    if (callState === 'ringing' && direction === 'incoming') {
      return startCallTone('incoming');
    }
    if (callState === 'connecting' && direction === 'outgoing') {
      return startCallTone('outgoing');
    }
    return undefined;
  }, [callState, direction]);

  const speakAloud = useCallback(
    (text: string) => {
      if (!ttsOn || !('speechSynthesis' in window) || !text.trim()) return;
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = 1.0;
      utterance.pitch = 1.0;
      window.speechSynthesis.speak(utterance);
    },
    [ttsOn]
  );

  const showSubtitleBriefly = useCallback((sender: string, text: string) => {
    setActiveSubtitle({ sender, text });
    if (subtitleTimerRef.current) {
      window.clearTimeout(subtitleTimerRef.current);
    }
    subtitleTimerRef.current = window.setTimeout(() => {
      setActiveSubtitle(null);
    }, 5000);
  }, []);

  const sendTypedVoiceMessage = useCallback(
    (text: string) => {
      const clean = text.trim();
      if (!clean) return;

      const senderName = currentUser.displayName || currentUser.username;
      showSubtitleBriefly(senderName, clean);

      const payload = {
        type: 'assistive-caption',
        sender: senderName,
        text: clean,
        mode: 'text'
      };

      if (dcRef.current && dcRef.current.readyState === 'open') {
        dcRef.current.send(JSON.stringify(payload));
      } else {
        socket.emit('call:caption', { to: targetPeerId, ...payload });
      }
    },
    [currentUser.displayName, currentUser.username, showSubtitleBriefly, socket, targetPeerId]
  );

  const cleanupAll = useCallback(() => {
    clearCallTimer();
    if (subtitleTimerRef.current) {
      window.clearTimeout(subtitleTimerRef.current);
      subtitleTimerRef.current = null;
    }
    if (reconnectTimerRef.current) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    if (dcRef.current) {
      dcRef.current.close();
      dcRef.current = null;
    }
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => track.stop());
      localStreamRef.current = null;
    }
    remoteStreamRef.current = null;
  }, [clearCallTimer]);

  const handleEndCall = useCallback(() => {
    clearCallTimer();
    socket.emit('call:end', { to: targetPeerId });
    cleanupAll();
    setCallState('ended');
    onClose();
  }, [cleanupAll, clearCallTimer, onClose, socket, targetPeerId]);

  const armOutgoingTimer = useCallback(
    (durationMs: number) => {
      clearCallTimer();
      callTimeoutRef.current = window.setTimeout(() => {
        handleEndCall();
      }, durationMs);
    },
    [clearCallTimer, handleEndCall]
  );

  const wireDataChannel = useCallback(
    (channel: RTCDataChannel) => {
      dcRef.current = channel;
      channel.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'assistive-caption' && msg.text) {
            showSubtitleBriefly(msg.sender || peer.displayName, msg.text);
            speakAloud(msg.text);
          }
        } catch {
          // Ignore malformed payloads
        }
      };
    },
    [peer.displayName, showSubtitleBriefly, speakAloud]
  );

  const startPeerConnection = useCallback(
    async (acceptIncoming = false) => {
      try {
        setError('');
        setCallState('connecting');

        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true
          },
          video: isVideoMode
            ? { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' }
            : false
        });

        localStreamRef.current = stream;
        if (isVideoMode && localVideoRef.current) {
          localVideoRef.current.srcObject = stream;
        }

        const pc = new RTCPeerConnection(ICE_CONFIG);
        pcRef.current = pc;

        stream.getTracks().forEach((track) => pc.addTrack(track, stream));

        pc.ontrack = (event) => {
          const [remoteStream] = event.streams;
          if (!remoteStream) return;
          remoteStreamRef.current = remoteStream;

          if (remoteAudioRef.current) {
            remoteAudioRef.current.srcObject = remoteStream;
            remoteAudioRef.current.play().catch(() => {});
          }
          if (event.track.kind === 'video' || remoteStream.getVideoTracks().length > 0) {
            setHasRemoteVideo(true);
            if (remoteVideoRef.current) {
              remoteVideoRef.current.srcObject = remoteStream;
              remoteVideoRef.current.play().catch(() => {});
            }
          }
          clearCallTimer();
          isPeerOfflineRef.current = false;
          setPeerOffline(false);
          setError('');
          setCallState('connected');
        };

        pc.onicecandidate = (event) => {
          if (event.candidate) {
            socket.emit('call:ice-candidate', {
              to: targetPeerId,
              candidate: event.candidate
            });
          }
        };

        pc.onconnectionstatechange = () => {
          if (pc.connectionState === 'connected') {
            clearCallTimer();
            if (reconnectTimerRef.current) {
              window.clearTimeout(reconnectTimerRef.current);
              reconnectTimerRef.current = null;
            }
            isPeerOfflineRef.current = false;
            setPeerOffline(false);
            setError('');
            setCallState('connected');
          } else if (pc.connectionState === 'disconnected') {
            setError('Reconnecting...');
            if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
            reconnectTimerRef.current = window.setTimeout(() => {
              if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
                if (typeof pc.restartIce === 'function') {
                  pc.restartIce();
                }
                setError('Weak network — attempting to reconnect...');
              }
            }, 3500);
          } else if (pc.connectionState === 'failed') {
            if (typeof pc.restartIce === 'function') {
              pc.restartIce();
            }
            setError('Network switched or blocked. Reconnecting via relay...');
          }
        };

        pc.ondatachannel = (event) => wireDataChannel(event.channel);

        if (acceptIncoming && incomingOffer) {
          clearCallTimer();
          await pc.setRemoteDescription(new RTCSessionDescription(incomingOffer));
          for (const candidate of pendingIceRef.current) {
            await pc.addIceCandidate(new RTCIceCandidate(candidate));
          }
          pendingIceRef.current = [];

          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          socket.emit('call:answer', { to: targetPeerId, answer });
          setCallState('connected');
        } else {
          const channel = pc.createDataChannel('cipherwire-assistive', { ordered: true });
          wireDataChannel(channel);

          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          socket.emit('call:offer', {
            to: targetPeerId,
            from: currentUser,
            callType,
            offer
          });
          if (!callTimeoutRef.current) {
            armOutgoingTimer(
              isPeerOfflineRef.current ? OFFLINE_TIMEOUT_MS : NO_ANSWER_TIMEOUT_MS
            );
          }
        }
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Unable to access camera or microphone.');
      }
    },
    [
      armOutgoingTimer,
      callType,
      clearCallTimer,
      currentUser,
      incomingOffer,
      isVideoMode,
      socket,
      targetPeerId,
      wireDataChannel
    ]
  );

  useEffect(() => {
    if (localVideoRef.current && localStreamRef.current) {
      localVideoRef.current.srcObject = localStreamRef.current;
    }
    if (remoteVideoRef.current && remoteStreamRef.current) {
      remoteVideoRef.current.srcObject = remoteStreamRef.current;
      remoteVideoRef.current.play().catch(() => {});
    }
    if (remoteAudioRef.current && remoteStreamRef.current) {
      remoteAudioRef.current.srcObject = remoteStreamRef.current;
      remoteAudioRef.current.play().catch(() => {});
    }
  }, [isVideoMode, callState, minimized, hasRemoteVideo]);

  useEffect(() => {
    const onAnswer = async ({ answer }: { answer: RTCSessionDescriptionInit }) => {
      clearCallTimer();
      isPeerOfflineRef.current = false;
      setPeerOffline(false);
      const pc = pcRef.current;
      if (!pc) return;
      await pc.setRemoteDescription(new RTCSessionDescription(answer));
      for (const candidate of pendingIceRef.current) {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      }
      pendingIceRef.current = [];
      setCallState('connected');
    };

    const onPeerOffline = ({ to }: { to?: string }) => {
      const cleanTo = String(to || '').toLowerCase();
      if (cleanTo && cleanTo !== targetPeerId) return;
      isPeerOfflineRef.current = true;
      setPeerOffline(true);
      if (direction === 'outgoing') {
        armOutgoingTimer(OFFLINE_TIMEOUT_MS);
      }
    };

    const onIceCandidate = async ({ candidate }: { candidate: RTCIceCandidateInit }) => {
      if (!candidate) return;
      const pc = pcRef.current;
      if (pc && pc.remoteDescription) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch {
          // Ignore stale ICE
        }
      } else {
        pendingIceRef.current.push(candidate);
      }
    };

    const onRemoteCaption = (msg: { sender: string; text: string }) => {
      if (!msg?.text) return;
      showSubtitleBriefly(msg.sender || peer.displayName, msg.text);
      speakAloud(msg.text);
    };

    const onRemoteEnd = () => {
      cleanupAll();
      onClose();
    };

    socket.on('call:answer', onAnswer);
    socket.on('call:peer_offline', onPeerOffline);
    socket.on('call:ice-candidate', onIceCandidate);
    socket.on('call:caption', onRemoteCaption);
    socket.on('call:end', onRemoteEnd);

    if (direction === 'outgoing' && !hasStartedOutgoingRef.current) {
      hasStartedOutgoingRef.current = true;
      startPeerConnection(false);
    }

    return () => {
      socket.off('call:answer', onAnswer);
      socket.off('call:peer_offline', onPeerOffline);
      socket.off('call:ice-candidate', onIceCandidate);
      socket.off('call:caption', onRemoteCaption);
      socket.off('call:end', onRemoteEnd);
    };
  }, [
    armOutgoingTimer,
    cleanupAll,
    clearCallTimer,
    direction,
    onClose,
    peer.displayName,
    showSubtitleBriefly,
    socket,
    speakAloud,
    startPeerConnection,
    targetPeerId
  ]);

  useEffect(() => {
    return () => {
      cleanupAll();
    };
  }, [cleanupAll]);

  const toggleMic = () => {
    const track = localStreamRef.current?.getAudioTracks()[0];
    if (track) track.enabled = !micOn;
    setMicOn((prev) => !prev);
  };

  const toggleCam = () => {
    const track = localStreamRef.current?.getVideoTracks()[0];
    if (track) track.enabled = !camOn;
    setCamOn((prev) => !prev);
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualText.trim()) return;
    sendTypedVoiceMessage(manualText);
    setManualText('');
  };

  const peerInitial = (peer.displayName || peer.username).charAt(0).toUpperCase();
  const statusLabel =
    callState === 'connected'
      ? formatDuration(elapsedSec)
      : peerOffline
      ? 'User is offline'
      : callState === 'connecting' && direction === 'outgoing'
      ? 'Ringing...'
      : callState;

  if (minimized && callState !== 'ringing') {
    return (
      <div className="fixed bottom-20 right-3 sm:right-5 z-50 w-56 sm:w-64 rounded-2xl overflow-hidden bg-[#0f1626] text-white border border-emerald-500/50 shadow-2xl">
        <audio ref={remoteAudioRef} autoPlay playsInline />

        <div
          onClick={onToggleMinimize}
          className="relative h-32 bg-black flex items-center justify-center cursor-pointer"
        >
          {isVideoMode ? (
            <>
              <video
                ref={remoteVideoRef}
                autoPlay
                playsInline
                className={`w-full h-full object-contain ${hasRemoteVideo ? 'block' : 'hidden'}`}
              />
              {!hasRemoteVideo &&
                renderPeerAvatar(peer.avatarData, peerInitial, 'w-14 h-14 rounded-full text-xl')}
              <video
                ref={localVideoRef}
                autoPlay
                muted
                playsInline
                className="absolute bottom-1.5 right-1.5 w-16 h-12 rounded-md object-contain bg-black border border-slate-600 scale-x-[-1]"
              />
            </>
          ) : (
            <div className="flex flex-col items-center">
              {renderPeerAvatar(peer.avatarData, peerInitial, 'w-12 h-12 rounded-full mb-1 text-lg')}
              <span className="text-[11px] font-mono text-emerald-300 font-medium whitespace-nowrap">
                {statusLabel}
              </span>
            </div>
          )}

          <div className="absolute top-1.5 left-2 px-2 py-0.5 rounded-full bg-black/70 text-[10px] font-semibold truncate max-w-[140px]">
            {peer.displayName || peer.username}
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleMinimize?.();
            }}
            title="Expand Call"
            className="absolute top-1.5 right-1.5 p-1 rounded-full bg-black/70 hover:bg-emerald-600 text-white cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="px-3 py-2 bg-[#070b14] flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={toggleMic}
            className={`p-2 rounded-full cursor-pointer ${
              micOn ? 'bg-slate-800 hover:bg-slate-700' : 'bg-red-600'
            }`}
          >
            {micOn ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={onToggleMinimize}
            className="flex-1 py-1.5 rounded-full bg-slate-800 hover:bg-slate-700 text-[11px] font-semibold cursor-pointer"
          >
            Expand
          </button>
          <button
            type="button"
            onClick={handleEndCall}
            className="p-2 rounded-full bg-red-600 hover:bg-red-500 text-white cursor-pointer"
          >
            <PhoneOff className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Encrypted ${isVideoMode ? 'video' : 'voice'} call with ${
        peer.displayName || peer.username
      }`}
      className="fixed inset-0 z-50 flex flex-col bg-[#070b14] text-slate-100"
    >
      <audio ref={remoteAudioRef} autoPlay playsInline />

      <header className="px-4 sm:px-5 py-3.5 border-b border-slate-800/90 bg-[#0f1626] flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          {renderPeerAvatar(peer.avatarData, peerInitial, 'w-9 h-9 rounded-xl text-sm shrink-0')}
          <div className="min-w-0">
            <h2 className="font-bold text-sm sm:text-base leading-tight truncate">
              {peer.displayName || peer.username}
            </h2>
            <div className="flex items-center gap-1.5 text-[11px] font-mono text-slate-400 whitespace-nowrap">
              <span className="inline-flex items-center gap-1 text-emerald-400 shrink-0">
                <ShieldCheck className="w-3.5 h-3.5 shrink-0" /> DTLS-SRTP
              </span>
              <span className="shrink-0">•</span>
              <span className="shrink-0">{isVideoMode ? 'Video' : 'Voice'}</span>
              <span className="shrink-0">•</span>
              <span
                className={`shrink-0 ${
                  callState === 'connected'
                    ? 'text-emerald-300 font-semibold'
                    : peerOffline
                    ? 'text-amber-400 font-semibold'
                    : 'capitalize'
                }`}
              >
                {statusLabel}
              </span>
            </div>
          </div>
        </div>

        {callState !== 'ringing' && onToggleMinimize && (
          <button
            type="button"
            onClick={onToggleMinimize}
            title="Minimize to Floating Popup (Chat while calling)"
            className="px-3 py-1.5 rounded-full bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-200 flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <Minimize2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Chat &amp; Call</span>
          </button>
        )}
      </header>

      <div className="relative flex-1 bg-black flex items-center justify-center overflow-hidden">
        {peerOffline && callState !== 'connected' && (
          <div className="absolute top-4 left-1/2 -translate-x-1/2 z-20 px-4 py-1.5 rounded-full bg-amber-950 border border-amber-500/60 text-amber-200 text-xs font-semibold whitespace-nowrap shadow-lg">
            User is offline
          </div>
        )}

        {callState === 'ringing' && direction === 'incoming' ? (
          <div className="text-center p-8 rounded-2xl bg-[#0f1626] border border-slate-800 max-w-sm w-full mx-4 shadow-2xl">
            <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-700 flex items-center justify-center animate-pulse">
              {isVideoMode ? (
                <Video className="w-8 h-8 text-white" />
              ) : (
                <PhoneIncoming className="w-8 h-8 text-white" />
              )}
            </div>
            <h3 className="text-lg font-bold">{peer.displayName || peer.username}</h3>
            <p className="text-xs text-slate-400 mt-1 mb-6">
              Incoming encrypted {isVideoMode ? 'video' : 'voice'} call...
            </p>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={handleEndCall}
                className="py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-white font-semibold text-sm cursor-pointer"
              >
                Decline
              </button>
              <button
                type="button"
                onClick={() => startPeerConnection(true)}
                className="py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-sm cursor-pointer"
              >
                Accept
              </button>
            </div>
          </div>
        ) : isVideoMode ? (
          <>
            <video
              ref={remoteVideoRef}
              autoPlay
              playsInline
              className={`w-full h-full object-contain bg-black ${
                hasRemoteVideo ? 'block' : 'hidden'
              }`}
            />
            {!hasRemoteVideo && (
              <div className="flex flex-col items-center justify-center text-center p-6">
                {renderPeerAvatar(
                  peer.avatarData,
                  peerInitial,
                  'w-24 h-24 rounded-full shadow-xl mb-3 text-3xl'
                )}
                <div className="text-base font-semibold">
                  {peer.displayName || peer.username}
                </div>
                <div className="text-xs font-mono text-slate-400 mt-1">{statusLabel}</div>
              </div>
            )}

            <div className="absolute top-4 right-4 w-32 sm:w-48 aspect-video rounded-xl overflow-hidden border border-slate-700 bg-[#0f1626] shadow-2xl">
              <video
                ref={localVideoRef}
                autoPlay
                muted
                playsInline
                className="w-full h-full object-contain bg-black scale-x-[-1]"
              />
            </div>
          </>
        ) : (
          <div className="flex flex-col items-center justify-center text-center p-8">
            {renderPeerAvatar(
              peer.avatarData,
              peerInitial,
              'w-28 h-28 rounded-full shadow-2xl ring-4 ring-emerald-500/20 mb-4 text-4xl'
            )}
            <h3 className="text-xl font-bold">{peer.displayName || peer.username}</h3>
            <p className="text-xs font-mono text-slate-400 mt-1">
              @{peer.username} • Voice Call ({statusLabel})
            </p>
            <div className="mt-4 inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs font-medium">
              <Phone className="w-3.5 h-3.5" /> Audio Only • Camera Off
            </div>
          </div>
        )}

        {error && (
          <div className="absolute top-4 left-4 max-w-md px-3.5 py-2 rounded-xl bg-amber-950/90 border border-amber-500/50 text-amber-200 text-xs">
            {error}
          </div>
        )}

        {activeSubtitle && (
          <div className="absolute bottom-3 left-3 right-3 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 sm:max-w-2xl px-4 py-2 rounded-2xl bg-black/85 border border-slate-700 text-xs sm:text-sm text-white backdrop-blur shadow-xl flex items-center gap-1.5">
            <span className="font-semibold text-emerald-400 shrink-0">
              {activeSubtitle.sender}:
            </span>
            <span className="truncate sm:whitespace-normal">{activeSubtitle.text}</span>
          </div>
        )}
      </div>

      {callState === 'connected' && (
        <div className="px-4 py-2.5 bg-[#0f1626] border-t border-slate-800 space-y-2">
          <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
            {QUICK_PHRASES.map((phrase) => (
              <button
                key={phrase}
                type="button"
                onClick={() => sendTypedVoiceMessage(phrase)}
                className="shrink-0 px-3 py-1 rounded-full bg-[#070b14] hover:bg-slate-800 border border-slate-700 text-xs text-slate-200 cursor-pointer transition"
              >
                {phrase}
              </button>
            ))}
          </div>

          <form onSubmit={handleManualSubmit} className="flex items-center gap-2">
            <input
              type="text"
              value={manualText}
              onChange={(e) => setManualText(e.target.value)}
              placeholder="Type a message to speak aloud to your peer..."
              aria-label="Type a message to speak aloud"
              className="flex-1 min-w-0 px-3.5 py-2 rounded-xl bg-[#070b14] border border-slate-700/80 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-400"
            />
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shrink-0"
            >
              <Send className="w-3.5 h-3.5" /> Speak
            </button>
          </form>
        </div>
      )}

      <footer className="px-4 py-3.5 bg-[#070b14] border-t border-slate-800 flex flex-wrap items-center justify-center gap-2.5">
        <button
          type="button"
          onClick={toggleMic}
          aria-label={micOn ? 'Mute microphone' : 'Unmute microphone'}
          className={`p-3 rounded-full cursor-pointer transition ${
            micOn ? 'bg-slate-800 hover:bg-slate-700' : 'bg-red-600 hover:bg-red-500'
          }`}
        >
          {micOn ? <Mic className="w-5 h-5" /> : <MicOff className="w-5 h-5" />}
        </button>

        {isVideoMode && (
          <button
            type="button"
            onClick={toggleCam}
            aria-label={camOn ? 'Turn off camera' : 'Turn on camera'}
            className={`p-3 rounded-full cursor-pointer transition ${
              camOn ? 'bg-slate-800 hover:bg-slate-700' : 'bg-red-600 hover:bg-red-500'
            }`}
          >
            {camOn ? <Video className="w-5 h-5" /> : <VideoOff className="w-5 h-5" />}
          </button>
        )}

        <button
          type="button"
          onClick={() => setTtsOn((prev) => !prev)}
          aria-label={ttsOn ? 'Mute spoken text audio' : 'Unmute spoken text audio'}
          title={ttsOn ? 'Type-to-Voice Audio ON' : 'Type-to-Voice Audio Muted'}
          className={`p-3 rounded-full cursor-pointer transition ${
            ttsOn ? 'bg-slate-800 hover:bg-slate-700' : 'bg-amber-600 hover:bg-amber-500'
          }`}
        >
          {ttsOn ? <Volume2 className="w-5 h-5" /> : <VolumeX className="w-5 h-5" />}
        </button>

        <button
          type="button"
          onClick={handleEndCall}
          aria-label="End call"
          className="px-5 py-2.5 rounded-full bg-red-600 hover:bg-red-500 text-white font-semibold text-sm flex items-center gap-2 cursor-pointer transition ml-1"
        >
          <PhoneOff className="w-4 h-4" />
          End
        </button>
      </footer>
    </div>
  );
}