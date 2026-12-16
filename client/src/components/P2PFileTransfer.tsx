import { useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { HardDrive, X, Check, Loader2, UploadCloud } from 'lucide-react';

export const MAX_P2P_BYTES = 100 * 1024 * 1024 * 1024; // 100 GB
const CHUNK_SIZE = 64 * 1024; // 64 KB SCTP-safe chunk
const MAX_BUFFERED = 256 * 1024; // Pause sending above 256 KB

interface P2PFileTransferProps {
  socket: Socket | null;
  outgoingFile: { file: File; to: string } | null;
  onClearOutgoing: () => void;
  onNotify: (msg: string) => void;
}

interface IncomingOffer {
  from: string;
  fromDisplay?: string;
  fileName: string;
  fileSize: number;
  fileType: string;
  offer: RTCSessionDescriptionInit;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export default function P2PFileTransfer({
  socket,
  outgoingFile,
  onClearOutgoing,
  onNotify
}: P2PFileTransferProps) {
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const cancelledRef = useRef(false);

  const [incoming, setIncoming] = useState<IncomingOffer | null>(null);
  const [transfer, setTransfer] = useState<{
    direction: 'sending' | 'receiving';
    peer: string;
    fileName: string;
    fileSize: number;
    transferred: number;
    status: string;
  } | null>(null);

  const cleanup = () => {
    cancelledRef.current = true;
    try {
      dcRef.current?.close();
      pcRef.current?.close();
    } catch {
      // Ignore close errors
    }
    dcRef.current = null;
    pcRef.current = null;
  };

  // Start outgoing 100 GB-capable P2P transfer
  useEffect(() => {
    if (!socket || !outgoingFile) return;
    const { file, to } = outgoingFile;
    if (file.size > MAX_P2P_BYTES) {
      onNotify('File exceeds the 100 GB P2P transfer limit.');
      onClearOutgoing();
      return;
    }

    cancelledRef.current = false;
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
    });
    pcRef.current = pc;

    const dc = pc.createDataChannel('cw-file-stream', { ordered: true });
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = CHUNK_SIZE;
    dcRef.current = dc;

    setTransfer({
      direction: 'sending',
      peer: to,
      fileName: file.name,
      fileSize: file.size,
      transferred: 0,
      status: 'Waiting for recipient to accept...'
    });

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        socket.emit('webrtc_signal', {
          to,
          channel: 'file',
          data: { type: 'file-ice', candidate: e.candidate }
        });
      }
    };

    dc.onopen = async () => {
      setTransfer((prev) => (prev ? { ...prev, status: 'Streaming P2P (DTLS Encrypted)...' } : null));
      let offset = 0;

      const waitForDrain = () =>
        new Promise<void>((resolve) => {
          if (dc.bufferedAmount <= CHUNK_SIZE || dc.readyState !== 'open') {
            resolve();
            return;
          }
          dc.onbufferedamountlow = () => {
            dc.onbufferedamountlow = null;
            resolve();
          };
        });

      try {
        while (offset < file.size && !cancelledRef.current && dc.readyState === 'open') {
          if (dc.bufferedAmount > MAX_BUFFERED) {
            await waitForDrain();
          }
          const slice = file.slice(offset, offset + CHUNK_SIZE);
          const buf = await slice.arrayBuffer();
          if (cancelledRef.current || dc.readyState !== 'open') break;
          dc.send(buf);
          offset += buf.byteLength;
          setTransfer((prev) => (prev ? { ...prev, transferred: offset } : null));
        }

        if (!cancelledRef.current && dc.readyState === 'open') {
          dc.send(JSON.stringify({ type: 'EOF' }));
          onNotify(`Finished P2P transfer of "${file.name}" (${formatBytes(file.size)}) to @${to}.`);
        }
      } catch {
        onNotify('P2P transfer interrupted.');
      } finally {
        setTimeout(() => {
          cleanup();
          setTransfer(null);
          onClearOutgoing();
        }, 600);
      }
    };

    pc.createOffer()
      .then((offer) => pc.setLocalDescription(offer).then(() => offer))
      .then((offer) => {
        socket.emit('webrtc_signal', {
          to,
          channel: 'file',
          data: {
            type: 'file-offer',
            fileName: file.name,
            fileSize: file.size,
            fileType: file.type || 'application/octet-stream',
            offer
          }
        });
      })
      .catch(() => {
        cleanup();
        setTransfer(null);
        onClearOutgoing();
      });

    return () => {
      // Kept alive until transfer finishes or user cancels
    };
  }, [outgoingFile, socket]);

  // Listen for incoming WebRTC file signaling
  useEffect(() => {
    if (!socket) return;

    const handleSignal = async ({
      from,
      fromDisplay,
      channel,
      data
    }: {
      from: string;
      fromDisplay?: string;
      channel: string;
      data: Record<string, unknown>;
    }) => {
      if (channel !== 'file') return;

      if (data.type === 'file-offer') {
        setIncoming({
          from,
          fromDisplay,
          fileName: String(data.fileName || 'file'),
          fileSize: Number(data.fileSize || 0),
          fileType: String(data.fileType || 'application/octet-stream'),
          offer: data.offer as RTCSessionDescriptionInit
        });
      } else if (data.type === 'file-answer' && pcRef.current) {
        await pcRef.current.setRemoteDescription(
          new RTCSessionDescription(data.answer as RTCSessionDescriptionInit)
        );
      } else if (data.type === 'file-ice' && pcRef.current && data.candidate) {
        try {
          await pcRef.current.addIceCandidate(
            new RTCIceCandidate(data.candidate as RTCIceCandidateInit)
          );
        } catch {
          // Ignore late ICE candidates
        }
      } else if (data.type === 'file-reject' || data.type === 'file-cancel') {
        cleanup();
        setTransfer(null);
        setIncoming(null);
        onClearOutgoing();
        onNotify(`@${from} cancelled the P2P file transfer.`);
      }
    };

    socket.on('webrtc_signal', handleSignal);
    return () => {
      socket.off('webrtc_signal', handleSignal);
    };
  }, [socket, onClearOutgoing, onNotify]);

  async function acceptIncoming() {
    if (!incoming || !socket) return;
    const offerData = incoming;
    setIncoming(null);
    cancelledRef.current = false;

    // Stream directly to disk on Chrome/Edge (supports up to 100 GB with ~0 RAM)
    let writable: { write: (d: ArrayBuffer) => Promise<void>; close: () => Promise<void> } | null =
      null;
    const pickerWin = window as unknown as {
      showSaveFilePicker?: (opts: { suggestedName: string }) => Promise<{
        createWritable: () => Promise<{
          write: (d: ArrayBuffer) => Promise<void>;
          close: () => Promise<void>;
        }>;
      }>;
    };

    if (pickerWin.showSaveFilePicker) {
      try {
        const handle = await pickerWin.showSaveFilePicker({ suggestedName: offerData.fileName });
        writable = await handle.createWritable();
      } catch {
        socket.emit('webrtc_signal', {
          to: offerData.from,
          channel: 'file',
          data: { type: 'file-reject' }
        });
        return;
      }
    }

    const memChunks: ArrayBuffer[] = [];
    let receivedBytes = 0;

    setTransfer({
      direction: 'receiving',
      peer: offerData.from,
      fileName: offerData.fileName,
      fileSize: offerData.fileSize,
      transferred: 0,
      status: writable ? 'Streaming directly to disk...' : 'Receiving in browser memory...'
    });

    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
    });
    pcRef.current = pc;

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        socket.emit('webrtc_signal', {
          to: offerData.from,
          channel: 'file',
          data: { type: 'file-ice', candidate: e.candidate }
        });
      }
    };

    pc.ondatachannel = (ev) => {
      const dc = ev.channel;
      dc.binaryType = 'arraybuffer';
      dcRef.current = dc;

      dc.onmessage = async (msgEv) => {
        if (typeof msgEv.data === 'string') {
          try {
            const ctrl = JSON.parse(msgEv.data);
            if (ctrl.type === 'EOF') {
              if (writable) {
                await writable.close();
              } else {
                const blob = new Blob(memChunks, { type: offerData.fileType });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = offerData.fileName;
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 5000);
              }
              onNotify(`Saved "${offerData.fileName}" (${formatBytes(offerData.fileSize)}) via P2P.`);
              cleanup();
              setTransfer(null);
            }
          } catch {
            // Ignore
          }
          return;
        }

        const chunk = msgEv.data as ArrayBuffer;
        receivedBytes += chunk.byteLength;
        if (writable) {
          await writable.write(chunk);
        } else {
          memChunks.push(chunk);
        }
        setTransfer((prev) => (prev ? { ...prev, transferred: receivedBytes } : null));
      };
    };

    await pc.setRemoteDescription(new RTCSessionDescription(offerData.offer));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    socket.emit('webrtc_signal', {
      to: offerData.from,
      channel: 'file',
      data: { type: 'file-answer', answer }
    });
  }

  function rejectIncoming() {
    if (!incoming || !socket) return;
    socket.emit('webrtc_signal', {
      to: incoming.from,
      channel: 'file',
      data: { type: 'file-reject' }
    });
    setIncoming(null);
  }

  function cancelActive() {
    if (transfer && socket) {
      socket.emit('webrtc_signal', {
        to: transfer.peer,
        channel: 'file',
        data: { type: 'file-cancel' }
      });
    }
    cleanup();
    setTransfer(null);
    onClearOutgoing();
  }

  if (!incoming && !transfer) return null;

  return (
    <div className="px-4 py-2.5 bg-[#12131d] border-b border-indigo-500/40 text-xs">
      {incoming && (
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <HardDrive className="w-4 h-4 text-cyan-400 shrink-0" />
            <div className="truncate">
              <span className="font-semibold text-white">@{incoming.from}</span> wants to stream{' '}
              <span className="text-cyan-300 font-mono">{incoming.fileName}</span> (
              {formatBytes(incoming.fileSize)}) P2P
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={acceptIncoming}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" /> Save to Disk
            </button>
            <button
              type="button"
              onClick={rejectIncoming}
              className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-red-500/20 text-zinc-300 hover:text-red-300 cursor-pointer"
            >
              Decline
            </button>
          </div>
        </div>
      )}

      {transfer && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {transfer.direction === 'sending' ? (
                <UploadCloud className="w-4 h-4 text-indigo-400 shrink-0" />
              ) : (
                <Loader2 className="w-4 h-4 animate-spin text-cyan-400 shrink-0" />
              )}
              <span className="font-medium text-zinc-100 truncate">
                {transfer.direction === 'sending' ? 'Sending' : 'Receiving'}{' '}
                <span className="font-mono text-cyan-300">{transfer.fileName}</span>
              </span>
              <span className="text-[11px] text-zinc-400 shrink-0">{transfer.status}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0 font-mono text-[11px] text-indigo-300">
              <span>
                {formatBytes(transfer.transferred)} / {formatBytes(transfer.fileSize)} (
                {transfer.fileSize > 0
                  ? Math.min(100, Math.round((transfer.transferred / transfer.fileSize) * 100))
                  : 0}
                %)
              </span>
              <button
                type="button"
                onClick={cancelActive}
                className="p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-red-400 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
          <div className="h-1.5 rounded-full bg-zinc-800 overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-indigo-500 to-cyan-400 transition-all"
              style={{
                width: `${
                  transfer.fileSize > 0
                    ? Math.min(100, (transfer.transferred / transfer.fileSize) * 100)
                    : 0
                }%`
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}