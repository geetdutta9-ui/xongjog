/**
 * FILE: client/src/ai/signToVoice.ts
 * PURPOSE: Bidirectional Accessibility Engine for WebRTC Video Calls.
 *          1. Non-Speaker -> Blind User: MediaPipe Hand Gesture Recognition -> Spoken Audio (TTS)
 *          2. Blind/Speaking User -> Non-Speaker/Deaf User: Live Speech-to-Text Captions (STT)
 * COST: 100% On-Device (WebAssembly + Web Speech API) — Zero Server GPU / Zero API Cost.
 */

import { FilesetResolver, GestureRecognizer } from '@mediapipe/tasks-vision';

export const GESTURE_PHRASES: Record<string, { label: string; speech: string }> = {
  Open_Palm: { label: 'Open Palm', speech: 'Hello! Please wait a moment.' },
  Thumb_Up: { label: 'Thumbs Up', speech: 'Yes, I agree. Everything is good.' },
  Thumb_Down: { label: 'Thumbs Down', speech: 'No, I disagree.' },
  Victory: { label: 'Victory / Peace', speech: 'I need assistance, please help me.' },
  Closed_Fist: { label: 'Closed Fist', speech: 'Stop, please pause.' },
  Pointing_Up: { label: 'Pointing Up', speech: 'I have a question to ask.' },
  ILoveYou: { label: 'I Love You Sign', speech: 'Thank you so much, I appreciate you.' }
};

let recognizerPromise: Promise<GestureRecognizer> | null = null;

export async function loadSignRecognizer(): Promise<GestureRecognizer> {
  if (!recognizerPromise) {
    recognizerPromise = (async () => {
      const vision = await FilesetResolver.forVisionTasks(
        'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm'
      );
      return GestureRecognizer.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath:
            'https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task',
          delegate: 'GPU'
        },
        runningMode: 'VIDEO',
        numHands: 1
      });
    })();
  }
  return recognizerPromise;
}

export function speakAloud(text: string) {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(text);
  utter.rate = 1.0;
  utter.pitch = 1.0;
  window.speechSynthesis.speak(utter);
}

/**
 * Starts continuous hand-gesture detection on a <video> element and invokes
 * onDetected(gestureName, spokenPhrase) with a 2.8s cooldown to prevent spam.
 */
export function startGestureLoop(
  videoEl: HTMLVideoElement,
  onDetected: (gesture: string, phrase: string, score: number) => void
): () => void {
  let active = true;
  let rafId = 0;
  let lastVideoTime = -1;
  let lastSpokenAt = 0;
  let lastGesture = '';

  loadSignRecognizer()
    .then((recognizer) => {
      const tick = () => {
        if (!active) return;
        if (videoEl.readyState >= 2 && videoEl.currentTime !== lastVideoTime) {
          lastVideoTime = videoEl.currentTime;
          const result = recognizer.recognizeForVideo(videoEl, performance.now());
          const top = result.gestures?.[0]?.[0];

          if (top && top.score >= 0.65 && top.categoryName in GESTURE_PHRASES) {
            const now = Date.now();
            if (top.categoryName !== lastGesture || now - lastSpokenAt > 2800) {
              lastGesture = top.categoryName;
              lastSpokenAt = now;
              const mapped = GESTURE_PHRASES[top.categoryName];
              onDetected(mapped.label, mapped.speech, Math.round(top.score * 100));
            }
          }
        }
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    })
    .catch((err) => {
      console.warn('[Sign-to-Voice] MediaPipe initialization failed:', err);
    });

  return () => {
    active = false;
    cancelAnimationFrame(rafId);
  };
}

/**
 * Starts live Speech-to-Text captions for speaking users communicating with
 * non-speaking or deaf participants.
 */
export function startLiveSpeechCaptions(onTranscript: (text: string) => void): () => void {
  const SpeechRec =
    (window as unknown as Record<string, unknown>).SpeechRecognition ||
    (window as unknown as Record<string, unknown>).webkitSpeechRecognition;

  if (!SpeechRec) return () => {};

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const recognition = new (SpeechRec as any)();
  recognition.continuous = true;
  recognition.interimResults = false;
  recognition.lang = 'en-US';

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  recognition.onresult = (event: any) => {
    const last = event.results[event.results.length - 1];
    if (last?.isFinal) {
      const text = String(last[0]?.transcript || '').trim();
      if (text) onTranscript(text);
    }
  };

  let stopped = false;
  recognition.onend = () => {
    if (!stopped) {
      try {
        recognition.start();
      } catch {
        // Ignore restart race
      }
    }
  };

  try {
    recognition.start();
  } catch {
    // Ignore permission/init race
  }

  return () => {
    stopped = true;
    try {
      recognition.stop();
    } catch {
      // Ignore stop error
    }
  };
}