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
  Subtitles,
  ShieldCheck,
  Send,
  Accessibility
} from 'lucide-react';

export interface CallPeer {
  id: string;
  username: string;
  displayName: string;
}

export interface CallModalProps {
  socket: Socket;
  currentUser: CallPeer;
  peer: CallPeer;
  callType: 'audio' | 'video';
  direction: 'outgoing' | 'incoming';
  incomingOffer?: RTCSessionDescriptionInit | null;
  onClose: () => void;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: {
      isFinal: boolean;
      [index: number]: { transcript: string };
    };
  };
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  start: () => void;
  stop: () => void;
}

interface CaptionEntry {
  id: string;
  sender: string;
  text: string;
  mode: 'voice' | 'text';
  time: string;
}

const ICE_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
  ]
};

const QUICK_PHRASES = [
  'Hello!',
  'Yes',
  'No',
  'Please wait a moment',
  'Thank you',
  'Can you repeat that?'
];

export default function CallModal({
  socket,
  currentUser,
  peer,
  callType,
  direction,
  incomingOffer,
  onClose
}: CallModalProps) {
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  const isVideoMode = callType === 'video';
  const targetPeerId = (peer.username || peer.id).trim().toLowerCase();

  const [callState, setCallState] = useState<'ringing' | 'connecting' | 'connected' | 'ended'>(
    direction === 'incoming' ? 'ringing' : 'connecting'
  );
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(isVideoMode);
  const [hasRemoteVideo, setHasRemoteVideo] = useState(false);
  const [captionsOn, setCaptionsOn] = useState(true);
  const [ttsOn, setTtsOn] = useState(true);
  const [highContrast, setHighContrast] = useState(false);
  const [captions, setCaptions] = useState<CaptionEntry[]>([]);
  const [manualText, setManualText] = useState('');
  const [error, setError] = useState('');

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

  const addCaption = useCallback((sender: string, text: string, mode: 'voice' | 'text') => {
    setCaptions((prev) => [
      ...prev.slice(-4),
      {
        id: `${Date.now()}-${Math.random()}`,
        sender,
        text,
        mode,
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      }
    ]);
  }, []);

  const broadcastAssistivePhrase = useCallback(
    (text: string, mode: 'voice' | 'text') => {
      const clean = text.trim();
      if (!clean) return;

      addCaption(currentUser.displayName || currentUser.username, clean, mode);

      const payload = {
        type: 'assistive-caption',
        sender: currentUser.displayName || currentUser.username,
        text: clean,
        mode
      };

      if (dcRef.current && dcRef.current.readyState === 'open') {
        dcRef.current.send(JSON.stringify(payload));
      } else {
        socket.emit('call:caption', { to: targetPeerId, ...payload });
      }
    },
    [addCaption, currentUser.displayName, currentUser.username, socket, targetPeerId]
  );

  const cleanupAll = useCallback(() => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Ignore
      }
      recognitionRef.current = null;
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
  }, []);

  const handleEndCall = useCallback(() => {
    socket.emit('call:end', { to: targetPeerId });
    cleanupAll();
    setCallState('ended');
    onClose();
  }, [cleanupAll, onClose, socket, targetPeerId]);

  const wireDataChannel = useCallback(
    (channel: RTCDataChannel) => {
      dcRef.current = channel;
      channel.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'assistive-caption' && msg.text) {
            const mode = msg.mode === 'voice' ? 'voice' : 'text';
            addCaption(msg.sender || peer.displayName, msg.text, mode);
            if (mode === 'text') {
              speakAloud(msg.text);
            }
          }
        } catch {
          // Ignore malformed payloads
        }
      };
    },
    [addCaption, peer.displayName, speakAloud]
  );

  const startPeerConnection = useCallback(
    async (acceptIncoming = false) => {
      try {
        setError('');
        setCallState('connecting');

        const stream = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: isVideoMode ? { width: 640, height: 480, facingMode: 'user' } : false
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
          if (remoteAudioRef.current) {
            remoteAudioRef.current.srcObject = remoteStream;
          }
          if (event.track.kind === 'video' || remoteStream.getVideoTracks().length > 0) {
            setHasRemoteVideo(true);
            if (remoteVideoRef.current) {
              remoteVideoRef.current.srcObject = remoteStream;
            }
          }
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
          if (pc.connectionState === 'connected') setCallState('connected');
          if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
            setError('Peer connection interrupted.');
          }
        };

        pc.ondatachannel = (event) => wireDataChannel(event.channel);

        if (acceptIncoming && incomingOffer) {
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
        }
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Unable to access camera or microphone.');
      }
    },
    [callType, currentUser, incomingOffer, isVideoMode, socket, targetPeerId, wireDataChannel]
  );

  useEffect(() => {
    if (isVideoMode && callState !== 'ringing' && localVideoRef.current && localStreamRef.current) {
      localVideoRef.current.srcObject = localStreamRef.current;
    }
  }, [isVideoMode, callState]);

  useEffect(() => {
    if (direction === 'outgoing') {
      startPeerConnection(false);
    }

    const onAnswer = async ({ answer }: { answer: RTCSessionDescriptionInit }) => {
      const pc = pcRef.current;
      if (!pc) return;
      await pc.setRemoteDescription(new RTCSessionDescription(answer));
      for (const candidate of pendingIceRef.current) {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      }
      pendingIceRef.current = [];
      setCallState('connected');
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

    const onRemoteCaption = (msg: { sender: string; text: string; mode?: string }) => {
      const mode = msg.mode === 'voice' ? 'voice' : 'text';
      addCaption(msg.sender || peer.displayName, msg.text, mode);
      if (mode === 'text') {
        speakAloud(msg.text);
      }
    };

    const onRemoteEnd = () => {
      cleanupAll();
      onClose();
    };

    socket.on('call:answer', onAnswer);
    socket.on('call:ice-candidate', onIceCandidate);
    socket.on('call:caption', onRemoteCaption);
    socket.on('call:end', onRemoteEnd);

    return () => {
      socket.off('call:answer', onAnswer);
      socket.off('call:ice-candidate', onIceCandidate);
      socket.off('call:caption', onRemoteCaption);
      socket.off('call:end', onRemoteEnd);
      cleanupAll();
    };
  }, [
    addCaption,
    cleanupAll,
    direction,
    onClose,
    peer.displayName,
    socket,
    speakAloud,
    startPeerConnection
  ]);

  // Voice-to-Text Live Captions (Web Speech API)
  useEffect(() => {
    if (!captionsOn || !micOn || callState !== 'connected') {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // Ignore
        }
        recognitionRef.current = null;
      }
      return;
    }

    const SpeechCtor =
      (window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionLike })
        .webkitSpeechRecognition;

    if (!SpeechCtor) return;

    const recognition = new SpeechCtor();
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.lang = 'en-US';

    recognition.onresult = (event) => {
      for (let i = event.resultIndex; i < event.results.length; i++) {
        if (event.results[i].isFinal) {
          const transcript = event.results[i][0].transcript.trim();
          if (transcript) {
            broadcastAssistivePhrase(transcript, 'voice');
          }
        }
      }
    };

    recognition.onerror = () => {};

    try {
      recognition.start();
      recognitionRef.current = recognition;
    } catch {
      // Ignore duplicate start
    }

    return () => {
      try {
        recognition.stop();
      } catch {
        // Ignore
      }
    };
  }, [broadcastAssistivePhrase, callState, captionsOn, micOn]);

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
    broadcastAssistivePhrase(manualText, 'text');
    setManualText('');
  };

  const peerInitial = (peer.displayName || peer.username).charAt(0).toUpperCase();

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Encrypted ${isVideoMode ? 'video' : 'voice'} call with ${
        peer.displayName || peer.username
      }`}
      className={`fixed inset-0 z-50 flex flex-col ${
        highContrast ? 'bg-black text-yellow-300' : 'bg-[#070b14] text-slate-100'
      }`}
    >
      <audio ref={remoteAudioRef} autoPlay playsInline />

      {/* Top Bar */}
      <header className="px-5 py-3.5 border-b border-slate-800/90 bg-[#0f1626] flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-emerald-500 to-teal-700 flex items-center justify-center font-bold text-sm text-white">
            {peerInitial}
          </div>
          <div>
            <h2 className="font-bold text-sm sm:text-base leading-tight">
              {peer.displayName || peer.username}
            </h2>
            <div className="flex items-center gap-2 text-[11px] font-mono text-slate-400">
              <span className="inline-flex items-center gap-1 text-emerald-400">
                <ShieldCheck className="w-3.5 h-3.5" /> DTLS-SRTP P2P
              </span>
              <span>•</span>
              <span>{isVideoMode ? 'Video Call' : 'Voice Call'}</span>
              <span>•</span>
              <span className="capitalize">{callState}</span>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setHighContrast((prev) => !prev)}
          aria-pressed={highContrast}
          title="Toggle High-Contrast Captions"
          className={`p-2 rounded-lg border text-xs font-semibold cursor-pointer transition ${
            highContrast
              ? 'bg-yellow-400 text-black border-yellow-400'
              : 'bg-slate-900 border-slate-700 text-slate-300 hover:text-white'
          }`}
        >
          <Accessibility className="w-4 h-4" />
        </button>
      </header>

      {/* Main Call Stage */}
      <div className="relative flex-1 bg-black flex items-center justify-center overflow-hidden">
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
              Incoming encrypted {isVideoMode ? 'video' : 'voice'} call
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
              className={`w-full h-full object-cover ${hasRemoteVideo ? 'block' : 'hidden'}`}
            />
            {!hasRemoteVideo && (
              <div className="flex flex-col items-center justify-center text-center p-6">
                <div className="w-24 h-24 rounded-full bg-gradient-to-br from-emerald-500 to-teal-700 flex items-center justify-center text-3xl font-bold text-white shadow-xl mb-3">
                  {peerInitial}
                </div>
                <div className="text-base font-semibold">
                  {peer.displayName || peer.username}
                </div>
                <div className="text-xs text-slate-400 mt-1 capitalize">{callState}...</div>
              </div>
            )}

            <div className="absolute top-4 right-4 w-40 sm:w-56 aspect-video rounded-xl overflow-hidden border border-slate-700 bg-[#0f1626] shadow-2xl">
              <video
                ref={localVideoRef}
                autoPlay
                muted
                playsInline
                className="w-full h-full object-cover scale-x-[-1]"
              />
            </div>
          </>
        ) : (
          <div className="flex flex-col items-center justify-center text-center p-8">
            <div className="w-28 h-28 rounded-full bg-gradient-to-br from-emerald-500 to-teal-700 flex items-center justify-center text-4xl font-bold text-white shadow-2xl ring-4 ring-emerald-500/20 mb-4">
              {peerInitial}
            </div>
            <h3 className="text-xl font-bold">{peer.displayName || peer.username}</h3>
            <p className="text-xs font-mono text-slate-400 mt-1">
              @{peer.username} • Voice Call ({callState})
            </p>
            <div className="mt-4 inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs font-medium">
              <Phone className="w-3.5 h-3.5" /> Audio Only • Camera Off
            </div>
          </div>
        )}

        {error && (
          <div className="absolute top-4 left-4 max-w-md px-3.5 py-2 rounded-xl bg-red-950/90 border border-red-500/50 text-red-200 text-xs">
            {error}
          </div>
        )}

        {captionsOn && captions.length > 0 && (
          <div
            aria-live="assertive"
            className={`absolute bottom-4 left-1/2 -translate-x-1/2 w-[92%] max-w-2xl rounded-xl p-3 space-y-1.5 shadow-2xl border ${
              highContrast
                ? 'bg-black border-2 border-yellow-400 text-yellow-200'
                : 'bg-[#070b14]/90 border-slate-700 text-slate-100 backdrop-blur'
            }`}
          >
            {captions.map((c) => (
              <div key={c.id} className="text-sm sm:text-base leading-snug">
                <span className="font-mono text-[11px] uppercase px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 mr-2">
                  {c.mode}
                </span>
                <span className="font-semibold mr-1.5">{c.sender}:</span>
                <span>{c.text}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Type-to-Voice & Quick Phrases Bar (Works in both Voice & Video calls) */}
      {callState === 'connected' && (
        <div className="px-4 py-2.5 bg-[#0f1626] border-t border-slate-800 space-y-2">
          <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
            {QUICK_PHRASES.map((phrase) => (
              <button
                key={phrase}
                type="button"
                onClick={() => broadcastAssistivePhrase(phrase, 'text')}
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
              className="flex-1 px-3.5 py-2 rounded-xl bg-[#070b14] border border-slate-700/80 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-sky-400"
            />
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" /> Speak
            </button>
          </form>
        </div>
      )}

      {/* Call Controls Footer */}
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
          onClick={() => setCaptionsOn((prev) => !prev)}
          aria-pressed={captionsOn}
          className={`px-4 py-2.5 rounded-full text-xs sm:text-sm font-semibold flex items-center gap-2 cursor-pointer transition ${
            captionsOn
              ? 'bg-sky-600 hover:bg-sky-500 text-white'
              : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
          }`}
        >
          <Subtitles className="w-4 h-4" />
          Captions
        </button>

        <button
          type="button"
          onClick={() => setTtsOn((prev) => !prev)}
          aria-label={ttsOn ? 'Mute spoken text audio' : 'Unmute spoken text audio'}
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